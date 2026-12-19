import type { TranslateFn } from "@openrin/i18n/async";
import { lucideSvg } from "@openrin/ui/dom";
import { ArrowDownWideNarrow, ArrowUpNarrowWide } from "lucide";

export type CommentSortOrder = "newest" | "oldest";

const STORAGE_KEY = "rin-comments-sort";

export function loadCommentSortOrder(): CommentSortOrder {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw === "oldest" ? "oldest" : "newest";
  } catch {
    return "newest";
  }
}

export function saveCommentSortOrder(order: CommentSortOrder): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, order);
  } catch {
    // Ignore storage restrictions
  }
}

export function compareCommentItems(
  a: HTMLElement,
  b: HTMLElement,
  order: CommentSortOrder,
): number {
  const timeA = a.dataset.rinCommentTime ?? "";
  const timeB = b.dataset.rinCommentTime ?? "";
  const timeCmp = timeA.localeCompare(timeB);
  if (timeCmp !== 0) {
    return order === "newest" ? -timeCmp : timeCmp;
  }
  const idA = Number.parseInt(a.dataset.rinCommentId ?? "0", 10) || 0;
  const idB = Number.parseInt(b.dataset.rinCommentId ?? "0", 10) || 0;
  return order === "newest" ? idB - idA : idA - idB;
}

export function sortCommentList(list: HTMLOListElement, order: CommentSortOrder): void {
  const items = Array.from(list.children).filter(
    (node): node is HTMLLIElement =>
      node instanceof HTMLElement && node.hasAttribute("data-rin-comment-item"),
  );
  if (items.length > 1) {
    items.sort((a, b) => compareCommentItems(a, b, order));
    for (const item of items) {
      list.appendChild(item);
    }
  }
  list.dataset.rinCommentSort = order;
}

export function updateSortButton(btn: HTMLElement, order: CommentSortOrder, t: TranslateFn): void {
  btn.dataset.sort = order;
  const icon = lucideSvg(order === "newest" ? ArrowDownWideNarrow : ArrowUpNarrowWide, 14);
  const label = document.createElement("span");
  label.textContent = t(order === "newest" ? "comments.sortNewest" : "comments.sortOldest");
  btn.setAttribute("aria-label", `${t("comments.sortToggleLabel")}: ${label.textContent}`);
  btn.replaceChildren(icon, label);
}
