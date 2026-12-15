import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fetchRemoteWorkerBindings, mergeRemoteBindingsIntoWranglerConfig } from "./cf-bindings.ts";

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

async function ensureD1Database(root: string, dbName: string): Promise<string> {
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

  console.log(`Creating D1 database "${dbName}"...`);
  const createOut = runCapture(["bun", "x", "wrangler", "d1", "create", dbName], root);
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

function patchWranglerConfig(
  rawJsonc: string,
  options: { workerName: string; dbName: string; dbId: string },
): string {
  let next = rawJsonc
    .replace(/"name":\s*"[^"]+"/, `"name": "${options.workerName}"`)
    .replace(/"database_name":\s*"[^"]+"/, `"database_name": "${options.dbName}"`)
    .replace(/"database_id":\s*"[^"]+"/, `"database_id": "${options.dbId}"`);

  if (!/"workers_dev"\s*:/.test(next)) {
    next = next.replace(
      `"name": "${options.workerName}",`,
      `"name": "${options.workerName}",\n  "workers_dev": true,`,
    );
  }

  return next;
}

function extractDeployedUrl(wranglerOutput: string, workerName: string): string | null {
  const clean = stripAnsi(wranglerOutput);
  const preferred = clean.match(
    new RegExp(`https://${workerName}\\.[a-z0-9-]+\\.workers\\.dev`, "i"),
  );
  if (preferred?.[0]) {
    return preferred[0];
  }
  const generic = clean.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/i);
  return generic?.[0] ?? null;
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

async function main() {
  const root = process.cwd();
  const workerName = process.env.WORKER_NAME?.trim() || "rin-next";
  const dbName = process.env.DB_NAME?.trim() || "rin-next";

  if (
    (workerName === "rin-server" || dbName === "rin") &&
    process.env.ALLOW_PROD_DEPLOY !== "true"
  ) {
    throw new Error(
      `Refusing to target protected resource (${workerName} / ${dbName}) without ALLOW_PROD_DEPLOY=true.`,
    );
  }

  const dbId = await ensureD1Database(root, dbName);
  await ensureD1ReadReplication(dbId);
  const wranglerPath = resolve(root, "apps/web/wrangler.jsonc");
  const originalJsonc = readFileSync(wranglerPath, "utf8");

  let deployOutput = "";
  try {
    const patched = patchWranglerConfig(originalJsonc, {
      workerName,
      dbName,
      dbId,
    });
    writeFileSync(wranglerPath, patched, "utf8");

    console.log(`Applying remote D1 migrations for "${dbName}"...`);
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
        "apps/web/wrangler.jsonc",
      ],
      root,
      { CI: "true" },
    );

    rmSync(resolve(root, "apps/web/dist"), { recursive: true, force: true });
    console.log("Building Admin + Web Worker...");
    runCapture(["bun", "run", "build"], root);

    const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
    const distWranglerPath = resolve(root, "apps/web/dist/server/wrangler.json");
    if (apiToken && accountId) {
      const remoteBindings = await fetchRemoteWorkerBindings({
        accountId,
        apiToken,
        workerName,
      });
      if (remoteBindings.length > 0) {
        const distConfig = JSON.parse(readFileSync(distWranglerPath, "utf8")) as Record<
          string,
          unknown
        >;
        const { config: mergedConfig, preserved } = mergeRemoteBindingsIntoWranglerConfig(
          distConfig,
          remoteBindings,
        );
        if (preserved.length > 0) {
          writeFileSync(distWranglerPath, JSON.stringify(mergedConfig, null, 2), "utf8");
          console.log(
            `Preserved ${preserved.length} Cloudflare Dashboard binding(s) for "${workerName}": ${preserved.join(", ")}`,
          );
        }
      }
    }

    console.log(`Deploying Worker "${workerName}"...`);
    deployOutput = runCapture(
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
  } finally {
    writeFileSync(wranglerPath, originalJsonc, "utf8");
  }

  const deployedUrl = extractDeployedUrl(deployOutput, workerName);
  if (!deployedUrl) {
    throw new Error("Wrangler deploy completed, but no *.workers.dev URL was found in output.");
  }

  console.log(`\nDeployed URL: ${deployedUrl}`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `url=${deployedUrl}\n`, "utf8");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
