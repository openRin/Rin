/// <reference types="bun" />
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

interface ManifestImageSpec {
  archivePath: string;
  sha256: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
}

interface UploadedMediaEntry {
  archivePath: string;
  sha256: string;
  variants?: Array<{ preset: string }>;
}

const VARIANT_PRESETS = [
  { preset: "sm", maxWidth: 320, quality: 78 },
  { preset: "md", maxWidth: 768, quality: 78 },
  { preset: "lg", maxWidth: 1440, quality: 75 },
] as const;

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

function detectImageTool(): "magick" | "convert" | "ffmpeg" | null {
  for (const cmd of ["magick", "convert", "ffmpeg"] as const) {
    const check = Bun.spawnSync(["which", cmd]);
    if (check.exitCode === 0) return cmd;
  }
  return null;
}

function createWebpVariant(
  tool: "magick" | "convert" | "ffmpeg",
  srcPath: string,
  outPath: string,
  maxWidth: number,
  quality: number,
): { bytes: Uint8Array; width: number; height: number } | null {
  if (tool === "magick" || tool === "convert") {
    const proc = Bun.spawnSync([
      tool,
      srcPath,
      "-resize",
      `${maxWidth}x>`,
      "-quality",
      String(quality),
      outPath,
    ]);
    if (proc.exitCode !== 0) return null;
    const identTool = tool === "magick" ? ["magick", "identify"] : ["identify"];
    const ident = Bun.spawnSync([...identTool, "-format", "%w %h", outPath]);
    const [wRaw, hRaw] = ident.stdout.toString().trim().split(/\s+/);
    const width = Number(wRaw);
    const height = Number(hRaw);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return null;
    }
    return { bytes: new Uint8Array(readFileSync(outPath)), width, height };
  }

  const ff = Bun.spawnSync([
    "ffmpeg",
    "-y",
    "-loglevel",
    "error",
    "-i",
    srcPath,
    "-vf",
    `scale='min(${maxWidth},iw)':-2`,
    "-c:v",
    "libwebp",
    "-quality",
    String(quality),
    outPath,
  ]);
  if (ff.exitCode !== 0) return null;
  const probe = Bun.spawnSync([
    "ffprobe",
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height",
    "-of",
    "csv=s=x:p=0",
    outPath,
  ]);
  const [wRaw, hRaw] = probe.stdout.toString().trim().split("x");
  const width = Number(wRaw);
  const height = Number(hRaw);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return { bytes: new Uint8Array(readFileSync(outPath)), width, height };
}

