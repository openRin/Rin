import type { RinEnv } from "./env.ts";

export interface ResolvedBinding<T> {
  binding: T;
  bindingName: string;
}

export interface ResolvedD1Binding extends ResolvedBinding<D1Database> {
  isPrimary: boolean;
}

const PREFERRED_SECONDARY_D1_BINDINGS = [
  "DB_TARGET",
  "TARGET_DB",
  "MIGRATION_DB",
  "NEW_DB",
  "DB_NEW",
  "DB_SECONDARY",
] as const;
const FALLBACK_PRIMARY_D1_ALIAS = Symbol("rin.fallbackPrimaryD1Alias");

export function asObjectRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

export function hasFunctions(obj: Record<string, unknown>, names: readonly string[]): boolean {
  for (const name of names) {
    if (typeof obj[name] !== "function") return false;
  }
  return true;
}

export function hasNoneFunctions(obj: Record<string, unknown>, names: readonly string[]): boolean {
  for (const name of names) {
    if (typeof obj[name] === "function") return false;
  }
  return true;
}

export function isD1DatabaseBinding(value: unknown): value is D1Database {
  const obj = asObjectRecord(value);
  if (!obj) return false;
  return (
    hasFunctions(obj, ["prepare", "batch"]) &&
    hasNoneFunctions(obj, [
      "get",
      "put",
      "send",
      "limit",
      "run",
      "writeDataPoint",
      "input",
      "fetch",
    ])
  );
}

/**
 * Detect all D1 database bindings on `env`, placing primary `DB` first, then preferred
 * secondary names, then any remaining D1-compatible bindings sorted alphabetically.
 */
export function resolveAllD1Bindings(env: RinEnv): ResolvedD1Binding[] {
  if (!env || typeof env !== "object") {
    return [];
  }
  const record = env as unknown as Record<string, unknown>;
  const isFallbackAlias =
    (env as unknown as Record<symbol, unknown>)[FALLBACK_PRIMARY_D1_ALIAS] === true;
  const seen = new Set<string>();
  const results: ResolvedD1Binding[] = [];

  if (!isFallbackAlias && isD1DatabaseBinding(record.DB)) {
    seen.add("DB");
    results.push({ binding: record.DB, bindingName: "DB", isPrimary: true });
  }

  for (const name of PREFERRED_SECONDARY_D1_BINDINGS) {
    if (seen.has(name)) continue;
    const candidate = record[name];
    if (isD1DatabaseBinding(candidate)) {
      seen.add(name);
      results.push({ binding: candidate, bindingName: name, isPrimary: false });
    }
  }

  const extraNames: string[] = [];
  for (const name in record) {
    if (!Object.hasOwn(record, name) || seen.has(name)) continue;
    if (isD1DatabaseBinding(record[name])) {
      extraNames.push(name);
    }
  }
  extraNames.sort();
  for (const name of extraNames) {
    results.push({
      binding: record[name] as D1Database,
      bindingName: name,
      isPrimary: false,
    });
  }

  return results;
}

/**
 * Resolve the primary D1 binding (`DB` if bound, otherwise the first detected D1 binding).
 */
export function resolvePrimaryD1(env: RinEnv): ResolvedD1Binding | null {
  if (!env || typeof env !== "object") {
    return null;
  }
  const isFallbackAlias =
    (env as unknown as Record<symbol, unknown>)[FALLBACK_PRIMARY_D1_ALIAS] === true;
  const record = env as unknown as Record<string, unknown>;
  if (!isFallbackAlias && isD1DatabaseBinding(record.DB)) {
    return { binding: record.DB, bindingName: "DB", isPrimary: true };
  }
  return resolveAllD1Bindings(env)[0] ?? null;
}

/**
 * When `env.DB` is unbound (e.g. during post-migration cutover before renaming `DB_TARGET` to `DB`),
 * return a lightweight Proxy that aliases `env.DB` to the first detected D1 binding while preserving
 * `resolveAllD1Bindings` accuracy.
 */
export function normalizePrimaryD1Env(env: RinEnv): RinEnv {
  if (!env || typeof env !== "object") {
    return env;
  }
  const record = env as unknown as Record<string, unknown>;
  if (isD1DatabaseBinding(record.DB)) {
    return env;
  }
  const primary = resolveAllD1Bindings(env)[0];
  if (!primary) {
    return env;
  }
  return new Proxy(env, {
    get(target, prop) {
      if (prop === FALLBACK_PRIMARY_D1_ALIAS) return true;
      if (prop === "DB") return primary.binding;
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    has(target, prop) {
      return prop === "DB" || Reflect.has(target, prop);
    },
  });
}
