import type { TranslateApplyPayload } from "@openrin/blog-admin";
import type {
  EntryStatus,
  EntryType,
  UpsertEntryInput,
  UpsertTranslationInput,
} from "@openrin/blog-core/contracts";
import type { SupportedLocale } from "@openrin/contracts";
import type { EditableTranslation } from "../server/entry-meta.ts";

const DATETIME_LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function isoToDatetimeLocal(iso: string | null | undefined): string {
  const raw = iso?.trim();
  if (!raw) return "";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "";
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function datetimeLocalToIso(localValue: string): string | null {
  const raw = localValue.trim();
  if (!raw) return null;
  const match = raw.match(DATETIME_LOCAL_RE);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  const ms = match[7] ? Number(match[7].padEnd(3, "0")) : 0;
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(hour, minute, second, ms);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute ||
    date.getSeconds() !== second
  ) {
    return null;
  }
  return date.toISOString();
}

export function isFutureIsoTimestamp(iso: string | null | undefined, nowMs = Date.now()): boolean {
  const raw = iso?.trim();
  if (!raw) return false;
  const ts = Date.parse(raw);
  return Number.isFinite(ts) && ts > nowMs;
}

export function buildUpsertEntryPayload(params: {
  slug: string;
  type: EntryType;
  status: EntryStatus;
  pinned: boolean;
  listed: boolean;
  coverImage: string;
  publishedAt?: string | null;
  tagsText: string;
  categoryId?: number | null;
  hasPassword?: boolean;
  password?: string;
  clearPassword?: boolean;
  passwordHint?: string;
  allowRawHtml?: boolean;
  pluginMeta?: Record<string, unknown>;
  translations: readonly EditableTranslation[];
}): UpsertEntryInput {
  const compiledTranslations: UpsertTranslationInput[] = params.translations.map((tr) => ({
    locale: tr.locale,
    title: tr.title || params.slug,
    summary: tr.summary,
    aiSummary: tr.aiSummary.trim() || null,
    contentMd: tr.contentMd,
  }));

  const passwordFields: Pick<UpsertEntryInput, "password" | "passwordHint"> = {};
  if (params.clearPassword) {
    passwordFields.password = null;
    passwordFields.passwordHint = null;
  } else if (params.password && params.password.length > 0) {
    passwordFields.password = params.password;
    passwordFields.passwordHint = params.passwordHint?.trim() || null;
  } else if (params.hasPassword && params.passwordHint !== undefined) {
    passwordFields.passwordHint = params.passwordHint.trim() || null;
  }

  return {
    slug: params.slug.trim(),
    type: params.type,
    status: params.status,
    pinned: params.pinned,
    listed: params.listed,
    coverImage: params.coverImage.trim() || null,
    ...(params.publishedAt !== undefined ? { publishedAt: params.publishedAt } : {}),
    ...(params.allowRawHtml !== undefined ? { allowRawHtml: params.allowRawHtml } : {}),
    ...passwordFields,
    tagSlugs: params.tagsText
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean),
    ...(params.categoryId !== undefined ? { categoryId: params.categoryId } : {}),
    ...(params.pluginMeta && Object.keys(params.pluginMeta).length > 0
      ? { pluginMeta: params.pluginMeta }
      : {}),
    translations: compiledTranslations,
  };
}

export function applyTranslatedFields(
  translations: EditableTranslation[],
  payload: TranslateApplyPayload,
  ensureLocale: (loc: SupportedLocale, activate?: boolean) => void,
): void {
  ensureLocale(payload.locale, false);
  const dest = translations.find((tr) => tr.locale === payload.locale);
  if (!dest) return;
  if (payload.title !== undefined) dest.title = payload.title;
  if (payload.summary !== undefined) dest.summary = payload.summary;
  if (payload.aiSummary !== undefined) dest.aiSummary = payload.aiSummary;
  dest.contentMd = payload.contentMd;
}
