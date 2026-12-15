/** @jsxImportSource @openrin/theme-sdk */
import { escapeJsonForHtml, type SsrNode } from "@openrin/theme-sdk";

export type IslandName = "Comments" | "FriendApply" | "Search";
export type IslandHydrateMode = "load" | "idle" | "visible";

interface IslandOptions {
  name: IslandName;
  props: Record<string, unknown>;
  hydrate?: IslandHydrateMode;
  fallback?: SsrNode;
}

export function createIslandTracker() {
  const used = new Set<IslandName>();

  function renderIsland({ name, props, hydrate = "load", fallback }: IslandOptions): SsrNode {
    used.add(name);
    return (
      <div data-rin-island={name} data-hydrate={hydrate} data-props={escapeJsonForHtml(props)}>
        {fallback}
      </div>
    );
  }

  return { used, renderIsland };
}
