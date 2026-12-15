import { cp } from "node:fs/promises";
import { build } from "vite";
import { webDir, workerConfig, writeWranglerConfig } from "./build-web.ts";

process.chdir(webDir);
const children: Bun.Subprocess[] = [];
let watcher: { close(): Promise<void> } | undefined;
let stopping = false;

function start(...args: string[]) {
  if (stopping) return;
  const child = Bun.spawn(["bun", "x", ...args], {
    stdio: ["inherit", "inherit", "inherit"],
    detached: process.platform !== "win32",
  });
  children.push(child);
  child.exited.then(stop);
}

async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    // Stop the whole process group, including Wrangler's local runtime.
    try {
      if (process.platform === "win32") child.kill();
      else process.kill(-child.pid, "SIGTERM");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") console.error(error);
    }
  }
  await watcher?.close();
  process.exit(code);
}

process.once("SIGINT", () => stop(130));
process.once("SIGTERM", () => stop(143));

try {
  start("vite", "--config", "vite.client.config.ts");
  await cp("public", "dist/client", { recursive: true });
  const config = workerConfig();
  const result = await build({
    ...config,
    mode: "development",
    // Keep wrangler.json in place across rebuilds.
    build: { ...config.build, watch: {}, emptyOutDir: false, minify: false },
  });
  if (!("on" in result)) throw new Error("Vite did not start the Worker watcher");
  watcher = result;

  await new Promise<void>((resolve, reject) => {
    result.on("event", (event) => {
      if (event.code === "BUNDLE_END") resolve();
      if (event.code === "ERROR") reject(event.error);
    });
  });
  await writeWranglerConfig();
  start("wrangler", "dev", "--config", "dist/server/wrangler.json", "--port", "4321");
} catch (error) {
  console.error(error);
  await stop(1);
}
