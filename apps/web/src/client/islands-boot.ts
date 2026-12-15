import type { IslandName } from "../ssr/island.tsx";

const islands = {
  Comments: () => import("../islands/CommentsIsland.vue"),
  FriendApply: () => import("../islands/FriendApplyIsland.vue"),
  Search: () => import("../islands/SearchIsland.vue"),
} satisfies Record<IslandName, () => Promise<unknown>>;

let toasterMounted = false;

async function ensureToaster(createApp: typeof import("vue")["createApp"]) {
  if (toasterMounted) return;
  toasterMounted = true;
  const { RinToaster } = await import("@rin/ui");
  const root = document.createElement("div");
  root.dataset.rinToasterRoot = "";
  document.body.appendChild(root);
  createApp(RinToaster).mount(root);
}

async function mount(el: HTMLElement) {
  const name = el.dataset.rinIsland as IslandName;
  if (el.hasAttribute("data-rin-mounted") || !Object.hasOwn(islands, name)) return;

  const props = JSON.parse(el.dataset.props ?? "{}");
  const [{ createApp }, mod] = await Promise.all([import("vue"), islands[name]()]);
  await ensureToaster(createApp);
  createApp(mod.default, props).mount(el);
  el.dataset.rinMounted = "1";
}

const observer =
  typeof IntersectionObserver === "undefined"
    ? null
    : new IntersectionObserver(
        (entries, observer) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            observer.unobserve(entry.target);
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
    "[data-rin-new-comment], [data-rin-comment-reply-id]",
  );
  if (!trigger) return;
  const commentsIsland = document.querySelector<HTMLElement>(
    '[data-rin-island="Comments"]:not([data-rin-mounted])',
  );
  if (!commentsIsland) return;
  observer?.unobserve(commentsIsland);
  void mount(commentsIsland).then(() => {
    trigger.click();
  });
});
