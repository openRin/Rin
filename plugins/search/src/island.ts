import type { SearchHitDTO, SearchResponseDTO } from "@openrin/blog-core/contracts";
import { loadBlogPublicTranslator } from "@openrin/blog-core/i18n/async";
import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts/lite";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { el, lucideSvg, showToast } from "@openrin/ui/dom";
import { Search } from "lucide";

export interface SearchIslandProps {
  locale: SupportedLocale;
  defaultLocale: SupportedLocale;
  initialQuery?: string;
}

export async function mountSearchIsland(
  root: HTMLElement,
  props: SearchIslandProps,
): Promise<void> {
  const t = await loadBlogPublicTranslator(props.locale);
  let query = props.initialQuery ?? "";
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let requestSeq = 0;

  const input = el("input", {
    type: "search",
    class: "rin-input",
    value: query,
    placeholder: t("search.placeholder"),
    onInput: () => {
      query = input.value;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void runSearch(query);
      }, 280);
    },
  });

  const submitBtn = el(
    "button",
    {
      type: "submit",
      class: "rin-button rin-search-submit",
      dataset: { variant: "primary", size: "md" },
    },
    lucideSvg(Search, 16),
    el("span", null, t("search.button")),
  );

  const form = el(
    "form",
    {
      class: "rin-search-form",
      onSubmit: (event: Event) => {
        event.preventDefault();
        void runSearch(input.value);
      },
    },
    el(
      "div",
      { class: "rin-row rin-search-row", dataset: { gap: "2", align: "center" } },
      el("div", { class: "rin-search-input-wrap rin-search-input" }, input),
      submitBtn,
    ),
  );

  const statusSlot = el("div");
  const resultsSlot = el("div");
  const container = el(
    "div",
    { class: "rin-column", dataset: { gap: "6" } },
    form,
    statusSlot,
    resultsSlot,
  );
  root.replaceChildren(container);

  function buildEntryHref(hit: SearchHitDTO): string {
    const basePath = hit.type === "page" ? `/${hit.slug}` : `/post/${hit.slug}`;
    return buildLocalizedPath(basePath, props.locale, props.defaultLocale);
  }

  function renderResults(items: SearchHitDTO[], trimmed: string) {
    statusSlot.replaceChildren(
      el(
        "span",
        { class: "rin-text", dataset: { size: "xs", tone: "muted" } },
        t("search.resultsCount", { count: items.length }),
      ),
    );

    if (items.length === 0) {
      resultsSlot.replaceChildren(
        el(
          "div",
          { class: "rin-empty-state" },
          el(
            "p",
            { class: "rin-text", dataset: { size: "sm", tone: "muted" } },
            t("search.noResults", { query: trimmed }),
          ),
        ),
      );
      return;
    }

    const list = el(
      "div",
      { class: "rin-column rin-search-results", dataset: { gap: "3" } },
      ...items.map((hit) =>
        el(
          "a",
          { href: buildEntryHref(hit), class: "rin-search-card" },
          el(
            "div",
            {
              class: "rin-card",
              dataset: { variant: "elevated", padding: "md", interactive: "true" },
            },
            el(
              "div",
              { class: "rin-column", dataset: { gap: "2" } },
              el(
                "div",
                { class: "rin-row", dataset: { gap: "2", align: "center", justify: "between" } },
                el(
                  "div",
                  { class: "rin-row", dataset: { gap: "2", align: "center" } },
                  el(
                    "span",
                    { class: "rin-badge", dataset: { tone: "muted" } },
                    hit.type === "page" ? t("search.typePage") : t("search.typePost"),
                  ),
                  el(
                    "span",
                    { class: "rin-badge", dataset: { tone: "muted" } },
                    LOCALE_LABELS[hit.locale],
                  ),
                ),
                hit.publishedAt
                  ? el(
                      "time",
                      { class: "rin-text", dataset: { size: "xs", tone: "muted" } },
                      hit.publishedAt.slice(0, 10),
                    )
                  : null,
              ),
              el(
                "h2",
                { class: "rin-text", dataset: { size: "md", weight: "semibold" } },
                hit.title,
              ),
              el(
                "p",
                { class: "rin-text", dataset: { size: "sm", tone: "muted", clamp: "2" } },
                hit.snippet || hit.summary,
              ),
            ),
          ),
        ),
      ),
    );
    resultsSlot.replaceChildren(list);
  }

  async function runSearch(rawQuery: string) {
    const trimmed = rawQuery.trim();
    if (!trimmed) {
      statusSlot.replaceChildren();
      resultsSlot.replaceChildren();
      submitBtn.disabled = false;
      return;
    }

    const seq = ++requestSeq;
    submitBtn.disabled = true;
    statusSlot.replaceChildren(
      el(
        "span",
        { class: "rin-text", dataset: { size: "sm", tone: "muted" } },
        t("common.loading"),
      ),
    );
    resultsSlot.replaceChildren();

    try {
      const params = new URLSearchParams({ q: trimmed, locale: props.locale });
      const res = await fetch(`/api/v1/search?${params.toString()}`);
      if (!res.ok) throw new Error(`Search failed (${res.status})`);
      const data = (await res.json()) as SearchResponseDTO;
      if (seq === requestSeq) {
        renderResults(data.items, trimmed);
      }
    } catch (err) {
      if (seq === requestSeq) {
        statusSlot.replaceChildren();
        showToast(err instanceof Error ? err.message : t("common.error"), "error");
      }
    } finally {
      if (seq === requestSeq) {
        submitBtn.disabled = false;
      }
    }
  }

  if (query.trim()) {
    void runSearch(query);
  }
}

export default mountSearchIsland;
