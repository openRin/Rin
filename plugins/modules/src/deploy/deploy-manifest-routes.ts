import { CreateGitHubAppManifestSchema, type InferOutput } from "@openrin/contracts";
import { deleteCookie, getCookie, type Router, setCookie } from "@openrin/contracts/router";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import type { ServerEnv } from "@openrin/server";
import { generateOpaqueToken } from "@openrin/server/crypto";
import { AppError, validateJson } from "@openrin/server/errors";
import {
  DEFAULT_DEPLOY_CONFIG,
  readDeployConfig,
  resolveInstallationBinding,
  type StoredPluginDeployConfig,
  saveDeployConfig,
  toPublicStatus,
} from "./deploy-store.ts";
import {
  buildGitHubAppManifest,
  createInstallationAccessToken,
  exchangeGitHubAppManifestCode,
  getRinPluginsVariable,
  listAppInstallations,
} from "./github-app.ts";

const GITHUB_APP_STATE_COOKIE = "rin_gh_app_state";

export function registerManifestRoutes(app: Router<ServerEnv>): void {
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

    let plugins: string[] = [];
    if (bound.installation.repoFullName) {
      const token = await createInstallationAccessToken(
        cfg.app.id,
        cfg.app.privateKeyPem,
        target.id,
      );
      plugins = await getRinPluginsVariable(token, bound.installation.repoFullName).catch(() => []);
    }

    return c.json(
      toPublicStatus(next, plugins, {
        availableRepos: bound.repos,
        availableBranches: bound.branches,
        availableWorkflows: bound.workflows,
      }),
    );
  });

  app.delete("/github-app", async (c) => {
    const db = c.get("db");
    await saveDeployConfig(db, DEFAULT_DEPLOY_CONFIG);
    return c.json(toPublicStatus(DEFAULT_DEPLOY_CONFIG, []));
  });
}
