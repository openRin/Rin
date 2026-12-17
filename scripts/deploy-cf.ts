import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  fetchRemoteWorkerBindings,
  mergeRemoteBindingsIntoWranglerConfig,
  type RemoteWorkerBinding,
} from "./cf-bindings.ts";
import {
  assertDistinctMirrorBucket,
  buildMirrorWorkerRoutes,
  ensureMirrorBootstrapIndex,
  ensureMirrorZoneRules,
  ensureR2Bucket,
  ensureR2CustomDomain,
  purgeZoneUrls,
  resolveMirrorConfig,
  resolveZoneForDomain,
  uploadMirrorAssets,
} from "./sync-r2-mirror.ts";

interface WranglerD1Entry {
  uuid?: string;
  id?: string;
  name?: string;
}

const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");

function stripAnsi(input: string): string {
  return input.replace(ANSI_RE, "");
}

function runCapture(cmd: string[], cwd: string, extraEnv?: Record<string, string>): string {
  const proc = spawnSync(cmd[0]!, cmd.slice(1), {
    cwd,
    env: { ...process.env, ...extraEnv },
    encoding: "utf8",
  });
  const combined = `${proc.stdout ?? ""}${proc.stderr ?? ""}`;
  if (proc.stdout) process.stdout.write(proc.stdout);
  if (proc.stderr) process.stderr.write(proc.stderr);
  if (proc.status !== 0) {
    throw new Error(`Command failed (${proc.status}): ${cmd.join(" ")}`);
  }
  return combined;
}

function runQuietCapture(
  cmd: string[],
  cwd: string,
): { status: number; stdout: string; stderr: string } {
  const proc = spawnSync(cmd[0]!, cmd.slice(1), {
    cwd,
    env: process.env,
    encoding: "utf8",
  });
  return {
    status: proc.status ?? 1,
    stdout: proc.stdout ?? "",
    stderr: proc.stderr ?? "",
  };
}

function findD1Uuid(listOutput: string, dbName: string): string | null {
  try {
    const clean = stripAnsi(listOutput).trim();
    const jsonStart = clean.indexOf("[");
    if (jsonStart < 0) return null;
    const parsed = JSON.parse(clean.slice(jsonStart)) as WranglerD1Entry[];
    const match = parsed.find((entry) => entry.name === dbName);
    return match?.uuid ?? match?.id ?? null;
  } catch {
    return null;
  }
}

function extractUuidFromCreateOutput(output: string): string | null {
  const clean = stripAnsi(output);
  const match = clean.match(
    /"?(?:database_id|uuid)"?\s*[:=]\s*"?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"?/i,
  );
  return match?.[1] ?? null;
}

export const VALID_D1_LOCATIONS = ["weur", "eeur", "apac", "oc", "wnam", "enam"] as const;
export type D1LocationHint = (typeof VALID_D1_LOCATIONS)[number];

export function resolveD1Location(
  env: Record<string, string | undefined> = process.env,
): D1LocationHint {
  const raw = env.D1_LOCATION?.trim() || env.DB_LOCATION?.trim();
  if (!raw) {
    return "apac";
  }
  const normalized = raw.toLowerCase();
  if ((VALID_D1_LOCATIONS as readonly string[]).includes(normalized)) {
    return normalized as D1LocationHint;
  }
  throw new Error(
    `Invalid D1_LOCATION "${raw}". Expected one of: ${VALID_D1_LOCATIONS.join(", ")}.`,
  );
}

export function resolveQueueName(
  parsedRoot: ParsedRootWranglerConfig,
  workerName: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return (
    env.QUEUE_NAME?.trim() ||
    parsedRoot.queues?.producers?.[0]?.queue?.trim() ||
    `${workerName}-tasks`
  );
}

