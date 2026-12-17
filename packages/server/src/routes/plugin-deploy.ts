import {
  CreateGitHubAppManifestSchema,
  type InferOutput,
  type PluginDeployAppDTO,
  type PluginDeployInstallationDTO,
  type PluginDeployRepoOptionDTO,
  type PluginDeployRunDTO,
  type PluginDeployStatusDTO,
  type PluginDeployWorkflowOptionDTO,
  SavePluginReposSchema,
  SelectPluginTargetSchema,
} from "@openrin/contracts";
import { readSetting, SETTING_KEYS, upsertSiteSetting } from "@openrin/core";
import { generateOpaqueToken } from "../crypto.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import {
  buildGitHubAppManifest,
  createInstallationAccessToken,
  exchangeGitHubAppManifestCode,
  getLatestWorkflowRun,
  listAppInstallations,
  listInstallationRepositories,
  listRepositoryBranches,
  listRepositoryWorkflows,
  normalizePluginRepoSpec,
  pickDefaultDeployBranch,
  pickDefaultDeployWorkflow,
  syncRinPluginsVariable,
  triggerWorkflowDispatch,
} from "../github-app.ts";
import { requirePermission } from "../middleware/auth.ts";
import { deleteCookie, getCookie, Router, setCookie } from "../router.ts";

const GITHUB_APP_STATE_COOKIE = "rin_gh_app_state";

interface StoredGitHubApp extends PluginDeployAppDTO {
  privateKeyPem: string;
}

export interface StoredPluginDeployConfig {
  app: StoredGitHubApp | null;
  installation: PluginDeployInstallationDTO | null;
  plugins: string[];
  lastSyncedPlugins: string[];
  lastDeploy: PluginDeployRunDTO | null;
}

const DEFAULT_CONFIG: StoredPluginDeployConfig = {
  app: null,
  installation: null,
  plugins: [],
  lastSyncedPlugins: [],
  lastDeploy: null,
};

function hasPendingPluginChanges(plugins: readonly string[], synced: readonly string[]): boolean {
  if (plugins.length !== synced.length) return true;
  return plugins.some((p, i) => p !== synced[i]);
}

function toPublicStatus(
  cfg: StoredPluginDeployConfig,
  extras?: {
    availableRepos?: PluginDeployRepoOptionDTO[];
    availableBranches?: string[];
    availableWorkflows?: PluginDeployWorkflowOptionDTO[];
  },
): PluginDeployStatusDTO {
  const app: PluginDeployAppDTO | null = cfg.app
    ? {
        id: cfg.app.id,
        slug: cfg.app.slug,
        name: cfg.app.name,
        htmlUrl: cfg.app.htmlUrl,
        installUrl: cfg.app.installUrl,
        createdAt: cfg.app.createdAt,
      }
    : null;

  return {
    app,
    installation: cfg.installation,
    plugins: cfg.plugins,
    hasPendingChanges: hasPendingPluginChanges(cfg.plugins, cfg.lastSyncedPlugins),
    lastDeploy: cfg.lastDeploy,
    ...extras,
  };
}

function normalizeStoredDeployConfig(
  stored: Partial<StoredPluginDeployConfig> | null | undefined,
): StoredPluginDeployConfig {
  return {
    app: stored?.app ?? null,
    installation: stored?.installation ?? null,
    plugins: Array.isArray(stored?.plugins) ? stored.plugins : [],
    lastSyncedPlugins: Array.isArray(stored?.lastSyncedPlugins) ? stored.lastSyncedPlugins : [],
    lastDeploy: stored?.lastDeploy ?? null,
  };
}

async function readDeployConfig(db: D1Database): Promise<StoredPluginDeployConfig> {
  const stored = await readSetting<Partial<StoredPluginDeployConfig>>(
    db,
    SETTING_KEYS.PLUGIN_DEPLOY_CONFIG,
    {},
  );
  return normalizeStoredDeployConfig(stored);
}

