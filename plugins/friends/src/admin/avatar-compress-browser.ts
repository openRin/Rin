import { apiRequest } from "@openrin/admin-runtime";
import type { MediaAssetDTO } from "@openrin/contracts";
import {
  FRIEND_AVATAR_MAX_DIM,
  FRIEND_AVATAR_QUALITY,
  type RecompressFriendAvatarTarget,
} from "../lib/avatar-compress-contracts.ts";
import { friendsApi } from "./api.ts";

export interface BrowserRecompressResult {
  compressedCount: number;
  skippedCount: number;
  failedCount: number;
  savedBytes: number;
  updatedUrls: Map<number, string>;
}

const SKIP_BROWSER_MIMES = new Set([
  "image/svg+xml",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/gif",
]);

function loadImageElement(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Failed to decode avatar image"));
    };
    img.src = objectUrl;
  });
}

function canvasToWebpBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/webp", quality);
  });
}

async function compressSingleTargetInBrowser(
  target: RecompressFriendAvatarTarget,
): Promise<
  { status: "compressed"; avatarUrl: string; savedBytes: number } | { status: "skipped" }
> {
  const response = await fetch(target.avatarUrl, { credentials: "same-origin" });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const sourceBlob = await response.blob();
  const sourceMime = sourceBlob.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!sourceBlob.size || SKIP_BROWSER_MIMES.has(sourceMime)) {
    return { status: "skipped" };
  }

  const img = await loadImageElement(sourceBlob);
  const origW = img.naturalWidth || img.width;
  const origH = img.naturalHeight || img.height;
  if (!origW || !origH) return { status: "skipped" };

  const maxDim = Math.max(origW, origH);
  const scale = maxDim > FRIEND_AVATAR_MAX_DIM ? FRIEND_AVATAR_MAX_DIM / maxDim : 1;
  const outW = Math.max(1, Math.round(origW * scale));
  const outH = Math.max(1, Math.round(origH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return { status: "skipped" };
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, outW, outH);

  const webpBlob = await canvasToWebpBlob(canvas, FRIEND_AVATAR_QUALITY / 100);
  if (webpBlob?.type !== "image/webp" || webpBlob.size === 0) {
    return { status: "skipped" };
  }

  const origSize = Math.max(sourceBlob.size, target.sizeBytes || 0);
  if (maxDim <= FRIEND_AVATAR_MAX_DIM && webpBlob.size >= sourceBlob.size) {
    return { status: "skipped" };
  }

  const file = new File([webpBlob], `friend-${target.friendId}.webp`, { type: "image/webp" });
  const form = new FormData();
  form.append("file", file);
  form.append("width", String(outW));
  form.append("height", String(outH));
  form.append("skipAutoCompress", "1");

  const uploaded = await apiRequest<{ item: MediaAssetDTO }>("/api/v1/admin/media/upload", {
    method: "POST",
    body: form,
  });

  await friendsApi.updateFriend(target.friendId, { avatarUrl: uploaded.item.url });
  return {
    status: "compressed",
    avatarUrl: uploaded.item.url,
    savedBytes: Math.max(0, origSize - webpBlob.size),
  };
}

export async function recompressAvatarsInBrowser(
  targets: readonly RecompressFriendAvatarTarget[],
  onProgress?: (done: number, total: number) => void,
): Promise<BrowserRecompressResult> {
  let compressedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let savedBytes = 0;
  const updatedUrls = new Map<number, string>();

  const total = targets.length;
  onProgress?.(0, total);
  for (let i = 0; i < total; i++) {
    const target = targets[i]!;
    try {
      const outcome = await compressSingleTargetInBrowser(target);
      if (outcome.status === "compressed") {
        compressedCount += 1;
        savedBytes += outcome.savedBytes;
        updatedUrls.set(target.friendId, outcome.avatarUrl);
      } else {
        skippedCount += 1;
      }
    } catch {
      failedCount += 1;
    }
    onProgress?.(i + 1, total);
  }

  return { compressedCount, skippedCount, failedCount, savedBytes, updatedUrls };
}
