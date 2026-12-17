import type {
  ResourceActionSpec,
  ResourceColumnSpec,
  ResourceFilterSpec,
  ResourceUiManifest,
} from "@openrin/edge-core/resources";
import type { PluginConfigField } from "@openrin/plugin-kernel/schema";

export type LocalizedStringMap = Readonly<Record<string, string>>;

export type ExtendedColumnSpec = ResourceColumnSpec & {
  readonly i18n?: LocalizedStringMap;
  readonly role?: "title" | "subtitle" | "badge" | "meta";
  readonly suffix?: string;
  readonly badgeLabels?: Readonly<Record<string, string | LocalizedStringMap>>;
};

export type ExtendedFilterSpec = Omit<ResourceFilterSpec, "options"> & {
  readonly i18n?: LocalizedStringMap;
  readonly options: ReadonlyArray<{
    readonly label: string;
    readonly value: string;
    readonly i18n?: LocalizedStringMap;
  }>;
};

export type ExtendedActionSpec = Omit<ResourceActionSpec, "handler"> & {
  readonly i18n?: LocalizedStringMap;
  readonly confirmI18n?: LocalizedStringMap;
};

export type ExtendedManifest = ResourceUiManifest & {
  readonly i18n?: LocalizedStringMap;
};

export type LeafField = Exclude<PluginConfigField, { type: "group" }>;

export function flattenLeafFields(
  fields: readonly PluginConfigField[],
  out: LeafField[] = [],
): LeafField[] {
  for (const f of fields) {
    if (f.type === "group") flattenLeafFields(f.fields, out);
    else out.push(f);
  }
  return out;
}

export function inferColumnRole(
  col: ExtendedColumnSpec,
  idx: number,
): "title" | "subtitle" | "badge" | "meta" {
  if (col.role) return col.role;
  if (col.type === "badge" || col.type === "boolean") return "badge";
  if (col.type === "url") return "subtitle";
  if (idx === 0) return "title";
  return "meta";
}

export function formatResourceBadgeValue(
  col: ExtendedColumnSpec,
  raw: unknown,
  locale: string,
  t: (key: string) => string,
): string {
  if (col.type === "boolean") {
    return raw ? t("adminResource.yes") : t("adminResource.no");
  }
  const key = String(raw ?? "");
  const entry = col.badgeLabels?.[key];
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object") {
    return entry[locale] ?? key;
  }
  return key;
}

export function formatResourceMetaValue(
  col: ExtendedColumnSpec,
  raw: unknown,
  locale: string,
): string {
  if (raw === null || raw === undefined || raw === "") return "—";
  if (col.type === "date") {
    const d = new Date(String(raw));
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleString(locale);
    }
  }
  const str = String(raw);
  return col.suffix ? `${str}${col.suffix}` : str;
}