async function saveDeployConfig(db: D1Database, cfg: StoredPluginDeployConfig): Promise<void> {
  await upsertSiteSetting(db, SETTING_KEYS.PLUGIN_DEPLOY_CONFIG, cfg, false);
}

async function resolveInstallationBinding(
  app: StoredGitHubApp,
  installationId: number,
  account?: { login: string; avatarUrl?: string },
  existing?: PluginDeployInstallationDTO | null,
): Promise<{
  installation: PluginDeployInstallationDTO;
  repos: PluginDeployRepoOptionDTO[];
  branches: string[];
  workflows: PluginDeployWorkflowOptionDTO[];
}> {
  const token = await createInstallationAccessToken(app.id, app.privateKeyPem, installationId);
  const repos = await listInstallationRepositories(token);
  const matchedRepo = existing
    ? repos.find((r) => r.fullName === existing.repoFullName)
    : undefined;
  const chosenRepo = matchedRepo ?? repos[0];
  const repoFullName = chosenRepo?.fullName ?? existing?.repoFullName ?? "";
  const repoDefaultBranch = chosenRepo?.defaultBranch ?? existing?.defaultBranch ?? "main";

  const [workflows, branches] = repoFullName
    ? await Promise.all([
        listRepositoryWorkflows(token, repoFullName),
        listRepositoryBranches(token, repoFullName).catch(() => []),
      ])
    : [[] as PluginDeployWorkflowOptionDTO[], [] as string[]];
  const existingWorkflowValid =
    existing?.workflowFile && workflows.some((w) => w.fileName === existing.workflowFile);
  const workflowFile = existingWorkflowValid
    ? existing!.workflowFile
    : pickDefaultDeployWorkflow(workflows);
  const keepExistingBranch =
    matchedRepo &&
    existing?.defaultBranch &&
    (branches.length === 0 || branches.includes(existing.defaultBranch));
  const defaultBranch = keepExistingBranch
    ? existing!.defaultBranch
    : pickDefaultDeployBranch(workflowFile, repoDefaultBranch, branches);

  return {
    installation: {
      id: installationId,
      accountLogin:
        account?.login || existing?.accountLogin || repoFullName.split("/")[0] || "github",
      accountAvatarUrl: account?.avatarUrl ?? existing?.accountAvatarUrl,
      repoFullName,
      defaultBranch,
      workflowFile,
      installedAt: existing?.installedAt ?? new Date().toISOString(),
    },
    repos,
    branches,
    workflows,
  };
}

