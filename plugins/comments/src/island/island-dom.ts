import type { CommentDTO } from "@openrin/blog-core/contracts";
import type { UserDTO } from "@openrin/contracts/lite";
import type { TranslateFn } from "@openrin/i18n/async";
import { el, lucideSvg } from "@openrin/ui/dom";
import { Reply } from "lucide";
import { formatDateTimeInTz } from "../lib/format-time.ts";

export function resolveCommentsTimeZone(root?: HTMLElement | null): string {
  const fromDom = root?.dataset.rinTimezone?.trim();
  if (fromDom) return fromDom;
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function renderCommentIdentity(
  identitySlot: HTMLElement,
  currentUser: UserDTO | null,
  inputs: {
    nameInput: HTMLInputElement;
    emailInput: HTMLInputElement;
    websiteInput: HTMLInputElement;
  },
  t: TranslateFn,
): void {
  if (currentUser) {
    inputs.nameInput.required = false;
    const initial = (currentUser.displayName || currentUser.username).slice(0, 1).toUpperCase();
    identitySlot.replaceChildren(
      el(
        "div",
        {
          class: "rin-row rin-comment-user-pill",
          dataset: { gap: "2", align: "center", justify: "between" },
        },
        el(
          "div",
          { class: "rin-row", dataset: { gap: "2", align: "center" } },
          el(
            "span",
            { class: "rin-avatar", dataset: { size: "sm" } },
            currentUser.avatarUrl
              ? el("img", { src: currentUser.avatarUrl, alt: currentUser.displayName })
              : el("span", null, initial),
          ),
          el(
            "span",
            { class: "rin-text", dataset: { size: "xs", weight: "medium" } },
            currentUser.displayName,
          ),
          el(
            "span",
            { class: "rin-badge", dataset: { tone: "accent" } },
            t("comments.authorBadge"),
          ),
        ),
        el(
          "span",
          { class: "rin-text", dataset: { size: "xs", tone: "muted" } },
          currentUser.email || `@${currentUser.username}`,
        ),
      ),
    );
    return;
  }

  inputs.nameInput.required = true;
  identitySlot.replaceChildren(
    el(
      "div",
      { class: "rin-grid", dataset: { cols: "2", gap: "3" } },
      el(
        "label",
        { class: "rin-field" },
        el("span", { class: "rin-field-label" }, t("comments.nameLabel")),
        inputs.nameInput,
      ),
      el(
        "label",
        { class: "rin-field" },
        el("span", { class: "rin-field-label" }, t("comments.emailLabel")),
        inputs.emailInput,
      ),
    ),
    el(
      "label",
      { class: "rin-field" },
      el("span", { class: "rin-field-label" }, t("comments.websiteLabel")),
      inputs.websiteInput,
    ),
  );
}

function buildCommentElement(
  comment: CommentDTO,
  t: TranslateFn,
  timezone: string,
  replyToName?: string,
  showReplyTarget = false,
  isReply = false,
  pending = false,
): HTMLLIElement {
  const avatar = el(
    "span",
    { class: "rin-avatar", dataset: { size: "sm", rinCommentAvatar: "" } },
    comment.authorAvatar
      ? el("img", { src: comment.authorAvatar, alt: comment.authorName, loading: "lazy" })
      : (comment.authorName.trim().slice(0, 1) || "?").toUpperCase(),
  );
  if (!comment.authorAvatar) avatar.setAttribute("aria-hidden", "true");

  const nameSpan = el(
    "span",
    {
      class: "rin-text",
      dataset: { tone: "default", size: "xs", weight: "medium", truncate: "true" },
    },
    comment.authorName,
  );
  const authorNode =
    comment.authorWebsite && /^https?:\/\//i.test(comment.authorWebsite)
      ? el(
          "a",
          {
            href: comment.authorWebsite,
            target: "_blank",
            rel: "noopener noreferrer",
            class: "rin-comment-author-link",
          },
          nameSpan,
        )
      : nameSpan;

  const parentLink =
    showReplyTarget && comment.parentId !== null && replyToName
      ? el(
          "a",
          {
            href: `#comment-${comment.parentId}`,
            class: "rin-comment-parent-link",
            dataset: { rinIslandTrigger: "Comments" },
          },
          t("comments.repliedTo", { name: replyToName }),
        )
      : null;

  const authorMeta = el(
    "div",
    { class: "rin-row", dataset: { gap: "2", align: "center", wrap: "true" } },
    authorNode,
    comment.isRegisteredUser
      ? el("span", { class: "rin-badge", dataset: { tone: "accent" } }, t("comments.authorBadge"))
      : null,
    parentLink,
  );

  const pendingBadge = pending
    ? el(
        "span",
        { class: "rin-badge rin-comment-pending-badge", dataset: { tone: "warning" } },
        t("comments.pendingBadge"),
      )
    : null;

  let replyBtn: HTMLButtonElement | null = null;
  if (!pending) {
    const replyIcon = lucideSvg(Reply, 12);
    replyIcon.classList.add("rin-comment-reply-icon");
    replyBtn = el(
      "button",
      {
        type: "button",
        class: "rin-comment-reply-btn",
        dataset: {
          rinCommentReplyBtn: "",
          rinCommentReplyId: String(comment.id),
          rinCommentReplyName: comment.authorName,
        },
      },
      replyIcon,
      el("span", null, t("comments.reply")),
    );
  }

  const header = el(
    "div",
    { class: "rin-row", dataset: { gap: "2", align: "center", justify: "between", wrap: "true" } },
    el("div", { class: "rin-row", dataset: { gap: "2", align: "center" } }, avatar, authorMeta),
    el(
      "div",
      { class: "rin-row", dataset: { gap: "2", align: "center" } },
      el(
        "time",
        {
          class: "rin-text",
          datetime: comment.createdAt,
          dataset: { tone: "muted", size: "xs" },
        },
        formatDateTimeInTz(comment.createdAt, timezone),
      ),
      pendingBadge,
      replyBtn,
    ),
  );

  const body = el(
    "p",
    {
      class: "rin-comment-body",
      dataset: { rinCommentBody: "" },
    },
    comment.content,
  );

  const contentColumn = el(
    "div",
    { class: "rin-column", dataset: { gap: "2", rinCommentContent: "" } },
    header,
    body,
  );
  const article = isReply
    ? el("article", { class: "rin-comment-reply" }, contentColumn)
    : el("article", { class: "rin-comment-card" }, contentColumn);

  return el(
    "li",
    {
      id: `comment-${comment.id}`,
      class: isReply ? "rin-comment-item rin-comment-reply-item" : "rin-comment-item",
      dataset: pending
        ? {
            rinCommentItem: "",
            rinCommentPending: "true",
            rinCommentTime: comment.createdAt,
            rinCommentId: String(comment.id),
          }
        : {
            rinCommentItem: "",
            rinCommentTime: comment.createdAt,
            rinCommentId: String(comment.id),
          },
    },
    article,
  );
}

export interface AppendCommentOptions {
  pending?: boolean;
  scroll?: boolean;
  timezone?: string;
}

export function appendCommentToThread(
  comment: CommentDTO,
  t: TranslateFn,
  replyToName?: string,
  options?: AppendCommentOptions,
): boolean {
  if (document.getElementById(`comment-${comment.id}`)) {
    return false;
  }
  const pending = options?.pending ?? comment.status === "pending";
  const shouldScroll = options?.scroll ?? true;
  const root = document.querySelector<HTMLElement>("[data-rin-comments-root]");
  const timezone = options?.timezone?.trim() || resolveCommentsTimeZone(root);
  const emptyNode = document.querySelector<HTMLElement>("[data-rin-comments-empty]");
  if (emptyNode) emptyNode.hidden = true;

  if (comment.parentId !== null) {
    const parentLi = document.getElementById(`comment-${comment.parentId}`);
    if (parentLi) {
      let parentDepth = 0;
      let ancestor = parentLi.parentElement?.closest("[data-rin-comment-item]") ?? null;
      while (ancestor) {
        parentDepth += 1;
        ancestor = ancestor.parentElement?.closest("[data-rin-comment-item]") ?? null;
      }
      const newNode = buildCommentElement(
        comment,
        t,
        timezone,
        replyToName,
        parentDepth >= 1,
        true,
        pending,
      );
      const replyHost =
        parentDepth === 0
          ? (parentLi.querySelector<HTMLElement>(":scope > article") ?? parentLi)
          : parentLi;
      let repliesOl = replyHost.querySelector<HTMLOListElement>(
        ":scope > [data-rin-comment-replies]",
      );
      if (!repliesOl) {
        repliesOl = el("ol", {
          class:
            parentDepth >= 1
              ? "rin-comment-replies rin-comment-replies-flat"
              : "rin-comment-replies",
          dataset: { rinCommentReplies: "" },
        });
        replyHost.appendChild(repliesOl);
      }
      repliesOl.appendChild(newNode);
      if (shouldScroll) newNode.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return true;
    }
  }

  const newNode = buildCommentElement(comment, t, timezone, replyToName, false, false, pending);

  let list = document.querySelector<HTMLOListElement>("[data-rin-static-comments]");
  if (!list && root) {
    list = el("ol", {
      class: "rin-comment-list",
      dataset: { rinStaticComments: "", rinCommentSort: "newest" },
    });
    root.appendChild(list);
  }
  if (list) {
    if (list.dataset.rinCommentSort === "oldest") {
      list.appendChild(newNode);
    } else {
      list.insertBefore(newNode, list.firstChild);
    }
    if (shouldScroll) newNode.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return true;
  }
  return false;
}
