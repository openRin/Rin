import type { RinD1Database, RinD1Result } from "@openrin/contracts/lite";
import type { FastBatchContributor } from "@openrin/core/fast-reader";
import {
  createKernel,
  type Kernel,
  PluginReconciler,
  type ReconcilePluginEntry,
} from "@openrin/plugin-kernel";
import type {
  SsrEnhancerPredicateContext,
  SsrLiveFragmentDefinition,
  SsrNavItemInput,
  SsrNavItemProvider,
  SsrPageBatchContributor,
  SsrPageBatchKind,
  SsrPageDefinition,
  SsrPageLoadResult,
  SsrPluginDefinition,
  SsrRegistryService,
  SsrSlotContext,
  SsrSlotName,
  SsrSlotProvider,
} from "@openrin/plugin-kernel/ssr";
import type { SsrNode, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { BUNDLED_SSR_PLUGINS } from "../generated/ssr-plugins.ts";

export interface RegisteredSsrPluginEntry extends ReconcilePluginEntry {
  readonly load: () => SsrPluginDefinition | Promise<SsrPluginDefinition>;
}

interface OrderedSlotItem {
  id: number;
  order: number;
  provider: SsrSlotProvider;
}

interface OrderedNavItem {
  id: number;
  order: number;
  provider: SsrNavItemProvider;
}

export interface MatchedSsrPage {
  readonly def: SsrPageDefinition<unknown>;
  readonly loaded: SsrPageLoadResult<unknown>;
}

export class SsrPluginHost {
  readonly kernel: Kernel;
  readonly reconciler: PluginReconciler;
  private nextId = 1;

  private readonly pages = new Map<string, SsrPageDefinition<unknown>>();
  private readonly liveFragments = new Map<string, SsrLiveFragmentDefinition>();
  private readonly slots = new Map<string, OrderedSlotItem[]>();
  private readonly dirtySlots = new Set<string>();
  private readonly navItems: OrderedNavItem[] = [];
  private navDirty = false;
  private readonly enhancerTriggers = new Set<(ctx: SsrEnhancerPredicateContext) => boolean>();
  private readonly batchContributors: Record<SsrPageBatchKind, SsrPageBatchContributor[]> = {
    entry: [],
    entries: [],
  };

  constructor(entries: readonly RegisteredSsrPluginEntry[]) {
    this.kernel = createKernel();
    this.reconciler = new PluginReconciler(this.kernel);
    this.reconciler.registerAll(entries);

    const registry: SsrRegistryService = {
      addPage: (def) => {
        this.pages.set(def.id, def as SsrPageDefinition<unknown>);
        return () => {
          if (this.pages.get(def.id) === def) {
            this.pages.delete(def.id);
          }
        };
      },
      addSlot: (slot, provider, options) => {
        const list = this.slots.get(slot) ?? [];
        const entry: OrderedSlotItem = {
          id: this.nextId++,
          order: options?.order ?? 0,
          provider,
        };
        list.push(entry);
        this.slots.set(slot, list);
        this.dirtySlots.add(slot);
        return () => {
          const cur = this.slots.get(slot);
          if (!cur) return;
          const idx = cur.indexOf(entry);
          if (idx !== -1) cur.splice(idx, 1);
        };
      },
      addNavItem: (provider, options) => {
        const entry: OrderedNavItem = {
          id: this.nextId++,
          order: options?.order ?? 50,
          provider,
        };
        this.navItems.push(entry);
        this.navDirty = true;
        return () => {
          const idx = this.navItems.indexOf(entry);
          if (idx !== -1) this.navItems.splice(idx, 1);
        };
      },
      addLiveFragment: (name, def) => {
        this.liveFragments.set(name, def);
        return () => {
          if (this.liveFragments.get(name) === def) {
            this.liveFragments.delete(name);
          }
        };
      },
      registerEnhancerTrigger: (predicate) => {
        this.enhancerTriggers.add(predicate);
        return () => {
          this.enhancerTriggers.delete(predicate);
        };
      },
      extendPageBatch: (kind, contributor) => {
        this.batchContributors[kind].push(contributor);
        return () => {
          const idx = this.batchContributors[kind].indexOf(contributor);
          if (idx !== -1) this.batchContributors[kind].splice(idx, 1);
        };
      },
    };

    this.kernel.provide("ssr", registry);
  }

  reconcile(
    modules: Readonly<Record<string, boolean>>,
    epoch?: number,
  ): Promise<boolean> | boolean {
    if (epoch !== undefined && this.reconciler.isUpToDate(epoch)) {
      return false;
    }
    return this.reconciler.reconcile(modules, undefined, epoch);
  }

  getBatchContributors(kind: SsrPageBatchKind): FastBatchContributor[] {
    const list = this.batchContributors[kind];
    if (list.length === 0) return [];
    return list.map((contributor) => {
      let activeContrib: ReturnType<SsrPageBatchContributor> = null;
      return {
        buildFilter(session, ctx) {
          const plan = contributor({
            db: session as unknown as RinD1Database,
            params: ctx as Record<string, unknown>,
          })?.filter;
          if (!plan) return null;
          return {
            whereSql: plan.whereSql,
            whereArgs: plan.whereArgs,
            rtt1Statements: plan.rtt1Statements as unknown as D1PreparedStatement[],
            parseRtt1: plan.parseRtt1
              ? (results, offset, state) => {
                  const len = plan.rtt1Statements?.length ?? 0;
                  plan.parseRtt1!(
                    results.slice(offset, offset + len) as unknown as RinD1Result[],
                    state as Record<string, unknown>,
                  );
                  return len;
                }
              : undefined,
          };
        },
        buildStatements(session, ctx) {
          activeContrib = contributor({
            db: session as unknown as RinD1Database,
            params: ctx as Record<string, unknown>,
          });
          return (activeContrib?.statements ?? []) as unknown as D1PreparedStatement[];
        },
        parseResults(results, offset, state) {
          if (!activeContrib?.parse) return activeContrib?.statements?.length ?? 0;
          const len = activeContrib.statements?.length ?? 0;
          activeContrib.parse(
            results.slice(offset, offset + len) as unknown as RinD1Result[],
            state as Record<string, unknown>,
          );
          return len;
        },
        async afterBatch(session, ctx, state) {
          if (activeContrib?.afterBatch) {
            await activeContrib.afterBatch(
              session as unknown as RinD1Database,
              ctx,
              state as Record<string, unknown>,
            );
          }
        },
      };
    });
  }

  getLiveFragments(): ReadonlyMap<string, SsrLiveFragmentDefinition> {
    return this.liveFragments;
  }

  getPage(id: string): SsrPageDefinition<unknown> | undefined {
    return this.pages.get(id);
  }

  async matchAndLoadPage(
    path: string,
    url: URL,
    db: D1Database,
    site: Record<string, unknown>,
    locale?: string,
  ): Promise<MatchedSsrPage | null> {
    const orderedPages = [...this.pages.values()].sort(
      (a, b) => (b.priority ?? 0) - (a.priority ?? 0),
    );
    for (const def of orderedPages) {
      const params = def.match(path);
      if (!params) continue;
      const loaded = await def.load(
        {
          path,
          url,
          db: db as unknown as RinD1Database,
          site,
          preloadedSite: site,
          locale,
          getBatchContributors: (kind) => this.getBatchContributors(kind),
        },
        params,
      );
      if (loaded) {
        return { def, loaded };
      }
    }
    return null;
  }

  getNavItems(site: ThemeSiteViewModel | Record<string, unknown>): SsrNavItemInput[] {
    if (this.navDirty) {
      this.navItems.sort((a, b) => (a.order !== b.order ? a.order - b.order : a.id - b.id));
      this.navDirty = false;
    }
    const out: SsrNavItemInput[] = [];
    for (let i = 0; i < this.navItems.length; i++) {
      const item = this.navItems[i]!.provider(site as Record<string, unknown>);
      if (item) out.push(item);
    }
    return out;
  }

  renderSlot(slot: SsrSlotName, ctx: SsrSlotContext): { nodes: SsrNode[]; needsEnhancer: boolean } {
    const list = this.slots.get(slot);
    if (!list || list.length === 0) {
      return { nodes: [], needsEnhancer: false };
    }
    if (this.dirtySlots.has(slot)) {
      list.sort((a, b) => (a.order !== b.order ? a.order - b.order : a.id - b.id));
      this.dirtySlots.delete(slot);
    }
    const nodes: SsrNode[] = [];
    let needsEnhancer = false;
    for (let i = 0; i < list.length; i++) {
      const res = list[i]!.provider(ctx);
      if (res === null || res === undefined) continue;
      if (typeof res === "object" && "node" in res && !("type" in res)) {
        const contrib = res as { node?: unknown; needsEnhancer?: boolean };
        if (contrib.node !== null && contrib.node !== undefined) {
          nodes.push(contrib.node as SsrNode);
        }
        if (contrib.needsEnhancer) needsEnhancer = true;
      } else {
        nodes.push(res as SsrNode);
      }
    }
    return { nodes, needsEnhancer };
  }

  checkEnhancerTriggers(ctx: SsrEnhancerPredicateContext): boolean {
    for (const fn of this.enhancerTriggers) {
      if (fn(ctx)) return true;
    }
    return false;
  }
}

let defaultSsrHost: SsrPluginHost | null = null;

export function getSsrPluginHost(): SsrPluginHost {
  if (!defaultSsrHost) {
    defaultSsrHost = new SsrPluginHost(BUNDLED_SSR_PLUGINS);
  }
  return defaultSsrHost;
}

export function createTestSsrHost(extra: readonly RegisteredSsrPluginEntry[] = []): SsrPluginHost {
  return new SsrPluginHost([...BUNDLED_SSR_PLUGINS, ...extra]);
}
