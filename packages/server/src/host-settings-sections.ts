import type { AdminSettingsSection, PreserveSecretEntry } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "./env.ts";
import { safeJsonParse } from "./utils.ts";

export interface JsonSectionSpec<T extends object> {
  id: string;
  key: string;
  defaults: T;
  isPublic?: boolean;
  secretField?: keyof T & string;
  toAdmin?: (stored: T, env: RinEnv) => Record<string, unknown>;
  fromInput?: (input: Record<string, unknown>, env: RinEnv, reqUrl: string) => T;
  afterWrite?: (ctx: { env: Record<string, unknown>; db: unknown }) => void;
}

export function createJsonSettingsSection<T extends object>(
  spec: JsonSectionSpec<T>,
): AdminSettingsSection {
  return {
    id: spec.id,
    read({ byKey, env }) {
      const stored = safeJsonParse<T>(byKey.get(spec.key), spec.defaults);
      if (spec.toAdmin) return spec.toAdmin(stored, env as unknown as RinEnv);
      return { ...stored } as Record<string, unknown>;
    },
    write({ input, env, reqUrl, updates, preserveSecrets }) {
      const next = spec.fromInput
        ? spec.fromInput(input, env as unknown as RinEnv, reqUrl)
        : ({ ...spec.defaults, ...input } as T);
      const secretField = spec.secretField;
      if (secretField) {
        const trimmed = String((next as Record<string, unknown>)[secretField] ?? "").trim();
        (next as Record<string, unknown>)[secretField] = trimmed;
        if (trimmed) {
          updates.push({ key: spec.key, value: next, isPublic: Boolean(spec.isPublic) });
        } else {
          preserveSecrets.push({
            key: spec.key,
            value: next,
            secretField,
          } satisfies PreserveSecretEntry);
        }
        return;
      }
      updates.push({ key: spec.key, value: next, isPublic: Boolean(spec.isPublic) });
    },
    ...(spec.afterWrite ? { afterWrite: spec.afterWrite } : {}),
  };
}

export const HOST_SETTINGS_SECTIONS: readonly AdminSettingsSection[] = [];
