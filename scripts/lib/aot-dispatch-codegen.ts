import type { PluginCodegenEntry } from "./plugins-codegen.ts";

interface TrieNode {
  pluginIds: Set<string>;
  children: Map<string, TrieNode>;
}

function createNode(): TrieNode {
  return { pluginIds: new Set(), children: new Map() };
}

function cloneTrieNode(node: TrieNode): TrieNode {
  const copy = createNode();
  for (const id of node.pluginIds) copy.pluginIds.add(id);
  for (const [k, child] of node.children) copy.children.set(k, cloneTrieNode(child));
  return copy;
}

function mergeTrieNode(target: TrieNode, source: TrieNode): void {
  for (const id of source.pluginIds) target.pluginIds.add(id);
  for (const [k, srcChild] of source.children) {
    const existing = target.children.get(k);
    if (existing) {
      mergeTrieNode(existing, srcChild);
    } else {
      target.children.set(k, cloneTrieNode(srcChild));
    }
  }
}

function splitRouteSegments(route: string): string[] {
  const segs = route
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
  if (segs[0] === "api") {
    segs.shift();
  }
  while (segs.length > 0 && segs[segs.length - 1] === "*") {
    segs.pop();
  }
  return segs;
}

function pushUnique(list: string[], id: string): void {
  if (!list.includes(id)) {
    list.push(id);
  }
}

function normalizePublicRoute(route: string): string {
  let norm = route.trim();
  if (!norm.startsWith("/")) {
    norm = `/${norm}`;
  }
  if (norm === "/api" || norm === "/api/") {
    return "/";
  }
  if (norm.startsWith("/api/")) {
    norm = norm.slice(4);
  }
  while (norm.length > 1 && norm.endsWith("/")) {
    norm = norm.slice(0, -1);
  }
  return norm;
}

