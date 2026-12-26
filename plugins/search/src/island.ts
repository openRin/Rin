import type { SearchHitDTO, SearchResponseDTO } from "@openrin/blog-core/contracts";
import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts/lite";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { el, lucideSvg, showToast } from "@openrin/ui/dom";
import { Search } from "lucide";
import { loadSearchPublicTranslator } from "./i18n/island-async.ts";

export interface SearchIslandProps {
  locale: SupportedLocale;
  defaultLocale: SupportedLocale;
  initialQuery?: string;
}

const SEARCH_PAGE_SIZE = 20;

export async function mountSearchIsland(
  root: HTMLElement,
  props: SearchIslandProps,
): Promise<void> {
  const t = await loadSearchPublicTranslator(props.locale);
  let query = props.initialQuery ?? "";
  let currentPage = 1;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let requestSeq = 0;

  const input = el("input", {
    type: "search",
    class: "rin-input",
    value: query,
    placeholder: t("search.placeholder"),
    "aria-label": t("search.placeholder"),
    onInput: () => {
      query = input.value;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        currentPage = 1;
        void runSearch(query, 1);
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
        currentPage = 1;
        void runSearch(input.value, 1);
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
  const paginationSlot = el("div");
  const container = el(
    "div",
    { class: "rin-column", dataset: { gap: "6" } },
    form,
    statusSlot,
    resultsSlot,
    paginationSlot,
  );
  root.replaceChildren(container);

  function buildEntryHref(hit: SearchHitDTO): string {
    const basePath = hit.path ?? (hit.type === "page" ? `/${hit.slug}` : `/post/${hit.slug}`);
    return buildLocalizedPath(basePath, props.locale, props.defaultLocale);
  }

  function renderPagination(trimmed: string, page: number, total: number) {
    const totalPages = Math.max(1, Math.ceil(total / SEARCH_PAGE_SIZE));
    if (totalPages <= 1) {
      paginationSlot.replaceChildren();
      return;
    }
    const getScrollBehavior = (): ScrollBehavior =>
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? "auto" : "smooth";
    const prevBtn = el(
      "button",
      {
        type: "button",
        class: "rin-button",
        dataset: { variant: "secondary", size: "sm" },
        disabled: page <= 1,
        onClick: () => {
          if (page > 1) {
            void runSearch(trimmed, page - 1);
            root.scrollIntoView({ behavior: getScrollBehavior(), block: "start" });
          }
        },
      },
      t("entry.prevPage"),
    );
    const nextBtn = el(
      "button",
      {
        type: "button",
        class: "rin-button",
        dataset: { variant: "secondary", size: "sm" },
        disabled: page >= totalPages,
        onClick: () => {
          if (page < totalPages) {
            void runSearch(trimmed, page + 1);
            root.scrollIntoView({ behavior: getScrollBehavior(), block: "start" });
          }
        },
      },
      t("entry.nextPage"),
    );
    paginationSlot.replaceChildren(
      el(
        "nav",
        {
          class: "rin-row",
          dataset: { gap: "3", align: "center", justify: "center" },
          "aria-label": "Pagination",
        },
        prevBtn,
        el(
          "span",
          { class: "rin-text", dataset: { size: "xs", tone: "muted" } },
          t("entry.pageInfo", { page, totalPages }),
        ),
        nextBtn,
      ),
    );
  }

  function renderResults(items: SearchHitDTO[], total: number, page: number, trimmed: string) {
    statusSlot.replaceChildren(
      el(
        "span",
        { class: "rin-text", dataset: { size: "xs", tone: "muted" } },
        t("search.resultsCount", { count: total }),
      ),
    );

    if (items.length === 0) {
      paginationSlot.replaceChildren();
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
    renderPagination(trimmed, page, total);
  }

  async function runSearch(rawQuery: string, page = currentPage) {
    const trimmed = rawQuery.trim();
    if (!trimmed) {
      statusSlot.replaceChildren();
      resultsSlot.replaceChildren();
      paginationSlot.replaceChildren();
      submitBtn.disabled = false;
      return;
    }

    currentPage = Math.max(1, page);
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
    paginationSlot.replaceChildren();

    try {
      const offset = (currentPage - 1) * SEARCH_PAGE_SIZE;
      const params = new URLSearchParams({
        q: trimmed,
        locale: props.locale,
        limit: String(SEARCH_PAGE_SIZE),
        offset: String(offset),
      });
      const res = await fetch(`/api/v1/search?${params.toString()}`);
      if (!res.ok) throw new Error(`Search failed (${res.status})`);
      const data = (await res.json()) as SearchResponseDTO;
      if (seq === requestSeq) {
        renderResults(data.items, data.total ?? data.items.length, currentPage, trimmed);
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
    void runSearch(query, 1);
  }
}

export default mountSearchIsland;