async function fetchWithRetry(url: string, init?: RequestInit, retries = 5): Promise<Response> {
  let lastErr: unknown;
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, init);
      if (res.status < 500) return res;
      const rawBody = (await res.text().catch(() => "")).trim();
      const titleMatch = rawBody.match(/<title[^>]*>([^<]+)<\/title>/i);
      const errMatch = rawBody.match(/\bError\s+\d+\b[^<\n]{0,80}/i);
      const summary = titleMatch?.[1]?.trim() || errMatch?.[0]?.trim() || rawBody.slice(0, 300);
      lastErr = new Error(`HTTP ${res.status} for ${url}${summary ? `: ${summary}` : ""}`);
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function main() {
  const rawSiteUrl = process.env.SITE_URL?.trim();
  if (!rawSiteUrl) {
    throw new Error("SITE_URL environment variable is required");
  }
  const siteUrl = rawSiteUrl.replace(/\/+$/, "");
  const workspaceRoot = process.cwd();
  const contentDir = findDemoContentDir(workspaceRoot);
  const tool = detectImageTool();
  console.log(
    `[sync-demo-media] Using contentDir=${contentDir}, imageTool=${tool ?? "none (no local variants)"}`,
  );

  // 1. Ensure demo user & DB are initialized
  const initialSeed = await fetchWithRetry(`${siteUrl}/api/v1/plugins/demo-mode/seed`, {
    method: "POST",
  });
  if (!initialSeed.ok) {
    throw new Error(`Initial seed failed: ${initialSeed.status} ${await initialSeed.text()}`);
  }

  // 2. Fetch demo credentials & authenticate as demo admin
  const infoRes = await fetchWithRetry(`${siteUrl}/api/v1/plugins/demo-mode/info`);
  if (!infoRes.ok) {
    throw new Error(`Failed to fetch demo info: ${infoRes.status}`);
  }
  const { username, password } = (await infoRes.json()) as {
    username: string;
    password: string;
  };

  const loginRes = await fetchWithRetry(`${siteUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password, mode: "token" }),
  });
  if (!loginRes.ok) {
    throw new Error(`Demo login failed: ${loginRes.status} ${await loginRes.text()}`);
  }
  const loginPayload = (await loginRes.json()) as { accessToken?: string };
  const authHeaders: Record<string, string> = {};
  if (loginPayload.accessToken) {
    authHeaders.Authorization = `Bearer ${loginPayload.accessToken}`;
  }
  const setCookie = loginRes.headers.get("set-cookie");
  if (setCookie) {
    authHeaders.Cookie = setCookie.split(";")[0] ?? setCookie;
  }

  // 3. Read manifest & already-uploaded entries
  const manifestRes = await fetchWithRetry(`${siteUrl}/api/v1/plugins/demo-mode/media-manifest`);
  if (!manifestRes.ok) {
    throw new Error(`Failed to fetch media-manifest: ${manifestRes.status}`);
  }
  const { images, uploaded } = (await manifestRes.json()) as {
    images: Record<string, ManifestImageSpec>;
    uploaded: Record<string, UploadedMediaEntry>;
  };

  const tmpDir = join(tmpdir(), `rin-demo-media-${Date.now()}`);
  mkdirSync(tmpDir, { recursive: true });

  let uploadedCount = 0;
  let skippedCount = 0;
  try {
    for (const [archivePath, spec] of Object.entries(images).sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const existing = uploaded[archivePath];
      if (
        existing &&
        existing.sha256 === spec.sha256 &&
        Array.isArray(existing.variants) &&
        existing.variants.length > 0
      ) {
        skippedCount += 1;
        continue;
      }

      const absFile = join(contentDir, archivePath);
      if (!existsSync(absFile)) {
        throw new Error(`Missing local demo image: ${absFile}`);
      }
      const rawBytes = new Uint8Array(readFileSync(absFile));
      const filename = archivePath.split("/").pop() ?? "image.jpg";

      const form = new FormData();
      form.append("archivePath", archivePath);
      form.append("width", String(spec.width));
      form.append("height", String(spec.height));
      form.append(
        "file",
        new File([rawBytes.buffer as ArrayBuffer], filename, { type: spec.mimeType }),
      );

      if (tool) {
        for (const presetSpec of VARIANT_PRESETS) {
          if (presetSpec.preset === "lg" && spec.width <= 1000) continue;
          const outFile = join(
            tmpDir,
            `${archivePath.replace(/[^a-zA-Z0-9._-]/g, "_")}.${presetSpec.preset}.webp`,
          );
          const variant = createWebpVariant(
            tool,
            absFile,
            outFile,
            presetSpec.maxWidth,
            presetSpec.quality,
          );
          if (variant) {
            form.append(
              `variant_${presetSpec.preset}`,
              new File([variant.bytes.buffer as ArrayBuffer], `${presetSpec.preset}.webp`, {
                type: "image/webp",
              }),
            );
            form.append(`variant_${presetSpec.preset}_w`, String(variant.width));
            form.append(`variant_${presetSpec.preset}_h`, String(variant.height));
          }
        }
      }

      const uploadRes = await fetchWithRetry(`${siteUrl}/api/v1/plugins/demo-mode/media`, {
        method: "POST",
        headers: authHeaders,
        body: form,
      });
      if (!uploadRes.ok) {
        throw new Error(
          `Upload failed for ${archivePath}: ${uploadRes.status} ${await uploadRes.text()}`,
        );
      }
      uploadedCount += 1;
      console.log(`[sync-demo-media] Uploaded ${archivePath}`);
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  // 4. Trigger seed so D1 updates with media_manifest fingerprint and /blob/... URLs
  const finalSeed = await fetchWithRetry(`${siteUrl}/api/v1/plugins/demo-mode/seed`, {
    method: "POST",
  });
  if (!finalSeed.ok) {
    throw new Error(`Final seed failed: ${finalSeed.status} ${await finalSeed.text()}`);
  }
  const finalPayload = await finalSeed.json();
  console.log(
    `[sync-demo-media] Done: uploaded=${uploadedCount}, skipped=${skippedCount}, seed=${JSON.stringify(finalPayload)}`,
  );
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
