import type { PluginCodegenEntry } from "./plugins-codegen.ts";

interface TrieNode {
  pluginIds: Set<string>;
  children: Map<string, TrieNode>;
}

function createNode(): TrieNode {
  return { pluginIds: new Set(), children: new Map() };
}

function splitRouteSegments(route: string): string[] {
  return route
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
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
  lines.push(`${indent}const [${segVar}, ${posVar}] = nextSeg(path, p${depth - 1});`);
  lines.push(`${indent}switch (${segVar}) {`);
  for (const [seg, child] of activeChildren.sort(([a], [b]) => a.localeCompare(b))) {
    const childLines = emitSwitchForNode(
      child,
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
  lines.push(`${indent}    return ${returnConst(current)};`);
  lines.push(`${indent}}`);
  return lines;
}

export function generateApiDispatchSource(pluginEntries: readonly PluginCodegenEntry[]): string {
  const root = createNode();
  const eventSubscribers: Record<string, string[]> = {};
  const cronPluginIds: string[] = [];
  const queuePluginIds: string[] = [];
  const publicExactRoutes = new Set<string>(["/v1/health", "/v1/site", "/v1/entries"]);
  const publicPrefixRoutes = new Set<string>(["/v1/entries"]);

  for (const entry of pluginEntries) {
    if (!entry.serverImport) continue;
    const id = entry.manifest.id;
    const caps = entry.manifest.serverCapabilities;
    if (!caps) continue;

    for (const route of caps.routes ?? []) {
      insertRoute(root, route, id);
    }
    for (const pub of caps.publicReadRoutes ?? []) {
      const norm = pub.startsWith("/") ? pub : `/${pub}`;
      publicExactRoutes.add(norm);
    }
    for (const ev of caps.events ?? []) {
      let list = eventSubscribers[ev];
      if (!list) {
        list = [];
        eventSubscribers[ev] = list;
      }
      if (!list.includes(id)) list.push(id);
    }
    for (const svc of caps.services ?? []) {
      if (svc === "mcp") {
        insertRoute(root, "/mcp", id);
      } else if (svc === "resources") {
        insertRoute(root, "/v1/admin/resources", id);
      } else if (svc === "cron" && !cronPluginIds.includes(id)) {
        cronPluginIds.push(id);
      } else if (svc === "queue" && !queuePluginIds.includes(id)) {
        queuePluginIds.push(id);
      }
    }
  }

  const constByKey = new Map<string, string>();
  const constDecls: string[] = [];
  const switchBody = emitSwitchForNode(root, new Set(), 1, "  ", constByKey, constDecls);

  // Build AOT switch for public read routes (strip optional /api prefix)
  const v1ExactCases = [...publicExactRoutes]
    .filter((r) => r.startsWith("/v1/"))
    .map((r) => r.slice(4))
    .sort();
  const v1PrefixCases = [...publicPrefixRoutes]
    .filter((r) => r.startsWith("/v1/"))
    .map((r) => r.slice(4))
    .sort();

  const pubCases: string[] = [];
  for (const seg of v1ExactCases) {
    if (v1PrefixCases.includes(seg)) {
      pubCases.push(`    case ${JSON.stringify(seg)}: return true;`);
    } else {
      pubCases.push(`    case ${JSON.stringify(seg)}: return nextSeg(path, p2)[0] === "";`);
    }
  }

  return `// Auto-generated by scripts/fetch-plugins.ts. Do not edit manually.
import type { AotPluginDispatch } from "@openrin/server";

const EMPTY_PLUGIN_IDS: readonly string[] = [];
${constDecls.join("\n")}

function nextSeg(path: string, from: number): [string, number] {
  const len = path.length;
  let i = from;
  while (i < len && path.charCodeAt(i) === 47) i++;
  if (i >= len) return ["", len];
  const slash = path.indexOf("/", i);
  if (slash === -1) return [path.slice(i), len];
  return [path.slice(i, slash), slash];
}

function skipApiPrefix(path: string): number {
  const [seg, pos] = nextSeg(path, 0);
  if (seg === "api") return pos;
  return 0;
}

export function resolveRoutePluginIds(path: string): readonly string[] {
  const p0 = skipApiPrefix(path);
${switchBody.join("\n")}
}

export function isPublicReadPath(path: string): boolean {
  const p0 = skipApiPrefix(path);
  const [s1, p1] = nextSeg(path, p0);
  if (s1 !== "v1") return false;
  const [s2, p2] = nextSeg(path, p1);
  switch (s2) {
${pubCases.join("\n")}
    default:
      return false;
  }
}

export const API_EVENT_SUBSCRIBERS: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(eventSubscribers)};
export const API_CRON_PLUGIN_IDS: readonly string[] = ${JSON.stringify(cronPluginIds)};
export const API_QUEUE_PLUGIN_IDS: readonly string[] = ${JSON.stringify(queuePluginIds)};

export const API_AOT_DISPATCH: AotPluginDispatch = {
  resolveRoutePluginIds,
  eventSubscribers: API_EVENT_SUBSCRIBERS,
  cronPluginIds: API_CRON_PLUGIN_IDS,
  queuePluginIds: API_QUEUE_PLUGIN_IDS,
  isPublicReadPath,
};
`;
}