async function ensureD1Database(
  root: string,
  dbName: string,
  location: D1LocationHint,
): Promise<string> {
  const listRes = runQuietCapture(["bun", "x", "wrangler", "d1", "list", "--json"], root);
  if (listRes.status === 0) {
    const existing = findD1Uuid(listRes.stdout, dbName);
    if (existing) {
      console.log(`Found existing D1 database "${dbName}" (${existing}).`);
      return existing;
    }
  } else {
    console.warn(`wrangler d1 list returned status ${listRes.status}: ${listRes.stderr}`);
  }

  console.log(`Creating D1 database "${dbName}" in location "${location}"...`);
  const createOut = runCapture(
    ["bun", "x", "wrangler", "d1", "create", dbName, "--location", location],
    root,
  );
  const directUuid = extractUuidFromCreateOutput(createOut);
  if (directUuid) {
    return directUuid;
  }

  const retryList = runCapture(["bun", "x", "wrangler", "d1", "list", "--json"], root);
  const resolved = findD1Uuid(retryList, dbName);
  if (!resolved) {
    throw new Error(`Unable to resolve D1 database UUID for "${dbName}".`);
  }
  return resolved;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function extractDeployedUrl(wranglerOutput: string, workerName: string): string | null {
  const clean = stripAnsi(wranglerOutput);
  const preferred = clean.match(
    new RegExp(`https://${escapeRegExp(workerName)}\\.[a-z0-9-]+\\.workers\\.dev`, "i"),
  );
  if (preferred?.[0]) {
    return preferred[0];
  }
  const generic = clean.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/i);
  if (generic?.[0]) {
    return generic[0];
  }
  const lines = clean.split(/\r?\n/);
  let inTriggers = false;
  for (const line of lines) {
    if (/^Deployed\b.*\btriggers/i.test(line.trim())) {
      inTriggers = true;
      continue;
    }
    if (inTriggers) {
      const httpMatch = line.match(/https?:\/\/[^\s)]+/i);
      if (httpMatch?.[0]) {
        return httpMatch[0].replace(/\/\*$/, "").replace(/\/+$/, "");
      }
      const domainMatch = line.match(
        /^\s*([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:\s*\(custom domain\)|\s*\/\*|\s*$)/i,
      );
      if (domainMatch?.[1]) {
        return `https://${domainMatch[1]}`;
      }
    }
  }
  return null;
}

