import { COMMUNITY_ISLANDS } from "../generated/islands.ts";
import type { IslandName } from "../ssr/island.tsx";

const islands: Record<IslandName, (el: HTMLElement, props: never) => Promise<void>> = {
  Comments: async (el, props) => {
    const { mountCommentsIsland } = await import("../islands/comments.ts");
    await mountCommentsIsland(el, props);
  },
  FriendApply: async (el, props) => {
    const { mountFriendApplyIsland } = await import("../islands/friend-apply.ts");
    await mountFriendApplyIsland(el, props);
  },
  Search: async (el, props) => {
    const { mountSearchIsland } = await import("../islands/search.ts");
    await mountSearchIsland(el, props);
  },
  ...COMMUNITY_ISLANDS,
};

async function mount(el: HTMLElement) {
  const name = el.dataset.rinIsland as IslandName;
  if (el.hasAttribute("data-rin-mounted") || !Object.hasOwn(islands, name)) return;

  const props = JSON.parse(el.dataset.props ?? "{}") as never;
  el.dataset.rinMounted = "1";
  await islands[name]!(el, props);
}

const observer =
  typeof IntersectionObserver === "undefined"
    ? null
    : new IntersectionObserver(
        (entries, obs) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            obs.unobserve(entry.target);
            void mount(entry.target as HTMLElement);
          }
        },
        { rootMargin: "200px" },
      );

for (const el of document.querySelectorAll<HTMLElement>(
  "[data-rin-island]:not([data-rin-mounted])",
)) {
  if (el.dataset.hydrate === "visible" && observer) {
    observer.observe(el);
  } else if (el.dataset.hydrate === "idle") {
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => mount(el));
    else setTimeout(() => mount(el), 1);
  } else {
    void mount(el);
  }
}

document.addEventListener("click", (event) => {
  const target = event.target as HTMLElement | null;
  const trigger = target?.closest<HTMLElement>(
    "[data-rin-island-trigger], [data-rin-new-comment], [data-rin-comment-reply-id]",
  );
  if (!trigger) return;
  const islandName = trigger.dataset.rinIslandTrigger || "Comments";
  const islandEl = document.querySelector<HTMLElement>(
    `[data-rin-island="${CSS.escape(islandName)}"]:not([data-rin-mounted])`,
  );
  if (!islandEl) return;
  observer?.unobserve(islandEl);
  void mount(islandEl).then(() => {
    trigger.click();
  });
});
