import type {
  AdminSettingsResponse,
  SupportedLocale,
  UpdateSiteSettingsInput,
} from "@openrin/contracts";

export interface SettingsFormState {
  siteName: string;
  siteDescription: string;
  siteAvatar: string;
  siteFavicon: string;
  siteFooter: string;
  pageSize: number;
  defaultLocale: SupportedLocale;
  enabledLocales: SupportedLocale[];
  showUntranslatedInList: boolean;
  corsOriginsText: string;
  sections: Record<string, Record<string, unknown>>;
}

function cloneRecord(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = cloneRecord(v as Record<string, unknown>);
    } else if (Array.isArray(v)) {
      out[k] = [...v];
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function ensureSettingsSection<T extends Record<string, unknown>>(
  form: SettingsFormState,
  id: string,
  defaults: T,
): T {
  const existing = form.sections[id];
  if (!existing) {
    const created = cloneRecord(defaults) as T;
    form.sections[id] = created;
    return created;
  }
  for (const [k, v] of Object.entries(defaults)) {
    if (existing[k] === undefined) {
      existing[k] =
        v && typeof v === "object" && !Array.isArray(v)
          ? cloneRecord(v as Record<string, unknown>)
          : v;
    } else if (
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      existing[k] &&
      typeof existing[k] === "object" &&
      !Array.isArray(existing[k])
    ) {
      const targetSub = existing[k] as Record<string, unknown>;
      for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
        if (targetSub[sk] === undefined) targetSub[sk] = sv;
      }
    }
  }
  return existing as T;
}

export function createDefaultSettingsForm(): SettingsFormState {
  return {
    siteName: "",
    siteDescription: "",
    siteAvatar: "",
    siteFavicon: "",
    siteFooter: "",
    pageSize: 10,
    defaultLocale: "zh-CN",
    enabledLocales: ["zh-CN", "en"],
    showUntranslatedInList: true,
    corsOriginsText: "",
    sections: {},
  };
}

export function snapshotSettingsForm(form: SettingsFormState): string {
  return JSON.stringify({
    siteName: form.siteName,
    siteDescription: form.siteDescription,
    siteAvatar: form.siteAvatar,
    siteFavicon: form.siteFavicon,
    siteFooter: form.siteFooter,
    pageSize: form.pageSize,
    defaultLocale: form.defaultLocale,
    enabledLocales: form.enabledLocales,
    showUntranslatedInList: form.showUntranslatedInList,
    corsOriginsText: form.corsOriginsText,
    sections: form.sections,
  });
}

export function applySettingsToForm(form: SettingsFormState, s: AdminSettingsResponse): void {
  form.siteName = s.siteName;
  form.siteDescription = s.siteDescription;
  form.siteAvatar = s.siteAvatar;
  form.siteFavicon = s.siteFavicon ?? "";
  form.siteFooter = s.siteFooter ?? "";
  form.pageSize = s.pageSize;
  form.defaultLocale = s.i18n.defaultLocale;
  form.enabledLocales = [...s.i18n.enabledLocales];
  form.showUntranslatedInList = s.i18n.showUntranslatedInList;
  form.corsOriginsText = s.corsOrigins.join("\n");
  form.sections = cloneRecord(s.sections ?? {}) as Record<string, Record<string, unknown>>;
}

export function buildSettingsUpdatePayload(form: SettingsFormState): UpdateSiteSettingsInput {
  const corsOrigins = form.corsOriginsText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  return {
    siteName: form.siteName,
    siteDescription: form.siteDescription,
    siteAvatar: form.siteAvatar,
    siteFavicon: form.siteFavicon,
    siteFooter: form.siteFooter,
    pageSize: form.pageSize,
    i18n: {
      defaultLocale: form.defaultLocale,
      enabledLocales: form.enabledLocales,
      showUntranslatedInList: form.showUntranslatedInList,
    },
    corsOrigins,
    sections: cloneRecord(form.sections) as Record<string, Record<string, unknown>>,
  };
}

const SECRET_FLAG_MAP: ReadonlyArray<[secretKey: string, flagKey: string]> = [
  ["clientSecret", "hasClientSecret"],
  ["s3SecretAccessKey", "hasSecretKey"],
  ["apiKey", "hasApiKey"],
  ["secret", "hasSecret"],
  ["secretKey", "hasSecretKey"],
];

export function clearSecretsInObject(obj: Record<string, unknown>): void {
  for (const [secretKey, flagKey] of SECRET_FLAG_MAP) {
    if (typeof obj[secretKey] === "string" && obj[secretKey]) {
      if (flagKey in obj) obj[flagKey] = true;
      obj[secretKey] = "";
    }
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === "object" && !Array.isArray(val)) {
      clearSecretsInObject(val as Record<string, unknown>);
    }
  }
}

export function mergeSectionRecords(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out = cloneRecord(base);
  for (const [k, v] of Object.entries(patch)) {
    if (
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      out[k] &&
      typeof out[k] === "object" &&
      !Array.isArray(out[k])
    ) {
      out[k] = mergeSectionRecords(out[k] as Record<string, unknown>, v as Record<string, unknown>);
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = cloneRecord(v as Record<string, unknown>);
    } else if (Array.isArray(v)) {
      out[k] = [...v];
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function commitSettingsSecrets(form: SettingsFormState): void {
  clearSecretsInObject(form.sections);
}
