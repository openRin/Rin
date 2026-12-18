import { Hono } from "hono";
import { adminOnly } from "../core/route-boundaries";
import type { AppContext, Variables } from "../core/hono-types";
import { comments, feeds, friends, moments, users } from "../db/schema";
import {
  deleteStorageObject,
  getStoragePublicUrl,
  listStorageObjects,
  type StorageObjectInfo,
} from "../utils/storage";

const RIN_UPLOAD_KEY_PATTERN = /^[0-9a-f]{40}\.[A-Za-z0-9]+$/;
const MAX_DELETE_KEYS = 500;
const MAX_STORAGE_PAGES = 1000;
const STORAGE_PAGE_LIMIT = 1000;

export type ImageReferenceType = "feed" | "moment" | "comment" | "user" | "friend" | "config";

export interface ImageReference {
  type: ImageReferenceType;
  id?: number | string;
  label?: string;
}

export interface ReferenceDocument {
  type: ImageReferenceType;
  id?: number | string;
  label?: string;
  texts: string[];
}

export interface ScannedImage {
  key: string;
  name: string;
  url: string;
  size: number;
  uploadedAt: string | null;
  references: ImageReference[];
}

export interface ImageScanResult {
  scannedAt: string;
  complete: boolean;
  warnings: string[];
  totalObjects: number;
  images: ScannedImage[];
}

export function getStorageBasename(storageKey: string): string {
  const segments = storageKey.split("/").filter((segment) => segment.length > 0);
  return segments.length > 0 ? segments[segments.length - 1] : "";
}

export function isRinUploadKey(storageKey: string): boolean {
  if (!storageKey) {
    return false;
  }

  return RIN_UPLOAD_KEY_PATTERN.test(getStorageBasename(storageKey));
}

const UPLOAD_NAME_PATTERN_SOURCE = "[0-9a-f]{40}\\.[A-Za-z0-9]+";

export function collectImageReferences(
  documents: ReferenceDocument[],
  names: string[],
): Map<string, ImageReference[]> {
  const result = new Map<string, ImageReference[]>();
  const wanted = new Set(names);
  for (const name of wanted) {
    result.set(name, []);
  }

  const matcher = new RegExp(UPLOAD_NAME_PATTERN_SOURCE, "g");

  for (const document of documents) {
    const texts = (document.texts ?? []).filter((text): text is string => typeof text === "string" && text.length > 0);
    const matched = new Set<string>();

    for (const text of texts) {
      for (const match of text.matchAll(matcher)) {
        if (wanted.has(match[0])) {
          matched.add(match[0]);
        }
      }
    }

    for (const name of matched) {
      result.get(name)!.push({
        type: document.type,
        id: document.id,
        label: document.label,
      });
    }
  }

  return result;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

async function scanImages(c: AppContext): Promise<ImageScanResult> {
  const warnings: string[] = [];
  let complete = true;
  const documents: ReferenceDocument[] = [];
  const db = c.get("db");

  try {
    const rows = await db.select().from(feeds);
    for (const row of rows) {
      documents.push({
        type: "feed",
        id: row.id,
        label: row.title || `#${row.id}`,
        texts: [row.content ?? "", row.title ?? "", row.summary ?? "", row.ai_summary ?? ""],
      });
    }
  } catch (error) {
    complete = false;
    warnings.push(`feeds: ${errorMessage(error)}`);
  }

  try {
    const rows = await db.select().from(moments);
    for (const row of rows) {
      documents.push({
        type: "moment",
        id: row.id,
        label: `moment #${row.id}`,
        texts: [row.content ?? ""],
      });
    }
  } catch (error) {
    complete = false;
    warnings.push(`moments: ${errorMessage(error)}`);
  }

  try {
    const rows = await db.select().from(comments);
    for (const row of rows) {
      documents.push({
        type: "comment",
        id: row.id,
        label: `comment #${row.id}`,
        texts: [row.content ?? ""],
      });
    }
  } catch (error) {
    complete = false;
    warnings.push(`comments: ${errorMessage(error)}`);
  }

  try {
    const rows = await db.select().from(users);
    for (const row of rows) {
      documents.push({
        type: "user",
        id: row.id,
        label: row.username,
        texts: [row.avatar ?? ""],
      });
    }
  } catch (error) {
    complete = false;
    warnings.push(`users: ${errorMessage(error)}`);
  }

  try {
    const rows = await db.select().from(friends);
    for (const row of rows) {
      documents.push({
        type: "friend",
        id: row.id,
        label: row.name,
        texts: [row.avatar ?? "", row.desc ?? ""],
      });
    }
  } catch (error) {
    complete = false;
    warnings.push(`friends: ${errorMessage(error)}`);
  }

  try {
    const serverConfig = await c.get("serverConfig").all();
    for (const [key, value] of serverConfig) {
      documents.push({
        type: "config",
        id: key,
        label: key,
        texts: [JSON.stringify(value)],
      });
    }
  } catch (error) {
    complete = false;
    warnings.push(`serverConfig: ${errorMessage(error)}`);
  }

  try {
    const clientConfig = await c.get("clientConfig").all();
    for (const [key, value] of clientConfig) {
      documents.push({
        type: "config",
        id: key,
        label: key,
        texts: [JSON.stringify(value)],
      });
    }
  } catch (error) {
    complete = false;
    warnings.push(`clientConfig: ${errorMessage(error)}`);
  }

  const env = c.get("env");
  const prefix = env.S3_FOLDER ?? "";
  const objects: StorageObjectInfo[] = [];

  try {
    let cursor: string | undefined;
    let truncated = false;
    let pages = 0;

    do {
      const result = await listStorageObjects(env, {
        prefix,
        cursor,
        limit: STORAGE_PAGE_LIMIT,
      });

      objects.push(...result.objects);
      truncated = result.truncated;
      cursor = result.cursor;
      pages += 1;

      if (truncated && pages >= MAX_STORAGE_PAGES) {
        complete = false;
        warnings.push(`storage: stopped after ${MAX_STORAGE_PAGES} pages, listing may be incomplete`);
        truncated = false;
      }
    } while (truncated);
  } catch (error) {
    complete = false;
    warnings.push(`storage: ${errorMessage(error)}`);
  }

  const rinObjects = objects.filter((object) => isRinUploadKey(object.key));
  const names = rinObjects.map((object) => getStorageBasename(object.key));
  const references = collectImageReferences(documents, names);

  const images: ScannedImage[] = rinObjects.map((object) => {
    const name = getStorageBasename(object.key);

    return {
      key: object.key,
      name,
      url: getStoragePublicUrl(env, object.key),
      size: object.size ?? 0,
      uploadedAt: object.uploadedAt ?? null,
      references: references.get(name) ?? [],
    };
  });

  return {
    scannedAt: new Date().toISOString(),
    complete,
    warnings,
    totalObjects: objects.length,
    images,
  };
}

function escapeCsvField(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }

  return value;
}

