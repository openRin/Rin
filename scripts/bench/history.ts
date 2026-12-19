import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { BenchHistory, BenchSnapshot } from "./types.ts";

export function loadHistory(filePath: string): BenchHistory | null {
  if (!existsSync(filePath)) return null;
  const raw = readFileSync(filePath, "utf8").trim();
  if (!raw) return null;
  const parsed = JSON.parse(raw) as Partial<BenchHistory>;
  if (!parsed || !Array.isArray(parsed.entries)) return null;
  return {
    schemaVersion: 1,
    repo: typeof parsed.repo === "string" ? parsed.repo : "openRin/Rin",
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    entries: parsed.entries,
  };
}

export function appendSnapshot(
  history: BenchHistory | null,
  snapshot: BenchSnapshot,
  repo = "openRin/Rin",
  maxEntries = 500,
): BenchHistory {
  const existing = history?.entries ? [...history.entries] : [];
  const idx = existing.findIndex((item) => item.sha === snapshot.sha);
  if (idx >= 0) {
    existing[idx] = snapshot;
  } else {
    existing.push(snapshot);
  }
  existing.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const trimmed =
    existing.length > maxEntries ? existing.slice(existing.length - maxEntries) : existing;
  return {
    schemaVersion: 1,
    repo: history?.repo || repo,
    updatedAt: snapshot.timestamp,
    entries: trimmed,
  };
}

export function saveHistory(filePath: string, history: BenchHistory): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(history, null, 2)}\n`, "utf8");
}

export function getLatestBaseline(history: BenchHistory | null): BenchSnapshot | null {
  if (!history || history.entries.length === 0) return null;
  return history.entries[history.entries.length - 1] ?? null;
}
