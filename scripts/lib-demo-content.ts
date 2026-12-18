import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export function findDemoContentDir(workspaceRoot: string): string {
  const override = process.env.DEMO_CONTENT_DIR?.trim();
  if (override && existsSync(join(override, "manifest.json"))) {
    return resolve(override);
  }

  const rinPluginsDir = resolve(workspaceRoot, ".rin-plugins");
  const candidates: Array<{ dir: string; isDemoPlugin: boolean }> = [];

  const scanDir = (dir: string, depth: number) => {
    if (depth > 3 || !existsSync(dir)) return;
    const contentDir = join(dir, "content");
    if (existsSync(join(contentDir, "manifest.json"))) {
      let isDemoPlugin = false;
      const pluginManifest = join(dir, "rin-plugin.json");
      if (existsSync(pluginManifest)) {
        try {
          const parsed = JSON.parse(readFileSync(pluginManifest, "utf8")) as { id?: string };
          isDemoPlugin = parsed.id === "demo-mode";
        } catch {
          // Ignore malformed manifest
        }
      }
      candidates.push({ dir: contentDir, isDemoPlugin });
    }
    if (depth === 3) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        scanDir(join(dir, entry.name), depth + 1);
      }
    }
  };

  if (existsSync(rinPluginsDir)) {
    scanDir(rinPluginsDir, 0);
    const preferred = candidates.find((c) => c.isDemoPlugin) ?? candidates[0];
    if (preferred) {
      return preferred.dir;
    }
  }

  const sibling = resolve(workspaceRoot, "../plugin-demo-mode/content");
  if (existsSync(join(sibling, "manifest.json"))) {
    return sibling;
  }

  const pluginEntries = existsSync(rinPluginsDir)
    ? readdirSync(rinPluginsDir).join(", ") || "(empty)"
    : "(missing)";
  throw new Error(
    `Unable to locate demo-mode content directory (.rin-plugins: ${pluginEntries}). Set DEMO_CONTENT_DIR or run plugins:sync first.`,
  );
}
