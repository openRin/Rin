/// <reference types="bun" />
import { resolve } from "node:path";
import { syncPlugins } from "./lib/plugins.ts";

const workspaceRoot = resolve(import.meta.dir, "..");
const rawEnv = process.env.RIN_PLUGINS ?? "";
const forcedRawEnv = process.env.RIN_FORCE_PLUGINS ?? "";
const githubToken = process.env.GITHUB_TOKEN;

const result = await syncPlugins({
  rawEnv,
  forcedRawEnv,
  workspaceRoot,
  githubToken,
});

if (result.themes.length > 0 || result.modules.length > 0) {
  const forcedNote =
    result.forcedModules.length > 0 ? ` (locked: ${result.forcedModules.join(", ")})` : "";
  console.log(
    `[rin-plugins] Synced ${result.themes.length} theme(s) [${result.themes.join(", ")}] and ${result.modules.length} module(s) [${result.modules.join(", ")}]${forcedNote}.`,
  );
} else {
  console.log("[rin-plugins] No community plugins configured.");
}
