import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, resolve } from "node:path";
import less, { type LessPlugin } from "less";
import { withBase } from "./paths.ts";
import type { CompiledStyleAsset } from "./types.ts";

function createNodeResolvePlugin(entryDir: string): LessPlugin {
  const req = createRequire(resolve(entryDir, "package.json"));
  const fallbackReq = createRequire(import.meta.url);

  return {
    install(lessInstance, pluginManager) {
      class NodePackageFileManager extends lessInstance.FileManager {
        override supports(filename: string): boolean {
          return (
            filename.startsWith("@") || (!filename.startsWith(".") && !filename.startsWith("/"))
          );
        }

        override supportsSync(filename: string): boolean {
          return this.supports(filename);
        }

        override async loadFile(
          filename: string,
          currentDirectory: string,
        ): Promise<{ contents: string; filename: string }> {
          const localReq = currentDirectory
            ? createRequire(resolve(currentDirectory, "package.json"))
            : req;

          let resolvedPath: string | null = null;
          for (const candidateReq of [localReq, req, fallbackReq]) {
            try {
              resolvedPath = candidateReq.resolve(filename);
              break;
            } catch {
              // try next resolver
            }
          }

          if (!resolvedPath) {
            throw new Error(`Less could not resolve import "${filename}" from ${currentDirectory}`);
          }

          return {
            contents: readFileSync(resolvedPath, "utf8"),
            filename: resolvedPath,
          };
        }
      }

      pluginManager.addFileManager(new NodePackageFileManager());
    },
  };
}

export async function compileLessFiles(
  entries: string[],
  opts: { base?: string; minify?: boolean } = {},
): Promise<CompiledStyleAsset[]> {
  if (entries.length === 0) return [];
  const base = opts.base ?? "/";
  const minify = opts.minify ?? true;
  const cssParts: string[] = [];

  for (const entryPath of entries) {
    const absPath = resolve(entryPath);
    const raw = readFileSync(absPath, "utf8");
    const ext = extname(absPath).toLowerCase();

    if (ext === ".css") {
      cssParts.push(raw);
      continue;
    }

    const result = await less.render(raw, {
      filename: absPath,
      paths: [dirname(absPath)],
      compress: minify,
      plugins: [createNodeResolvePlugin(dirname(absPath))],
    });
    cssParts.push(result.css);
  }

  const combined = cssParts.join("\n");
  const hash = createHash("sha256").update(combined).digest("hex").slice(0, 8);
  const relPath = `assets/style.${hash}.css`;

  return [
    {
      path: relPath,
      href: withBase(base, relPath),
      css: combined,
    },
  ];
}
