import type { CommentDTO } from "@openrin/blog-core/contracts";
import { formatDateTimeInTz } from "@openrin/blog-core/format-time";
import type { UserDTO } from "@openrin/contracts/lite";
import type { TranslateFn } from "@openrin/i18n/async";
import { el, lucideSvg } from "@openrin/ui/dom";
import { Reply } from "lucide";

export function resolveCommentsTimeZone(root?: HTMLElement | null): string {
  const fromDom = root?.dataset.rinTimezone?.trim();
  if (fromDom) return fromDom;
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

const row = (
  extra: Record<string, string>,
  cls: string,
  ...children: (HTMLElement | SVGElement | string | null | false)[]
) => el("div", { class: cls, dataset: { gap: "2", align: "center", ...extra } }, ...children);

const field = (label: string, input: HTMLInputElement) =>
  el("label", { class: "rin-field" }, el("span", { class: "rin-field-label" }, label), input);

const avatarSpan = (
  src: string | null | undefined,
  alt: string,
  fallback: string | HTMLElement,
  extra?: Record<string, string>,
  lazy = false,
) =>
  el(
    "span",
    { class: "rin-avatar", dataset: { size: "sm", ...extra } },
    src ? el("img", { src, alt, ...(lazy ? { loading: "lazy" } : {}) }) : fallback,
  );

const badge = (text: string, tone: string, cls = "rin-badge") =>
  el("span", { class: cls, dataset: { tone } }, text);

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
      row(
        { justify: "between" },
        "rin-row rin-comment-user-pill",
        row(
          {},
          "rin-row",
          avatarSpan(currentUser.avatarUrl, currentUser.displayName, el("span", null, initial)),
          el(
            "span",
            { class: "rin-text", dataset: { size: "xs", weight: "medium" } },
            currentUser.displayName,
          ),
          badge(t("comments.authorBadge"), "accent"),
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
      field(t("comments.nameLabel"), inputs.nameInput),
      field(t("comments.emailLabel"), inputs.emailInput),
    ),
    field(t("comments.websiteLabel"), inputs.websiteInput),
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
  previewUrls?: readonly string[],
): HTMLLIElement {
  const avatar = avatarSpan(
    comment.authorAvatar,
    comment.authorName,
    (comment.authorName.trim().slice(0, 1) || "?").toUpperCase(),
    { rinCommentAvatar: "" },
    true,
  );
  if (!comment.authorAvatar) avatar.setAttribute("aria-hidden", "true");

  const nameSpan = el(
    "span",
    {
      class: "rin-text rin-comment-author-name",
      dataset: { tone: "default", size: "sm", weight: "semibold", truncate: "true" },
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

  const authorMeta = el(
    "div",
    { class: "rin-comment-author-meta" },
    authorNode,
    comment.isRegisteredUser ? badge(t("comments.authorBadge"), "accent") : null,
    parentLink,
    el(
      "time",
      {
        class: "rin-text rin-comment-time",
        datetime: comment.createdAt,
        dataset: { tone: "muted", size: "xs" },
      },
      formatDateTimeInTz(comment.createdAt, timezone),
    ),
  );

  const mainGroup = el("div", { class: "rin-comment-header-main" }, avatar, authorMeta);
  const actionsGroup = el(
    "div",
    { class: "rin-comment-header-actions" },
    pending
      ? badge(t("comments.pendingBadge"), "warning", "rin-badge rin-comment-pending-badge")
      : null,
    replyBtn,
  );
  const header = el("div", { class: "rin-comment-header" }, mainGroup, actionsGroup);

  const validMeta = Array.isArray(comment.meta)
    ? comment.meta
        .filter((item) => item && typeof item.label === "string" && item.label.trim().length > 0)
        .slice(0, 8)
    : [];
  const metaNode =
    validMeta.length > 0
      ? el(
          "div",
          { class: "rin-comment-meta-list", dataset: { rinCommentMeta: "" } },
          ...validMeta.map((item) =>
            el(
              "span",
              {
                class: "rin-comment-meta-item",
                ...(typeof item.key === "string" && item.key.trim()
                  ? { dataset: { rinCommentMetaKey: item.key.trim().slice(0, 32) } }
                  : {}),
                ...(typeof item.title === "string" && item.title.trim()
                  ? { title: item.title.trim().slice(0, 160) }
                  : {}),
              },
              item.label.trim().slice(0, 64),
            ),
          ),
        )
      : null;

  let imagesNode: HTMLElement | null = null;
  if (pending && previewUrls && previewUrls.length > 0) {
    imagesNode = el(
      "div",
      { class: "rin-comment-images", dataset: { rinCommentImages: "", rinLightboxGroup: "" } },
      ...previewUrls.map((src, idx) => {
        const alt = t("comments.imageAlt", { index: idx + 1 });
        return el(
          "button",
          { type: "button", class: "rin-comment-image-btn", "aria-label": alt },
          el("img", {
            class: "rin-comment-image",
            src,
            alt,
            loading: "lazy",
            decoding: "async",
            dataset: { rinLightboxTarget: "" },
          }),
        );
      }),
    );
  } else if (!pending && comment.images && comment.images.length > 0) {
    imagesNode = el(
      "div",
      { class: "rin-comment-images", dataset: { rinCommentImages: "", rinLightboxGroup: "" } },
      ...comment.images.map((img, idx) => {
        const alt = t("comments.imageAlt", { index: idx + 1 });
        return el(
          "button",
          { type: "button", class: "rin-comment-image-btn", "aria-label": alt },
          el("img", {
            class: "rin-comment-image",
            src: img.url,
            alt,
            loading: "lazy",
            decoding: "async",
            ...(img.width ? { width: String(img.width) } : {}),
            ...(img.height ? { height: String(img.height) } : {}),
            dataset: { rinLightboxTarget: "" },
          }),
        );
      }),
    );
  } else if (pending && comment.images && comment.images.length > 0) {
    imagesNode = el(
      "p",
      { class: "rin-text rin-comment-images-pending", dataset: { size: "xs", tone: "muted" } },
      t("comments.imagesPendingPreview", { count: comment.images.length }),
    );
  }

  const contentColumn = el(
    "div",
    { class: "rin-column", dataset: { gap: "2", rinCommentContent: "" } },
    header,
    el("p", { class: "rin-comment-body", dataset: { rinCommentBody: "" } }, comment.content),
    imagesNode,
    metaNode,
  );

  return el(
    "li",
    {
      id: `comment-${comment.id}`,
      class: isReply ? "rin-comment-item rin-comment-reply-item" : "rin-comment-item",
      dataset: {
        rinCommentItem: "",
        ...(pending ? { rinCommentPending: "true" } : {}),
        rinCommentTime: comment.createdAt,
        rinCommentId: String(comment.id),
      },
    },
    el("article", { class: isReply ? "rin-comment-reply" : "rin-comment-card" }, contentColumn),
  );
}

export interface AppendCommentOptions {
  pending?: boolean;
  scroll?: boolean;
  timezone?: string;
  previewUrls?: readonly string[];
}

function dispatchCommentAppended(
  root: HTMLElement | null,
  detail: { comment: CommentDTO; element: HTMLLIElement; pending: boolean },
): void {
  if (typeof root?.dispatchEvent === "function" && typeof CustomEvent === "function") {
    root.dispatchEvent(new CustomEvent("rin:comment-appended", { bubbles: true, detail }));
  }
}

export function appendCommentToThread(
  comment: CommentDTO,
  t: TranslateFn,
  replyToName?: string,
  options?: AppendCommentOptions,
): boolean {
  if (document.getElementById(`comment-${comment.id}`)) return false;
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
        options?.previewUrls,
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
      dispatchCommentAppended(root, { comment, element: newNode, pending });
      if (shouldScroll) newNode.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return true;
    }
  }

  const newNode = buildCommentElement(
    comment,
    t,
    timezone,
    replyToName,
    false,
    false,
    pending,
    options?.previewUrls,
  );
  let list = document.querySelector<HTMLOListElement>("[data-rin-static-comments]");
  if (!list && root) {
    list = el("ol", {
      class: "rin-comment-list",
      dataset: { rinStaticComments: "", rinCommentSort: "newest" },
    });
    root.appendChild(list);
  }
  if (!list) return false;
  if (list.dataset.rinCommentSort === "oldest") list.appendChild(newNode);
  else list.insertBefore(newNode, list.firstChild);
  dispatchCommentAppended(root, { comment, element: newNode, pending });
  if (shouldScroll) newNode.scrollIntoView({ behavior: "smooth", block: "nearest" });
  return true;
}