async function ensureD1ReadReplication(dbId: string): Promise<void> {
  const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (!token || !accountId) {
    return;
  }
  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${dbId}`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ read_replication: { mode: "auto" } }),
      },
    );
    if (res.ok) {
      console.log(`Enabled D1 global read replication (mode=auto) for "${dbId}".`);
    } else {
      const detail = await res.text().catch(() => "");
      console.warn(
        `Skipped D1 read replication setup (HTTP ${res.status}): ${detail.slice(0, 200)}`,
      );
    }
  } catch (err) {
    console.warn("Skipped D1 read replication setup due to network error:", err);
  }
}

const PLACEHOLDER_D1_ID = "00000000-0000-0000-0000-000000000000";

export function isD1PermissionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /(?:authentication error|code:\s*10000|unauthorized|forbidden|permission|status\s*40[13]|not authorized)/i.test(
    msg,
  );
}

export function resolveDeployTargetNames(
  parsedRoot: ParsedRootWranglerConfig,
  env: Record<string, string | undefined> = process.env,
): { workerName: string; dbName: string } {
  const rootD1 = parsedRoot.d1_databases?.[0];
  return {
    workerName: env.WORKER_NAME?.trim() || parsedRoot.name?.trim() || "rin-next",
    dbName: env.DB_NAME?.trim() || rootD1?.database_name?.trim() || "rin-next",
  };
}

export function resolveD1DatabaseIdFromBindings(
  remoteBindings: readonly RemoteWorkerBinding[],
  bindingName = "DB",
): string | null {
  const match = remoteBindings.find((b) => b.type === "d1" && b.name === bindingName);
  const id = match?.id ?? match?.database_id;
  return typeof id === "string" && id.trim() ? id.trim() : null;
}

async function ensureQueue(root: string, queueName: string): Promise<void> {
  const listRes = runQuietCapture(["bun", "x", "wrangler", "queues", "list"], root);
  if (listRes.status === 0 && listRes.stdout.includes(queueName)) {
    console.log(`Found existing Queue "${queueName}".`);
    return;
  }
  console.log(`Creating Cloudflare Queue "${queueName}"...`);
  const createRes = runQuietCapture(["bun", "x", "wrangler", "queues", "create", queueName], root);
  if (createRes.status === 0) {
    if (createRes.stdout) process.stdout.write(createRes.stdout);
    return;
  }
  const combined = `${createRes.stdout}\n${createRes.stderr}`;
  if (/already exists|11009/i.test(combined)) {
    console.log(`Queue "${queueName}" already exists.`);
    return;
  }
  if (createRes.stderr) process.stderr.write(createRes.stderr);
  throw new Error(
    `Command failed (${createRes.status}): bun x wrangler queues create ${queueName}`,
  );
}

interface ParsedRootWranglerConfig {
  name?: string;
  workers_dev?: boolean;
  vars?: Record<string, string>;
  triggers?: {
    crons?: string[];
  };
  queues?: {
    producers?: Array<{ binding?: string; queue?: string }>;
    consumers?: Array<{ queue?: string; max_batch_size?: number }>;
  };
  routes?: Array<{
    pattern: string;
    custom_domain?: boolean;
    zone_name?: string;
  }>;
  r2_buckets?: Array<{
    binding?: string;
    bucket_name?: string;
  }>;
  d1_databases?: Array<{
    binding?: string;
    database_name?: string;
    database_id?: string;
    migrations_dir?: string;
  }>;
  [key: string]: unknown;
}

async function main() {
  const root = process.cwd();
  const isWorkersCi = process.env.WORKERS_CI === "1";
  const wranglerPath = resolve(root, "wrangler.jsonc");
  const originalJsonc = readFileSync(wranglerPath, "utf8");
  const parsedRoot = Bun.JSONC.parse(originalJsonc) as ParsedRootWranglerConfig;
  const rootD1 = parsedRoot.d1_databases?.[0];
  const hasProvisionedD1 = Boolean(rootD1?.database_id && rootD1.database_id !== PLACEHOLDER_D1_ID);
  const hasExplicitOverrides = Boolean(
    process.env.WORKER_NAME?.trim() || process.env.DB_NAME?.trim(),
  );
  const useProvisionedConfig = hasProvisionedD1 && !hasExplicitOverrides;

  const { workerName, dbName } = resolveDeployTargetNames(parsedRoot);
  const d1Location = resolveD1Location();
  const queueName = resolveQueueName(parsedRoot, workerName);

  if (
    !useProvisionedConfig &&
    !isWorkersCi &&
    (workerName === "rin-server" || dbName === "rin") &&
    process.env.ALLOW_PROD_DEPLOY !== "true"
  ) {
    throw new Error(
      `Refusing to target protected resource (${workerName} / ${dbName}) without ALLOW_PROD_DEPLOY=true.`,
    );
  }

  const distWranglerPath = resolve(root, "apps/web/dist/server/wrangler.json");
  if (!(isWorkersCi && existsSync(distWranglerPath))) {
    rmSync(resolve(root, "apps/web/dist"), { recursive: true, force: true });
    console.log("Building Admin + Web Worker...");
    runCapture(["bun", "run", "build"], root);
  }

  const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const remoteBindings =
    apiToken && accountId
      ? await fetchRemoteWorkerBindings({ accountId, apiToken, workerName })
      : [];

  let dbId: string | null =
    process.env.DB_ID?.trim() ||
    (useProvisionedConfig ? rootD1!.database_id! : null) ||
    resolveD1DatabaseIdFromBindings(remoteBindings, rootD1?.binding || "DB");

  if (!dbId) {
    try {
      dbId = await ensureD1Database(root, dbName, d1Location);
    } catch (err) {
      if (isWorkersCi && isD1PermissionError(err)) {
        console.warn(
          "Workers Builds token lacks D1 permission; proceeding without explicit database_id.",
        );
        dbId = null;
      } else {
        throw err;
      }
    }
  }

  if (dbId) {
    await ensureD1ReadReplication(dbId);
  }

  try {
    await ensureQueue(root, queueName);
  } catch (err) {
    if (isWorkersCi && isD1PermissionError(err)) {
      console.warn(
        `Build token lacks Queues:Edit permission; skipped creating queue "${queueName}". Ensure it exists in Cloudflare Dashboard.`,
      );
    } else {
      throw err;
    }
  }

  let distConfig = JSON.parse(readFileSync(distWranglerPath, "utf8")) as ParsedRootWranglerConfig;
  distConfig.name = workerName;
  distConfig.queues = {
    producers: [{ binding: "TASK_QUEUE", queue: queueName }],
    consumers: [{ queue: queueName, max_batch_size: 1 }],
  };
  if (distConfig.workers_dev === undefined && !useProvisionedConfig) {
    distConfig.workers_dev = true;
  }
  if (Array.isArray(distConfig.d1_databases) && distConfig.d1_databases.length > 0) {
    const nextD1 = {
      ...distConfig.d1_databases[0],
      database_name: dbName,
    };
    if (dbId) {
      nextD1.database_id = dbId;
    } else {
      delete nextD1.database_id;
    }
    distConfig.d1_databases[0] = nextD1;
  }

  const crons = (process.env.WORKER_CRONS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (crons.length > 0) {
    distConfig.triggers = {
      ...(distConfig.triggers ?? {}),
      crons,
    };
  }

  const customDomains = (process.env.WORKER_CUSTOM_DOMAINS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const { mirrorDomains, siteBucketName } = resolveMirrorConfig(
    process.env,
    workerName,
    remoteBindings,
  );
  const mediaBucketName = process.env.MEDIA_BUCKET_NAME?.trim() || "";
  let zoneId = process.env.CLOUDFLARE_ZONE_ID?.trim() || "";
  let zoneName = process.env.CLOUDFLARE_ZONE_NAME?.trim() || "";

  if (customDomains.length > 0) {
    distConfig.routes = customDomains.map((pattern) => ({ pattern, custom_domain: true }));
    distConfig.vars = {
      ...(distConfig.vars ?? {}),
      SITE_ORIGIN: `https://${customDomains[0]}`,
    };
  } else if (mirrorDomains.length > 0) {
    if ((!zoneId || !zoneName) && apiToken) {
      const resolvedZone = await resolveZoneForDomain({ domain: mirrorDomains[0]!, apiToken });
      if (resolvedZone) {
        zoneId ||= resolvedZone.zoneId;
        zoneName ||= resolvedZone.zoneName;
      }
    }
    if (siteBucketName) {
      const bucketRes = await ensureR2Bucket({
        accountId,
        apiToken,
        bucketName: siteBucketName,
        root,
      });
      if (bucketRes.ok) {
        console.log(
          bucketRes.created
            ? `Created R2 mirror bucket "${siteBucketName}".`
            : `Using existing R2 mirror bucket "${siteBucketName}".`,
        );
      } else {
        console.warn(
          `Skipped auto-creating R2 mirror bucket "${siteBucketName}": ${bucketRes.skippedReason}`,
        );
      }
    }
    distConfig.routes = buildMirrorWorkerRoutes(mirrorDomains, zoneName || undefined);
    distConfig.vars = {
      ...(distConfig.vars ?? {}),
      SITE_ORIGIN: `https://${mirrorDomains[0]}`,
    };
  }

  if (siteBucketName) {
    const existingBuckets = Array.isArray(distConfig.r2_buckets) ? distConfig.r2_buckets : [];
    if (!existingBuckets.some((b) => b.binding === "SITE_BUCKET")) {
      distConfig.r2_buckets = [
        ...existingBuckets,
        { binding: "SITE_BUCKET", bucket_name: siteBucketName },
      ];
    }
  }

  if (mediaBucketName) {
    const bucketRes = await ensureR2Bucket({
      accountId,
      apiToken,
      bucketName: mediaBucketName,
      root,
    });
    if (bucketRes.ok) {
      console.log(
        bucketRes.created
          ? `Created R2 media bucket "${mediaBucketName}".`
          : `Using existing R2 media bucket "${mediaBucketName}".`,
      );
    } else {
      console.warn(
        `Skipped auto-creating R2 media bucket "${mediaBucketName}": ${bucketRes.skippedReason}`,
      );
    }
    const existingBuckets = Array.isArray(distConfig.r2_buckets) ? distConfig.r2_buckets : [];
    if (!existingBuckets.some((b) => b.binding === "MEDIA_BUCKET")) {
      distConfig.r2_buckets = [
        ...existingBuckets,
        { binding: "MEDIA_BUCKET", bucket_name: mediaBucketName },
      ];
    }
  }

  if (remoteBindings.length > 0) {
    const { config: mergedConfig, preserved } = mergeRemoteBindingsIntoWranglerConfig(
      distConfig,
      remoteBindings,
    );
    distConfig = mergedConfig as ParsedRootWranglerConfig;
    if (preserved.length > 0) {
      console.log(
        `Preserved ${preserved.length} Cloudflare Dashboard binding(s) for "${workerName}": ${preserved.join(", ")}`,
      );
    }
  }
  assertDistinctMirrorBucket(distConfig.r2_buckets);
  writeFileSync(distWranglerPath, JSON.stringify(distConfig, null, 2), "utf8");

  if (dbId) {
    console.log(`Applying remote D1 migrations for "${dbName}"...`);
    try {
      runCapture(
        [
          "bun",
          "x",
          "wrangler",
          "d1",
          "migrations",
          "apply",
          "DB",
          "--remote",
          "-y",
          "--config",
          "apps/web/dist/server/wrangler.json",
        ],
        root,
        { CI: "true" },
      );
    } catch (err) {
      if (isWorkersCi && isD1PermissionError(err)) {
        console.warn(
          "Build token lacks D1:Edit permission; skipped CLI migrations — finish setup at /admin/setup or apply migrations in Admin -> Settings.",
        );
      } else {
        throw err;
      }
    }
  } else if (isWorkersCi) {
    console.warn(
      "Build token lacks D1:Edit permission; skipped CLI migrations — finish setup at /admin/setup or apply migrations in Admin -> Settings.",
    );
  }

  console.log(`Deploying Worker "${workerName}"...`);
  const deployOutput = runCapture(
    [
      "bun",
      "x",
      "wrangler",
      "deploy",
      "--keep-vars",
      "--config",
      "apps/web/dist/server/wrangler.json",
    ],
    root,
    { CI: "true" },
  );

  if (siteBucketName) {
    try {
      const uploadedCount = await uploadMirrorAssets({
        clientDistDir: resolve(root, "apps/web/dist/client"),
        bucketName: siteBucketName,
        accountId,
        apiToken,
        root,
      });
      console.log(
        `Synced ${uploadedCount} static asset(s) to R2 mirror bucket "${siteBucketName}".`,
      );
      const bootstrapped = await ensureMirrorBootstrapIndex({
        accountId,
        apiToken,
        bucketName: siteBucketName,
        root,
      });
      if (bootstrapped) {
        console.log(`Seeded /admin/setup redirect index.html in "${siteBucketName}".`);
      }
    } catch (err) {
      if (isWorkersCi && isD1PermissionError(err)) {
        console.warn(
          `Build token lacks R2 permission; skipped uploading assets to "${siteBucketName}".`,
        );
      } else {
        throw err;
      }
    }
  }

  if (mirrorDomains.length > 0) {
    const attachedMirrorDomains: string[] = [];
    const failedMirrorDomains: string[] = [];
    if (siteBucketName && zoneId) {
      for (const domain of mirrorDomains) {
        const domainRes = await ensureR2CustomDomain({
          accountId,
          apiToken,
          bucketName: siteBucketName,
          domain,
          zoneId,
          workerName,
          root,
        });
        if (domainRes.ok) {
          attachedMirrorDomains.push(domain);
          console.log(
            domainRes.created
              ? `Attached R2 custom domain "${domain}" to "${siteBucketName}".`
              : `R2 custom domain "${domain}" already attached to "${siteBucketName}".`,
          );
        } else {
          failedMirrorDomains.push(`${domain}: ${domainRes.skippedReason}`);
          console.warn(
            `Failed attaching R2 custom domain "${domain}" to "${siteBucketName}": ${domainRes.skippedReason}`,
          );
        }
      }
    }
    if (zoneId && apiToken) {
      if (attachedMirrorDomains.length > 0) {
        try {
          await ensureMirrorZoneRules({ zoneId, apiToken, domains: attachedMirrorDomains });
          console.log(
            `Updated Cloudflare Zone Transform & Cache Rules for ${attachedMirrorDomains.join(", ")}.`,
          );
          await purgeZoneUrls({
            zoneId,
            apiToken,
            urls: attachedMirrorDomains.flatMap((d) => [
              `https://${d}/`,
              `https://${d}/index.html`,
            ]),
          });
        } catch (err) {
          console.warn(
            `Skipped updating Cloudflare Zone Transform & Cache Rules: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      if (failedMirrorDomains.length > 0) {
        throw new Error(
          `R2 mirror custom domain attachment failed (${failedMirrorDomains.join("; ")}); skipped Zone Transform Rules to avoid breaking the live site.`,
        );
      }
    } else {
      console.warn(
        `CLOUDFLARE_API_TOKEN is not set; skipped automatic Zone ID lookup and Cloudflare Transform/Cache Rules for ${mirrorDomains.join(", ")}. Set CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID and re-run \`bun run deploy\` to provision Clean URL Transform Rules and edge Cache Rule automatically.`,
      );
    }
  }

  const deployedUrl =
    (customDomains[0] ? `https://${customDomains[0]}` : null) ??
    (mirrorDomains[0] ? `https://${mirrorDomains[0]}` : null) ??
    extractDeployedUrl(deployOutput, workerName);
  if (deployedUrl) {
    console.log(`\nDeployed URL: ${deployedUrl}`);
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `url=${deployedUrl}\n`, "utf8");
    }
  } else if (process.env.WORKERS_CI === "1") {
    console.log(`\nWorker "${workerName}" deployed via Workers Builds.`);
  } else {
    throw new Error("Wrangler deploy completed, but no *.workers.dev URL was found in output.");
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
