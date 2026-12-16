import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function writeClientHeaders(webClientDist: string, includeAdmin: boolean): Promise<void> {
  const headersPath = resolve(webClientDist, "_headers");
  let existing = "";
  if (await exists(headersPath)) {
    existing = await readFile(headersPath, "utf8");
  }

  const extraRules: string[] = [];
  if (!existing.split("\n").includes("/assets/*")) {
    extraRules.push("/assets/*\n  Cache-Control: public, max-age=31536000, immutable");
  }
  if (!existing.includes("/favicon.png")) {
    extraRules.push("/favicon.png\n  Cache-Control: public, max-age=31536000, immutable");
  }
  if (!existing.includes("/favicon.ico")) {
    extraRules.push("/favicon.ico\n  Cache-Control: public, max-age=31536000, immutable");
  }
  if (includeAdmin) {
    if (!existing.includes("/admin/\n")) {
      extraRules.push("/admin/\n  Cache-Control: no-cache, must-revalidate");
    }
    if (!existing.includes("/admin/index.html")) {
      extraRules.push("/admin/index.html\n  Cache-Control: no-cache, must-revalidate");
    }
    if (!existing.includes("/admin/assets/*")) {
      extraRules.push("/admin/assets/*\n  Cache-Control: public, max-age=31536000, immutable");
    }
    if (!existing.includes("/admin/favicon.png")) {
      extraRules.push("/admin/favicon.png\n  Cache-Control: public, max-age=31536000, immutable");
    }
  }

  const trimmedExisting = existing.trimEnd();
  const nextContent =
    extraRules.length > 0
      ? `${trimmedExisting ? `${trimmedExisting}\n\n` : ""}${extraRules.join("\n\n")}\n`
      : `${trimmedExisting}\n`;

  await writeFile(headersPath, nextContent, "utf8");
}

async function main() {
  const root = process.cwd();
  const webClientDist = resolve(root, "apps/web/dist/client");
  if (!(await exists(webClientDist))) {
    throw new Error(
      `Web client build output not found at ${webClientDist}. Run "bun run build:web" first.`,
    );
  }

  if (process.env.RIN_EMBED_ADMIN === "false") {
    await writeClientHeaders(webClientDist, false);
    console.log("Skipping embedded Admin assembly (RIN_EMBED_ADMIN=false).");
    return;
  }

  const adminDist = resolve(root, "apps/admin/dist");
  const targetDir = resolve(webClientDist, "admin");

  if (!(await exists(adminDist))) {
    throw new Error(
      `Admin build output not found at ${adminDist}. Run "bun run build:admin" first.`,
    );
  }

  await rm(targetDir, { recursive: true, force: true });
  await mkdir(targetDir, { recursive: true });
  await cp(adminDist, targetDir, { recursive: true });
  // Remove standalone SPA _headers inside /admin/ so Cloudflare Assets uses top-level _headers only.
  await rm(resolve(targetDir, "_headers"), { force: true });

  await writeClientHeaders(webClientDist, true);
  console.log(`Embedded Admin assets assembled into ${targetDir}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
