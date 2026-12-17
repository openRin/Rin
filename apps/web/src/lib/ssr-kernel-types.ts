import type { ReconcilePluginEntry } from "@openrin/plugin-kernel";
import type {
  SsrNavItemProvider,
  SsrPageDefinition,
  SsrPageLoadResult,
  SsrPluginDefinition,
  SsrSlotProvider,
} from "@openrin/plugin-kernel/ssr";
import type { SsrNode } from "@openrin/theme-sdk";

export interface RegisteredSsrPluginEntry extends ReconcilePluginEntry {
  readonly load: () => SsrPluginDefinition | Promise<SsrPluginDefinition>;
}

export interface OrderedSlotItem {
  id: number;
  order: number;
  provider: SsrSlotProvider;
}

export interface OrderedNavItem {
  id: number;
  order: number;
  provider: SsrNavItemProvider;
}

export interface MatchedSsrPage {
  readonly def: SsrPageDefinition<unknown>;
  readonly loaded: SsrPageLoadResult<unknown>;
}

export function pushSlotContribution(
  res: unknown,
  nodes: SsrNode[],
  onNeedsEnhancer: () => void,
): void {
  if (res === null || res === undefined) return;
  if (typeof res === "object" && "node" in res && !("type" in res)) {
    const contrib = res as { node?: unknown; needsEnhancer?: boolean };
    if (contrib.node !== null && contrib.node !== undefined) {
      nodes.push(contrib.node as SsrNode);
    }
    if (contrib.needsEnhancer) onNeedsEnhancer();
  } else {
    nodes.push(res as SsrNode);
  }
}
