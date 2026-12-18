import type { CommentDTO } from "@openrin/blog-core/contracts";
import type { UserDTO } from "@openrin/contracts/lite";
import type { TranslateFn } from "@openrin/i18n/async";
import { el, lucideSvg } from "@openrin/ui/dom";
import { Reply } from "lucide";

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
  replyToName?: string,
  showReplyTarget = false,
  isReply = false,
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

  const authorMeta = el(
    "div",
    { class: "rin-row", dataset: { gap: "2", align: "center" } },
    authorNode,
    comment.isRegisteredUser
      ? el("span", { class: "rin-badge", dataset: { tone: "accent" } }, t("comments.authorBadge"))
      : null,
  );

  const replyBtn = el(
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
    lucideSvg(Reply, 12),
    el("span", { class: "rin-text", dataset: { tone: "muted", size: "xs" } }, t("comments.reply")),
  );

  const header = el(
    "div",
    { class: "rin-row", dataset: { gap: "2", align: "center", justify: "between", wrap: "true" } },
    el("div", { class: "rin-row", dataset: { gap: "2", align: "center" } }, avatar, authorMeta),
    el(
      "div",
      { class: "rin-row", dataset: { gap: "3", align: "center" } },
      el(
        "time",
        { class: "rin-text", dataset: { tone: "muted", size: "xs" } },
        comment.createdAt.slice(0, 16).replace("T", " "),
      ),
      replyBtn,
    ),
  );

  const parentLink =
    showReplyTarget && comment.parentId !== null && replyToName
      ? el(
          "a",
          { href: `#comment-${comment.parentId}`, class: "rin-comment-parent-link" },
          t("comments.repliedTo", { name: replyToName }),
        )
      : null;

  const body = el(
    "p",
    {
      class: "rin-text rin-comment-body",
      dataset: { tone: "default", size: "sm", rinCommentBody: "" },
    },
    comment.content,
  );

  const contentColumn = el(
    "div",
    { class: "rin-column", dataset: { gap: "2" } },
    header,
    parentLink,
    body,
  );
  const article = isReply
    ? el("article", { class: "rin-comment-reply" }, contentColumn)
    : el(
        "article",
        {
          class: "rin-surface rin-comment-card",
          dataset: { variant: "bordered", padding: "sm" },
        },
        contentColumn,
      );

  return el(
    "li",
    {
      id: `comment-${comment.id}`,
      class: isReply ? "rin-comment-item rin-comment-reply-item" : "rin-comment-item",
      dataset: { rinCommentItem: "" },
    },
    article,
  );
}

export function appendCommentToThread(
  comment: CommentDTO,
  t: TranslateFn,
  replyToName?: string,
): void {
  if (comment.parentId !== null) {
    const parentLi = document.getElementById(`comment-${comment.parentId}`);
    if (parentLi) {
      let parentDepth = 0;
      let ancestor = parentLi.parentElement?.closest("[data-rin-comment-item]") ?? null;
      while (ancestor) {
        parentDepth += 1;
        ancestor = ancestor.parentElement?.closest("[data-rin-comment-item]") ?? null;
      }
      const newNode = buildCommentElement(comment, t, replyToName, parentDepth >= 1, true);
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
              ? "rin-column rin-comment-replies rin-comment-replies-flat"
              : "rin-column rin-comment-replies",
          dataset: { rinCommentReplies: "", gap: "3" },
        });
        replyHost.append(repliesOl);
      }
      repliesOl.append(newNode);
      newNode.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
  }

  const newNode = buildCommentElement(comment, t);
  const emptyNode = document.querySelector<HTMLElement>("[data-rin-comments-empty]");
  if (emptyNode) emptyNode.hidden = true;

  let list = document.querySelector<HTMLOListElement>("[data-rin-static-comments]");
  if (!list) {
    const root = document.querySelector<HTMLElement>("[data-rin-comments-root]");
    if (root) {
      list = el("ol", {
        class: "rin-column rin-comment-list",
        dataset: { rinStaticComments: "", gap: "4" },
      });
      root.append(list);
    }
  }
  if (list) {
    list.append(newNode);
    newNode.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}