function formatReference(reference: ImageReference): string {
  return `${reference.type}:${reference.id ?? ""}:${reference.label ?? ""}`;
}

export function buildManifestCsv(result: ImageScanResult): string {
  const header = "key,name,url,size,uploadedAt,referenced,references";
  const lines: string[] = [header];

  for (const image of result.images) {
    const referenced = image.references.length > 0 ? "yes" : "no";
    const references = image.references.map(formatReference).join(" | ");

    lines.push(
      [
        image.key,
        image.name,
        image.url,
        String(image.size),
        image.uploadedAt ?? "",
        referenced,
        references,
      ]
        .map((field) => escapeCsvField(field))
        .join(","),
    );
  }

  return `${lines.join("\n")}\n`;
}

export function ImagesService(): Hono<{ Bindings: Env; Variables: Variables }> {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();

  app.get(
    "/scan",
    adminOnly(async (c) => {
      const result = await scanImages(c);
      return c.json(result);
    }),
  );

  app.get(
    "/manifest",
    adminOnly(async (c) => {
      const result = await scanImages(c);
      const csv = buildManifestCsv(result);

      return new Response(csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="rin-images-manifest.csv"',
        },
      });
    }),
  );

  app.post(
    "/delete",
    adminOnly(async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: "Invalid JSON body" }, 400);
      }

      const keys = (body as { keys?: unknown } | null)?.keys;
      if (
        !Array.isArray(keys) ||
        keys.length > MAX_DELETE_KEYS ||
        keys.some((key) => typeof key !== "string" || key.trim().length === 0)
      ) {
        return c.json(
          { error: `keys must be an array of at most ${MAX_DELETE_KEYS} non-empty strings` },
          400,
        );
      }

      const scan = await scanImages(c);
      if (!scan.complete) {
        return c.json(
          {
            error: `Scan is incomplete, nothing was deleted: ${scan.warnings.join("; ")}`,
          },
          409,
        );
      }

      const imagesByKey = new Map(scan.images.map((image) => [image.key, image]));
      const deleted: string[] = [];
      const skipped: Array<{ key: string; reason: string }> = [];
      const failed: Array<{ key: string; error: string }> = [];

      for (const key of keys as string[]) {
        const image = imagesByKey.get(key);
        if (!image) {
          skipped.push({ key, reason: "Not a confirmed Rin upload" });
          continue;
        }

        if (image.references.length > 0) {
          const labels = image.references
            .map((reference) => reference.label ?? reference.type)
            .join(", ");
          skipped.push({ key, reason: `Still referenced by ${labels}` });
          continue;
        }

        try {
          await deleteStorageObject(c.get("env"), key);
          deleted.push(key);
        } catch (error) {
          failed.push({ key, error: errorMessage(error) });
        }
      }

      return c.json({ deleted, skipped, failed });
    }),
  );

  return app;
}
