import type { MirrorMutationHint } from "../mirror/types.ts";
import type { MirrorSyncTaskData } from "./mirror-queue.ts";

type Intent = MirrorMutationHint & { d1Bookmark?: string };

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value
        .filter((v): v is string => typeof v === "string")
        .map((v) => v.trim())
        .filter(Boolean)
    : [];
}

// Keep the join independent of delivery order, duplicate messages and grouping.
export function mergeMirrorIntent(...inputs: Partial<MirrorSyncTaskData>[]): Intent {
  const union = (field: "paths" | "structuralTables" | "targets" | "d1Bookmark") =>
    [
      ...new Set(
        inputs.flatMap((input) => strings(field === "d1Bookmark" ? [input[field]] : input[field])),
      ),
    ].sort();
  const bookmarks = union("d1Bookmark");
  const d1Bookmark = bookmarks.length > 1 ? "first-primary" : bookmarks[0];
  const bookmark = d1Bookmark ? { d1Bookmark } : {};
  if (inputs.some((input) => input.scope === "full" || input.tier === "full")) {
    return { scope: "full", tier: "full", ...bookmark };
  }
  const structuralTables = union("structuralTables");
  const targets = union("targets");
  return {
    scope: "deps",
    paths: union("paths"),
    ...(structuralTables.length ? { structuralTables } : {}),
    ...(targets.length ? { targets } : {}),
    ...bookmark,
  };
}

export function boundedIntent(data: MirrorSyncTaskData) {
  if (new TextEncoder().encode(JSON.stringify(data)).byteLength <= 16_384) return { ...data };
  return {
    scope: "full" as const,
    tier: "full" as const,
    trackProgress: true,
    d1Bookmark: "first-primary",
    origin: data.origin?.slice(0, 2048),
  };
}
