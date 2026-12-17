export interface PluginConfigCondition {
  readonly field: string;
  readonly equals: string | number | boolean;
}

export interface PluginConfigFieldBase<TType extends string, TValue> {
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  readonly type: TType;
  readonly defaultValue?: TValue;
  readonly required?: boolean;
  readonly placeholder?: string;
  readonly when?: PluginConfigCondition;
  readonly i18n?: Readonly<
    Record<
      string,
      {
        readonly label?: string;
        readonly description?: string;
        readonly placeholder?: string;
      }
    >
  >;
}

export type PluginConfigField =
  | (PluginConfigFieldBase<"string", string> & {
      readonly minLength?: number;
      readonly maxLength?: number;
    })
  | (PluginConfigFieldBase<"textarea", string> & {
      readonly minLength?: number;
      readonly maxLength?: number;
      readonly rows?: number;
    })
  | (PluginConfigFieldBase<"secret", string> & {
      readonly minLength?: number;
      readonly maxLength?: number;
    })
  | PluginConfigFieldBase<"url", string>
  | PluginConfigFieldBase<"color", string>
  | (PluginConfigFieldBase<"number", number> & {
      readonly min?: number;
      readonly max?: number;
      readonly step?: number;
    })
  | PluginConfigFieldBase<"boolean", boolean>
  | (PluginConfigFieldBase<"select", string> & {
      readonly options: ReadonlyArray<{ readonly label: string; readonly value: string }>;
    })
  | (PluginConfigFieldBase<"multiselect", readonly string[]> & {
      readonly options: ReadonlyArray<{ readonly label: string; readonly value: string }>;
    })
  | (PluginConfigFieldBase<"stringArray", readonly string[]> & {
      readonly maxItems?: number;
    })
  | {
      readonly key: string;
      readonly label: string;
      readonly description?: string;
      readonly type: "group";
      readonly when?: PluginConfigCondition;
      readonly fields: readonly PluginConfigField[];
    };

export type PluginConfigSchema = readonly PluginConfigField[];

export const SECRET_MASK_SENTINEL = "••••••••";

function flattenFields(
  fields: readonly PluginConfigField[],
  out: Exclude<PluginConfigField, { type: "group" }>[] = [],
): Exclude<PluginConfigField, { type: "group" }>[] {
  for (const field of fields) {
    if (field.type === "group") {
      flattenFields(field.fields, out);
    } else {
      out.push(field);
    }
  }
  return out;
}

function isConditionMet(
  when: PluginConfigCondition | undefined,
  values: Record<string, unknown>,
): boolean {
  if (!when) return true;
  return values[when.field] === when.equals;
}

export function resolvePluginConfig<T extends Record<string, unknown>>(
  schema: PluginConfigSchema | undefined,
  saved: Readonly<Record<string, unknown>> | undefined,
): T {
  const out: Record<string, unknown> = {};
  if (!schema || schema.length === 0) {
    return (saved ? { ...saved } : {}) as T;
  }
  for (const field of flattenFields(schema)) {
    const raw = saved?.[field.key];
    if (raw !== undefined) {
      out[field.key] = raw;
    } else if (field.defaultValue !== undefined) {
      out[field.key] = Array.isArray(field.defaultValue)
        ? [...field.defaultValue]
        : field.defaultValue;
    }
  }
  return out as T;
}

export function validatePluginConfig(
  schema: PluginConfigSchema,
  input: Readonly<Record<string, unknown>>,
): { ok: true; value: Record<string, unknown> } | { ok: false; issues: string[] } {
  const resolved = resolvePluginConfig<Record<string, unknown>>(schema, input);
  const issues: string[] = [];

  for (const field of flattenFields(schema)) {
    if (!isConditionMet(field.when, resolved)) continue;
    const val = resolved[field.key];

    if (field.required && (val === undefined || val === null || val === "")) {
      issues.push(`${field.key}: is required`);
      continue;
    }
    if (val === undefined || val === null) continue;

    switch (field.type) {
      case "string":
      case "textarea":
      case "secret":
      case "color": {
        if (typeof val !== "string") {
          issues.push(`${field.key}: must be a string`);
          break;
        }
        if ("minLength" in field && field.minLength !== undefined && val.length < field.minLength) {
          issues.push(`${field.key}: minimum length is ${field.minLength}`);
        }
        if ("maxLength" in field && field.maxLength !== undefined && val.length > field.maxLength) {
          issues.push(`${field.key}: maximum length is ${field.maxLength}`);
        }
        break;
      }
      case "url": {
        if (typeof val !== "string") {
          issues.push(`${field.key}: must be a URL string`);
          break;
        }
        if (val.length > 0) {
          try {
            new URL(val);
          } catch {
            issues.push(`${field.key}: must be a valid URL`);
          }
        }
        break;
      }
      case "number": {
        if (typeof val !== "number" || !Number.isFinite(val)) {
          issues.push(`${field.key}: must be a finite number`);
          break;
        }
        if (field.min !== undefined && val < field.min) {
          issues.push(`${field.key}: must be >= ${field.min}`);
        }
        if (field.max !== undefined && val > field.max) {
          issues.push(`${field.key}: must be <= ${field.max}`);
        }
        break;
      }
      case "boolean": {
        if (typeof val !== "boolean") {
          issues.push(`${field.key}: must be a boolean`);
        }
        break;
      }
      case "select": {
        if (typeof val !== "string" || !field.options.some((o) => o.value === val)) {
          issues.push(`${field.key}: invalid option`);
        }
        break;
      }
      case "multiselect": {
        if (!Array.isArray(val)) {
          issues.push(`${field.key}: must be an array`);
          break;
        }
        const allowed = new Set(field.options.map((o) => o.value));
        if (val.some((item) => typeof item !== "string" || !allowed.has(item))) {
          issues.push(`${field.key}: contains invalid option`);
        }
        break;
      }
      case "stringArray": {
        if (!Array.isArray(val) || val.some((item) => typeof item !== "string")) {
          issues.push(`${field.key}: must be an array of strings`);
          break;
        }
        if (field.maxItems !== undefined && val.length > field.maxItems) {
          issues.push(`${field.key}: maximum items is ${field.maxItems}`);
        }
        break;
      }
    }
  }

  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: resolved };
}

export function maskSecretFields(
  schema: PluginConfigSchema | undefined,
  values: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  if (!schema || schema.length === 0) return { ...values };
  const resolved = resolvePluginConfig<Record<string, unknown>>(schema, values);
  for (const field of flattenFields(schema)) {
    if (field.type === "secret") {
      const current = resolved[field.key];
      if (typeof current === "string" && current.length > 0) {
        resolved[field.key] = SECRET_MASK_SENTINEL;
      }
    }
  }
  return resolved;
}

export function mergeSecretConfigUpdate(
  schema: PluginConfigSchema | undefined,
  previous: Readonly<Record<string, unknown>>,
  incoming: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const next = { ...incoming };
  if (!schema || schema.length === 0) return next;
  for (const field of flattenFields(schema)) {
    if (field.type === "secret" && next[field.key] === SECRET_MASK_SENTINEL) {
      if (previous[field.key] !== undefined) {
        next[field.key] = previous[field.key];
      } else {
        delete next[field.key];
      }
    }
  }
  return next;
}

export function serializePluginConfigSchema(
  schema: PluginConfigSchema | undefined,
): PluginConfigSchema {
  return schema ? JSON.parse(JSON.stringify(schema)) : [];
}