function insertRoute(root: TrieNode, route: string, pluginId: string): void {
  const segs = splitRouteSegments(route);
  let node = root;
  for (const seg of segs) {
    let child = node.children.get(seg);
    if (!child) {
      child = createNode();
      node.children.set(seg, child);
    }
    node = child;
  }
  node.pluginIds.add(pluginId);
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function emitSwitchForNode(
  node: TrieNode,
  inherited: ReadonlySet<string>,
  depth: number,
  indent: string,
  constByKey: Map<string, string>,
  constDecls: string[],
): string[] {
  const current = new Set<string>(inherited);
  for (const id of node.pluginIds) current.add(id);

  const returnConst = (ids: ReadonlySet<string>): string => {
    if (ids.size === 0) return "EMPTY_PLUGIN_IDS";
    const sorted = [...ids].sort();
    const key = sorted.join(",");
    let name = constByKey.get(key);
    if (!name) {
      name = `ROUTE_IDS_${constByKey.size}`;
      constByKey.set(key, name);
      constDecls.push(`const ${name}: readonly string[] = ${JSON.stringify(sorted)};`);
    }
    return name;
  };

  // Prune children that have no sub-children and identical pluginIds to current
  const activeChildren = [...node.children.entries()].filter(([, child]) => {
    if (child.children.size > 0) return true;
    return !setsEqual(current, new Set([...current, ...child.pluginIds]));
  });

  if (activeChildren.length === 0) {
    return [`${indent}return ${returnConst(current)};`];
  }

  const segVar = `s${depth}`;
  const posVar = `p${depth}`;
  const lines: string[] = [];
  lines.push(`${indent}const ${segVar} = nextSeg(path, p${depth - 1});`);
  lines.push(`${indent}const ${posVar} = _nextPos;`);
  const paramChildren = activeChildren.filter(([seg]) => seg.startsWith(":"));
  const staticChildren = activeChildren.filter(([seg]) => !seg.startsWith(":"));
  let mergedParam: TrieNode | null = null;
  if (paramChildren.length > 0) {
    mergedParam = createNode();
    for (const [, child] of paramChildren) {
      mergeTrieNode(mergedParam, child);
    }
  }
  lines.push(`${indent}switch (${segVar}) {`);
  for (const [seg, child] of staticChildren.sort(([a], [b]) => a.localeCompare(b))) {
    const effectiveChild = mergedParam ? cloneTrieNode(child) : child;
    if (mergedParam) {
      mergeTrieNode(effectiveChild, mergedParam);
    }
    const childLines = emitSwitchForNode(
      effectiveChild,
      current,
      depth + 1,
      `${indent}      `,
      constByKey,
      constDecls,
    );
    if (childLines.length > 1) {
      lines.push(`${indent}  case ${JSON.stringify(seg)}: {`);
      lines.push(...childLines);
      lines.push(`${indent}  }`);
    } else {
      lines.push(`${indent}  case ${JSON.stringify(seg)}:`);
      lines.push(childLines[0]!.replace(`${indent}      `, `${indent}    `));
    }
  }
  lines.push(`${indent}  default:`);
  if (mergedParam) {
    lines.push(`${indent}    if (${segVar} === "") return ${returnConst(current)};`);
    lines.push(
      ...emitSwitchForNode(
        mergedParam,
        current,
        depth + 1,
        `${indent}    `,
        constByKey,
        constDecls,
      ),
    );
  } else {
    lines.push(`${indent}    return ${returnConst(current)};`);
  }
  lines.push(`${indent}}`);
  return lines;
}

export function generateApiDispatchSource(pluginEntries: readonly PluginCodegenEntry[]): string {
  const root = createNode();
  const eventSubscribers: Record<string, string[]> = {};
  const cronPluginIds: string[] = [];
  const queuePluginIds: string[] = [];
  const alwaysActivePluginIds: string[] = [];
  const publicExactRoutes = new Set<string>(["/v1/health", "/v1/site", "/v1/entries"]);
  const publicPrefixRoutes = new Set<string>(["/v1/entries"]);

  for (const entry of pluginEntries) {
    if (!entry.serverImport) continue;
    const id = entry.manifest.id;
    const caps = entry.manifest.serverCapabilities;
    if (!caps) {
      root.pluginIds.add(id);
      pushUnique(alwaysActivePluginIds, id);
      pushUnique(cronPluginIds, id);
      pushUnique(queuePluginIds, id);
      continue;
    }

    for (const route of caps.routes ?? []) {
      insertRoute(root, route, id);
    }
    for (const pub of caps.publicReadRoutes ?? []) {
      publicExactRoutes.add(normalizePublicRoute(pub));
    }
    for (const ev of caps.events ?? []) {
      if (ev === "*") {
        pushUnique(alwaysActivePluginIds, id);
        continue;
      }
      let list = eventSubscribers[ev];
      if (!list) {
        list = [];
        eventSubscribers[ev] = list;
      }
      pushUnique(list, id);
    }
    for (const svc of caps.services ?? []) {
      if (svc === "mcp") {
        insertRoute(root, "/mcp", id);
      } else if (svc === "resources") {
        insertRoute(root, "/v1/admin/resources", id);
      } else if (svc === "cron") {
        pushUnique(cronPluginIds, id);
      } else if (svc === "queue") {
        pushUnique(queuePluginIds, id);
      } else if (svc === "middleware" || svc === "markdown") {
        root.pluginIds.add(id);
      }
    }
  }

  const constByKey = new Map<string, string>();
  const constDecls: string[] = [];
  const switchBody = emitSwitchForNode(root, new Set(), 1, "  ", constByKey, constDecls);

  // Build AOT switch for public read routes (strip optional /api prefix)
  const v1SingleExactCases: string[] = [];
  const extraPublicPaths: string[] = [];
  for (const route of [...publicExactRoutes].sort()) {
    if (route.startsWith("/v1/")) {
      const rest = route.slice(4);
      if (rest.length > 0 && !rest.includes("/")) {
        v1SingleExactCases.push(rest);
        continue;
      }
    }
    extraPublicPaths.push(route);
  }
  const v1PrefixCases = [...publicPrefixRoutes]
    .filter((r) => r.startsWith("/v1/") && !r.slice(4).includes("/"))
    .map((r) => r.slice(4))
    .sort();

  const pubCases: string[] = [];
  for (const seg of v1SingleExactCases) {
    if (v1PrefixCases.includes(seg)) {
      pubCases.push(`    case ${JSON.stringify(seg)}: return true;`);
    } else {
      pubCases.push(`    case ${JSON.stringify(seg)}: return nextSeg(path, p2) === "";`);
    }
  }

  const extraPublicCheck =
    extraPublicPaths.length === 0
      ? ""
      : `
  let normEnd = path.length;
  while (normEnd > p0 + 1 && path.charCodeAt(normEnd - 1) === 47) normEnd--;
  const norm = p0 === 0 && normEnd === path.length ? path : path.slice(p0, normEnd) || "/";
  switch (norm) {
${extraPublicPaths.map((p) => `    case ${JSON.stringify(p)}: return true;`).join("\n")}
    default:
      break;
  }`;

  return `// Auto-generated by scripts/fetch-plugins.ts. Do not edit manually.
import type { AotPluginDispatch } from "@openrin/server";

const EMPTY_PLUGIN_IDS: readonly string[] = [];
${constDecls.join("\n")}

let _nextPos = 0;

function nextSeg(path: string, from: number): string {
  const len = path.length;
  let i = from;
  while (i < len && path.charCodeAt(i) === 47) i++;
  if (i >= len) {
    _nextPos = len;
    return "";
  }
  const slash = path.indexOf("/", i);
  if (slash === -1) {
    _nextPos = len;
    return path.slice(i);
  }
  _nextPos = slash;
  return path.slice(i, slash);
}

function skipApiPrefix(path: string): number {
  if (nextSeg(path, 0) === "api") return _nextPos;
  return 0;
}

export function resolveRoutePluginIds(path: string): readonly string[] {
  const p0 = skipApiPrefix(path);
${switchBody.join("\n")}
}

export function isPublicReadPath(path: string): boolean {
  const p0 = skipApiPrefix(path);
  const s1 = nextSeg(path, p0);
  const p1 = _nextPos;
  if (s1 === "v1") {
    const s2 = nextSeg(path, p1);
    const p2 = _nextPos;
    switch (s2) {
${pubCases.join("\n")}
      default:
        break;
    }
  }${extraPublicCheck}
  return false;
}

export const API_EVENT_SUBSCRIBERS: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(eventSubscribers)};
export const API_CRON_PLUGIN_IDS: readonly string[] = ${JSON.stringify(cronPluginIds)};
export const API_QUEUE_PLUGIN_IDS: readonly string[] = ${JSON.stringify(queuePluginIds)};
export const API_ALWAYS_ACTIVE_PLUGIN_IDS: readonly string[] = ${JSON.stringify(alwaysActivePluginIds)};

export const API_AOT_DISPATCH: AotPluginDispatch = {
  resolveRoutePluginIds,
  eventSubscribers: API_EVENT_SUBSCRIBERS,
  cronPluginIds: API_CRON_PLUGIN_IDS,
  queuePluginIds: API_QUEUE_PLUGIN_IDS,
  alwaysActivePluginIds: API_ALWAYS_ACTIVE_PLUGIN_IDS,
  isPublicReadPath,
};
`;
}