export function createPluginDeployRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("site:manage"));
  app.use("*", async (c, next) => {
    await next();
    if (
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      !c.res.headers.has("X-Rin-Cache-Scope")
    ) {
      c.header("X-Rin-Cache-Scope", "none");
    }
  });

  app.get("/status", async (c) => {
    const db = c.get("db");
    const cfg = await readDeployConfig(db);
    const refresh = c.req.query("refresh") === "1";
    const queryRepo = c.req.query("repo")?.trim();

    if (refresh && cfg.app && cfg.installation) {
      try {
        const token = await createInstallationAccessToken(
          cfg.app.id,
          cfg.app.privateKeyPem,
          cfg.installation.id,
        );
        const repos = await listInstallationRepositories(token);
        const inspectRepo =
          queryRepo && repos.some((r) => r.fullName === queryRepo)
            ? queryRepo
            : cfg.installation.repoFullName;
        const [workflows, branches, latestRun] = await Promise.all([
          inspectRepo ? listRepositoryWorkflows(token, inspectRepo) : Promise.resolve([]),
          inspectRepo
            ? listRepositoryBranches(token, inspectRepo).catch(() => [])
            : Promise.resolve([]),
          cfg.installation.repoFullName
            ? getLatestWorkflowRun(
                token,
                cfg.installation.repoFullName,
                cfg.installation.workflowFile,
                cfg.installation.defaultBranch,
              )
            : Promise.resolve(null),
        ]);
        if (latestRun && JSON.stringify(latestRun) !== JSON.stringify(cfg.lastDeploy)) {
          cfg.lastDeploy = latestRun;
          await saveDeployConfig(db, cfg);
        }
        return c.json(
          toPublicStatus(cfg, {
            availableRepos: repos,
            availableBranches: branches,
            availableWorkflows: workflows,
          }),
        );
      } catch {
        // Fall back to stored status if GitHub API is transiently unreachable
      }
    }

    return c.json(toPublicStatus(cfg));
  });

  app.post(
    "/github-app/manifest",
    validateJson(CreateGitHubAppManifestSchema, "plugins.invalidManifestPayload"),
    async (c) => {
      const db = c.get("db");
      const input = c.req.valid<InferOutput<typeof CreateGitHubAppManifestSchema>>("json");
      const siteName = await readSetting<string>(db, SETTING_KEYS.SITE_NAME, "Rin");
      const origin = new URL(c.req.url).origin;
      const state = generateOpaqueToken(20);

      setCookie(c, GITHUB_APP_STATE_COOKIE, state, {
        path: "/",
        httpOnly: true,
        secure: origin.startsWith("https:"),
        sameSite: "Lax",
        maxAge: 600,
      });

      const manifest = buildGitHubAppManifest({
        origin,
        siteName,
        appName: input.appName,
      });
      const org = input.org?.trim();
      const actionUrl = org
        ? `https://github.com/organizations/${encodeURIComponent(org)}/settings/apps/new?state=${encodeURIComponent(state)}`
        : `https://github.com/settings/apps/new?state=${encodeURIComponent(state)}`;

      return c.json({
        actionUrl,
        manifestJson: JSON.stringify(manifest),
        state,
      });
    },
  );

  app.get("/github-app/callback", async (c) => {
    const code = c.req.query("code")?.trim();
    const state = c.req.query("state")?.trim();
    const expectedState = getCookie(c, GITHUB_APP_STATE_COOKIE);
    deleteCookie(c, GITHUB_APP_STATE_COOKIE, { path: "/" });

    if (!code || !state || !expectedState || state !== expectedState) {
      throw new AppError("BAD_REQUEST", 400, "plugins.invalidCallbackState");
    }

    const db = c.get("db");
    const created = await exchangeGitHubAppManifestCode(code);
    const prev = await readDeployConfig(db);

    const next: StoredPluginDeployConfig = {
      ...prev,
      app: {
        id: created.id,
        slug: created.slug,
        name: created.name,
        htmlUrl: created.htmlUrl,
        installUrl: `https://github.com/apps/${created.slug}/installations/new`,
        createdAt: new Date().toISOString(),
        privateKeyPem: created.pem,
      },
      installation: null,
    };
    await saveDeployConfig(db, next);

    const origin = new URL(c.req.url).origin;
    return c.redirect(`${origin}/admin/modules?gh_app=created`, 302);
  });

  app.get("/github-app/install-callback", async (c) => {
    const rawId = c.req.query("installation_id")?.trim() ?? "";
    const installationId = Number.parseInt(rawId, 10);
    if (!Number.isFinite(installationId) || installationId < 1) {
      throw new AppError("BAD_REQUEST", 400, "plugins.installationNotFound");
    }

    const state = c.req.query("state")?.trim();
    const expectedState = getCookie(c, GITHUB_APP_STATE_COOKIE);
    if (expectedState) {
      deleteCookie(c, GITHUB_APP_STATE_COOKIE, { path: "/" });
      if (!state || state !== expectedState) {
        throw new AppError("BAD_REQUEST", 400, "plugins.invalidCallbackState");
      }
    }

    const db = c.get("db");
    const cfg = await readDeployConfig(db);
    if (!cfg.app) {
      throw new AppError("BAD_REQUEST", 400, "plugins.appNotConfigured");
    }

    const installations = await listAppInstallations(cfg.app.id, cfg.app.privateKeyPem);
    const matched = installations.find((inst) => inst.id === installationId);
    if (!matched) {
      throw new AppError("BAD_REQUEST", 400, "plugins.installationNotFound");
    }
    const bound = await resolveInstallationBinding(
      cfg.app,
      installationId,
      { login: matched.accountLogin, avatarUrl: matched.accountAvatarUrl },
      cfg.installation,
    );

    await saveDeployConfig(db, {
      ...cfg,
      installation: bound.installation,
    });

    const origin = new URL(c.req.url).origin;
    return c.redirect(`${origin}/admin/modules?gh_app=installed`, 302);
  });

  app.post("/github-app/sync-installations", async (c) => {
    const db = c.get("db");
    const cfg = await readDeployConfig(db);
    if (!cfg.app) {
      throw new AppError("BAD_REQUEST", 400, "plugins.appNotConfigured");
    }

    const installations = await listAppInstallations(cfg.app.id, cfg.app.privateKeyPem);
    const target =
      (cfg.installation && installations.find((i) => i.id === cfg.installation!.id)) ??
      installations[0];

    if (!target) {
      throw new AppError("NOT_FOUND", 404, "plugins.installationNotFound");
    }

    const bound = await resolveInstallationBinding(
      cfg.app,
      target.id,
      { login: target.accountLogin, avatarUrl: target.accountAvatarUrl },
      cfg.installation,
    );
    const next: StoredPluginDeployConfig = { ...cfg, installation: bound.installation };
    await saveDeployConfig(db, next);

    return c.json(
      toPublicStatus(next, {
        availableRepos: bound.repos,
        availableBranches: bound.branches,
        availableWorkflows: bound.workflows,
      }),
    );
  });

  app.patch(
    "/target",
    validateJson(SelectPluginTargetSchema, "plugins.invalidTargetPayload"),
    async (c) => {
      const db = c.get("db");
      const cfg = await readDeployConfig(db);
      if (!cfg.app) throw new AppError("BAD_REQUEST", 400, "plugins.appNotConfigured");
      if (!cfg.installation) {
        throw new AppError("BAD_REQUEST", 400, "plugins.installationNotFound");
      }

      const input = c.req.valid<InferOutput<typeof SelectPluginTargetSchema>>("json");
      const token = await createInstallationAccessToken(
        cfg.app.id,
        cfg.app.privateKeyPem,
        cfg.installation.id,
      );
      const [workflows, branches] = await Promise.all([
        listRepositoryWorkflows(token, input.repoFullName),
        listRepositoryBranches(token, input.repoFullName).catch(() => []),
      ]);
      const workflowFile = input.workflowFile || pickDefaultDeployWorkflow(workflows);
      const defaultBranch =
        input.defaultBranch ||
        pickDefaultDeployBranch(workflowFile, cfg.installation.defaultBranch || "main", branches);

      const next: StoredPluginDeployConfig = {
        ...cfg,
        installation: {
          ...cfg.installation,
          repoFullName: input.repoFullName,
          defaultBranch,
          workflowFile,
        },
      };
      await saveDeployConfig(db, next);

      return c.json(
        toPublicStatus(next, {
          availableBranches: branches,
          availableWorkflows: workflows,
        }),
      );
    },
  );

  app.put("/repos", validateJson(SavePluginReposSchema, "plugins.invalidRepoSpec"), async (c) => {
    const db = c.get("db");
    const input = c.req.valid<InferOutput<typeof SavePluginReposSchema>>("json");
    const normalized: string[] = [];
    const seen = new Set<string>();

    for (const raw of input.plugins) {
      const spec = normalizePluginRepoSpec(raw);
      if (!spec) {
        throw new AppError("VALIDATION_ERROR", 400, "plugins.invalidRepoSpec", {
          params: { spec: raw },
        });
      }
      if (!seen.has(spec)) {
        seen.add(spec);
        normalized.push(spec);
      }
    }

    const nowIso = new Date().toISOString();
    const initialCfg: StoredPluginDeployConfig = { ...DEFAULT_CONFIG, plugins: normalized };
    const result = await db
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET value_json = json_set(COALESCE(site_settings.value_json, ?), '$.plugins', json(?)), updated_at = excluded.updated_at RETURNING value_json",
      )
      .bind(
        SETTING_KEYS.PLUGIN_DEPLOY_CONFIG,
        JSON.stringify(initialCfg),
        nowIso,
        JSON.stringify(DEFAULT_CONFIG),
        JSON.stringify(normalized),
      )
      .all<{ value_json: string }>();

    let next = initialCfg;
    const rawJson = result.results?.[0]?.value_json;
    if (rawJson) {
      try {
        next = normalizeStoredDeployConfig(
          JSON.parse(rawJson) as Partial<StoredPluginDeployConfig>,
        );
      } catch {
        next = initialCfg;
      }
    }

    return c.json(toPublicStatus(next));
  });

  app.post("/deploy", async (c) => {
    const db = c.get("db");
    const cfg = await readDeployConfig(db);
    if (!cfg.app) throw new AppError("BAD_REQUEST", 400, "plugins.appNotConfigured");
    if (!cfg.installation?.repoFullName) {
      throw new AppError("BAD_REQUEST", 400, "plugins.installationNotFound");
    }

    const token = await createInstallationAccessToken(
      cfg.app.id,
      cfg.app.privateKeyPem,
      cfg.installation.id,
    );
    await syncRinPluginsVariable(token, cfg.installation.repoFullName, cfg.plugins);
    await triggerWorkflowDispatch(
      token,
      cfg.installation.repoFullName,
      cfg.installation.workflowFile,
      cfg.installation.defaultBranch,
    );

    const latestRun = await getLatestWorkflowRun(
      token,
      cfg.installation.repoFullName,
      cfg.installation.workflowFile,
      cfg.installation.defaultBranch,
    ).catch(() => null);

    const next: StoredPluginDeployConfig = {
      ...cfg,
      lastSyncedPlugins: [...cfg.plugins],
      lastDeploy: latestRun ?? {
        status: "queued",
        conclusion: null,
        triggeredAt: new Date().toISOString(),
        workflowFile: cfg.installation.workflowFile,
        ref: cfg.installation.defaultBranch,
      },
    };
    await saveDeployConfig(db, next);

    return c.json(toPublicStatus(next));
  });

  app.get("/deploy-status", async (c) => {
    const db = c.get("db");
    const cfg = await readDeployConfig(db);
    if (!cfg.app || !cfg.installation?.repoFullName) {
      return c.json({ lastDeploy: cfg.lastDeploy });
    }

    const token = await createInstallationAccessToken(
      cfg.app.id,
      cfg.app.privateKeyPem,
      cfg.installation.id,
    );
    const latestRun = await getLatestWorkflowRun(
      token,
      cfg.installation.repoFullName,
      cfg.installation.workflowFile,
      cfg.installation.defaultBranch,
    );
    if (latestRun && JSON.stringify(latestRun) !== JSON.stringify(cfg.lastDeploy)) {
      cfg.lastDeploy = latestRun;
      await saveDeployConfig(db, cfg);
    }
    return c.json({ lastDeploy: latestRun ?? cfg.lastDeploy });
  });

  app.delete("/github-app", async (c) => {
    const db = c.get("db");
    const nowIso = new Date().toISOString();
    const defaultJson = JSON.stringify(DEFAULT_CONFIG);
    const result = await db
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET value_json = json_set(?, '$.plugins', COALESCE(json_extract(site_settings.value_json, '$.plugins'), json('[]'))), updated_at = excluded.updated_at RETURNING value_json",
      )
      .bind(SETTING_KEYS.PLUGIN_DEPLOY_CONFIG, defaultJson, nowIso, defaultJson)
      .all<{ value_json: string }>();

    let next = DEFAULT_CONFIG;
    const rawJson = result.results?.[0]?.value_json;
    if (rawJson) {
      try {
        next = normalizeStoredDeployConfig(
          JSON.parse(rawJson) as Partial<StoredPluginDeployConfig>,
        );
      } catch {
        next = DEFAULT_CONFIG;
      }
    }
    return c.json(toPublicStatus(next));
  });

  return app;
}
