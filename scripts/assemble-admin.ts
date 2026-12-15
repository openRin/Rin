import { cp, mkdir, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  if (process.env.RIN_EMBED_ADMIN === "false") {
    console.log("Skipping embedded Admin assembly (RIN_EMBED_ADMIN=false).");
    return;
  }

  const root = process.cwd();
  const adminDist = resolve(root, "apps/admin/dist");
  const webClientDist = resolve(root, "apps/web/dist/client");
  const targetDir = resolve(webClientDist, "admin");

  if (!(await exists(adminDist))) {
    throw new Error(
      `Admin build output not found at ${adminDist}. Run "bun run build:admin" first.`,
    );
  }

  if (!(await exists(webClientDist))) {
    throw new Error(
      `Web client build output not found at ${webClientDist}. Run "bun run build:web" first.`,
    );
  }

  await rm(targetDir, { recursive: true, force: true });
  await mkdir(targetDir, { recursive: true });
  await cp(adminDist, targetDir, { recursive: true });

  console.log(`Embedded Admin assets assembled into ${targetDir}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
