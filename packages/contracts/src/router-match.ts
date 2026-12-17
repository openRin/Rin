export const EMPTY_PARAMS: Record<string, string> = Object.freeze({});

export type PatternKind = "all" | "static" | "dynamic";

export function stripTrailingSlashes(p: string): string {
  if (p === "/") return "/";
  let end = p.length;
  while (end > 1 && p.charCodeAt(end - 1) === 47) end--;
  return end === p.length ? p : p.slice(0, end);
}

export function normalizePrefix(prefix: string): string {
  return prefix === "/" ? "" : stripTrailingSlashes(prefix);
}

export function classifyPattern(pattern: string): { norm: string; kind: PatternKind } {
  const norm = stripTrailingSlashes(pattern);
  if (norm === "*" || norm === "/*") {
    return { norm, kind: "all" };
  }
  if (!norm.includes(":") && !norm.includes("*")) {
    return { norm, kind: "static" };
  }
  return { norm, kind: "dynamic" };
}

export function matchStaticPattern(
  normPattern: string,
  path: string,
): Record<string, string> | null {
  if (path === normPattern) return EMPTY_PARAMS;
  const normLen = normPattern.length;
  if (normLen > 1 && path.length > normLen && path.charCodeAt(normLen) === 47) {
    return stripTrailingSlashes(path) === normPattern ? EMPTY_PARAMS : null;
  }
  if (normLen === 1 && path.length > 1 && stripTrailingSlashes(path) === "/") {
    return EMPTY_PARAMS;
  }
  return null;
}

export function matchDynamicPattern(
  normPattern: string,
  path: string,
): Record<string, string> | null {
  const pLen = normPattern.length;
  const uLen = path.length;
  let pi = 0;
  let ui = 0;
  let params: Record<string, string> | null = null;

  while (true) {
    while (pi < pLen && normPattern.charCodeAt(pi) === 47) pi++;
    while (ui < uLen && path.charCodeAt(ui) === 47) ui++;

    if (pi >= pLen) {
      return ui >= uLen ? (params ?? EMPTY_PARAMS) : null;
    }

    let pEnd = pi;
    while (pEnd < pLen && normPattern.charCodeAt(pEnd) !== 47) pEnd++;
    const segLen = pEnd - pi;

    if (segLen === 1 && normPattern.charCodeAt(pi) === 42) {
      return params ?? EMPTY_PARAMS;
    }

    if (ui >= uLen) {
      return null;
    }

    let uEnd = ui;
    while (uEnd < uLen && path.charCodeAt(uEnd) !== 47) uEnd++;

    if (normPattern.charCodeAt(pi) === 58) {
      const key = normPattern.slice(pi + 1, pEnd);
      const rawVal = path.slice(ui, uEnd);
      let val = rawVal;
      if (rawVal.indexOf("%") !== -1) {
        try {
          val = decodeURIComponent(rawVal);
        } catch {
          val = rawVal;
        }
      }
      params ??= {};
      params[key] = val;
    } else {
      if (uEnd - ui !== segLen) return null;
      for (let k = 0; k < segLen; k++) {
        if (normPattern.charCodeAt(pi + k) !== path.charCodeAt(ui + k)) {
          return null;
        }
      }
    }

    pi = pEnd;
    ui = uEnd;
  }
}

export function matchPattern(
  norm: string,
  kind: PatternKind,
  path: string,
): Record<string, string> | null {
  if (kind === "all") return EMPTY_PARAMS;
  if (kind === "static") return matchStaticPattern(norm, path);
  return matchDynamicPattern(norm, path);
}

export function matchPrefix(path: string, prefix: string): string | null {
  if (prefix === "" || prefix === "/") return path;
  const len = prefix.length;
  if (!path.startsWith(prefix)) return null;
  if (path.length === len) return "/";
  if (path.charCodeAt(len) === 47) return path.slice(len);
  return null;
}
