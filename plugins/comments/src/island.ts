import type { AuthMeResponse, CommentDTO, SupportedLocale, UserDTO } from "@openrin/contracts/lite";
import { loadTranslator, type TranslateFn } from "@openrin/i18n/async";
import {
  createDialog,
  createTurnstileWidget,
  el,
  lucideSvg,
  showToast,
} from "@openrin/theme-sdk/dom";
import { Reply, Send } from "lucide";

export interface CommentsIslandProps {
  entryId: number;
  locale: SupportedLocale;
  turnstileSiteKey?: string;
}

function buildCommentElement(
  comment: CommentDTO,
  t: TranslateFn,
  replyToName?: string,
  showReplyTarget = false,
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

  return el(
    "li",
    { id: `comment-${comment.id}`, class: "rin-comment-item", dataset: { rinCommentItem: "" } },
    el(
      "article",
      { class: "rin-surface", dataset: { variant: "bordered", padding: "sm" } },
      el("div", { class: "rin-column", dataset: { gap: "2" } }, header, parentLink, body),
    ),
  );
}

function appendCommentToThread(comment: CommentDTO, t: TranslateFn, replyToName?: string) {
  if (comment.parentId !== null) {
    const parentLi = document.getElementById(`comment-${comment.parentId}`);
    if (parentLi) {
      let parentDepth = 0;
      let ancestor = parentLi.parentElement?.closest("[data-rin-comment-item]") ?? null;
      while (ancestor) {
        parentDepth += 1;
        ancestor = ancestor.parentElement?.closest("[data-rin-comment-item]") ?? null;
      }
      const newNode = buildCommentElement(comment, t, replyToName, parentDepth >= 1);
      let repliesOl = parentLi.querySelector<HTMLOListElement>(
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
        parentLi.append(repliesOl);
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

export async function mountCommentsIsland(
  _root: HTMLElement,
  props: CommentsIslandProps,
): Promise<void> {
  const t = await loadTranslator(props.locale);
  const draftKey = `rin-comment-draft-${props.entryId}`;

  let currentUser: UserDTO | null = null;
  let authResolved = false;
  let authCheckPromise: Promise<void> | null = null;
  let dialogOpen = false;
  let openSeq = 0;
  let submitting = false;
  let replyTo: { id: number; authorName: string } | null = null;
  let turnstileToken = "";

  const nameInput = el("input", { class: "rin-input", required: true });
  const emailInput = el("input", { type: "email", class: "rin-input" });
  const websiteInput = el("input", { type: "url", class: "rin-input", placeholder: "https://" });
  const contentInput = el("textarea", {
    class: "rin-textarea",
    rows: 4,
    required: true,
    placeholder: t("comments.contentPlaceholder"),
  });

  try {
    const raw = localStorage.getItem(draftKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<string, string>>;
      nameInput.value = parsed.guestName ?? "";
      emailInput.value = parsed.guestEmail ?? "";
      websiteInput.value = parsed.guestWebsite ?? "";
      contentInput.value = parsed.content ?? "";
    }
  } catch {
    // Ignore corrupted draft
  }

  const saveDraft = () => {
    try {
      const payload = {
        guestName: nameInput.value,
        guestEmail: emailInput.value,
        guestWebsite: websiteInput.value,
        content: contentInput.value,
      };
      if (!payload.guestName && !payload.guestEmail && !payload.guestWebsite && !payload.content) {
        localStorage.removeItem(draftKey);
      } else {
        localStorage.setItem(draftKey, JSON.stringify(payload));
      }
    } catch {
      // Ignore storage errors
    }
  };
  for (const input of [nameInput, emailInput, websiteInput, contentInput]) {
    input.addEventListener("input", saveDraft);
  }

  const identitySlot = el("div", { class: "rin-column", dataset: { gap: "3" } });
  const turnstileSlot = el("div");
  let turnstileHandle: ReturnType<typeof createTurnstileWidget> | null = null;

  function renderIdentity() {
    if (currentUser) {
      nameInput.required = false;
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
    } else {
      nameInput.required = true;
      identitySlot.replaceChildren(
        el(
          "div",
          { class: "rin-grid", dataset: { cols: "2", gap: "3" } },
          el(
            "label",
            { class: "rin-field" },
            el("span", { class: "rin-field-label" }, t("comments.nameLabel")),
            nameInput,
          ),
          el(
            "label",
            { class: "rin-field" },
            el("span", { class: "rin-field-label" }, t("comments.emailLabel")),
            emailInput,
          ),
        ),
        el(
          "label",
          { class: "rin-field" },
          el("span", { class: "rin-field-label" }, t("comments.websiteLabel")),
          websiteInput,
        ),
      );
    }

    const needsTurnstile = Boolean(props.turnstileSiteKey) && currentUser?.role !== "admin";
    if (needsTurnstile && !turnstileHandle && props.turnstileSiteKey) {
      turnstileHandle = createTurnstileWidget(props.turnstileSiteKey, (token) => {
        turnstileToken = token;
      });
      turnstileSlot.replaceChildren(turnstileHandle.element);
    } else if (!needsTurnstile) {
      turnstileHandle?.destroy();
      turnstileHandle = null;
      turnstileSlot.replaceChildren();
    }
  }

  const submitLabel = el("span", null, t("comments.submit"));
  const submitBtn = el(
    "button",
    { type: "submit", class: "rin-button", dataset: { variant: "primary", size: "sm" } },
    lucideSvg(Send, 14),
    submitLabel,
  );
  const cancelBtn = el(
    "button",
    {
      type: "button",
      class: "rin-button",
      dataset: { variant: "secondary", size: "sm" },
      onClick: () => dialog.close(),
    },
    t("common.cancel"),
  );

  const form = el(
    "form",
    {
      onSubmit: async (event: Event) => {
        event.preventDefault();
        if (submitting || !contentInput.value.trim()) return;
        if (props.turnstileSiteKey && currentUser?.role !== "admin" && !turnstileToken) {
          showToast(t("friends.turnstileRequired"), "error");
          return;
        }
        submitting = true;
        submitBtn.disabled = true;
        submitLabel.textContent = t("comments.submitting");
        try {
          const activeReply = replyTo;
          const res = await fetch("/api/v1/comments", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Accept-Language": props.locale,
              "X-Rin-Locale": props.locale,
            },
            credentials: "include",
            body: JSON.stringify({
              entryId: props.entryId,
              parentId: activeReply?.id ?? null,
              guestName: nameInput.value.trim(),
              guestEmail: emailInput.value.trim(),
              guestWebsite: websiteInput.value.trim(),
              content: contentInput.value.trim(),
              turnstileToken,
            }),
          });
          const data = (await res.json()) as {
            comment?: CommentDTO;
            error?: { message?: string };
          };
          if (!res.ok) {
            showToast(data.error?.message ?? t("common.error"), "error");
            turnstileHandle?.reset();
            return;
          }
          contentInput.value = "";
          replyTo = null;
          turnstileHandle?.reset();
          dialog.close();
          try {
            localStorage.removeItem(draftKey);
          } catch {
            // Ignore storage errors
          }
          if (data.comment?.status === "pending") {
            showToast(t("comments.pendingNotice"), "info");
          } else if (data.comment) {
            showToast(t("comments.approvedNotice"), "success");
            appendCommentToThread(data.comment, t, activeReply?.authorName);
            const countNode = document.querySelector<HTMLElement>("[data-rin-comments-count]");
            if (countNode) {
              const cur = Number.parseInt(countNode.textContent ?? "0", 10) || 0;
              countNode.textContent = String(cur + 1);
            }
          }
        } catch (err) {
          showToast(err instanceof Error ? err.message : t("common.error"), "error");
          turnstileHandle?.reset();
        } finally {
          submitting = false;
          submitBtn.disabled = false;
          submitLabel.textContent = t("comments.submit");
        }
      },
    },
    el(
      "div",
      { class: "rin-column", dataset: { gap: "3" } },
      identitySlot,
      contentInput,
      turnstileSlot,
      el("div", { class: "rin-row", dataset: { gap: "2", justify: "end" } }, cancelBtn, submitBtn),
    ),
  );

  const dialog = createDialog({
    title: t("comments.write"),
    size: "md",
    body: form,
    onClose: () => {
      dialogOpen = false;
    },
  });

  function checkSessionOnce(): Promise<void> {
    if (authCheckPromise) return authCheckPromise;
    authCheckPromise = (async () => {
      try {
        const res = await fetch("/api/v1/auth/me", { credentials: "include" });
        if (res.ok) {
          const data = (await res.json()) as AuthMeResponse;
          currentUser = data.user;
          if (dialogOpen) {
            renderIdentity();
          }
        }
      } catch {
        // Guest visitor
      } finally {
        authResolved = true;
      }
    })();
    return authCheckPromise;
  }

  void checkSessionOnce();

  async function openDialog(targetReply: { id: number; authorName: string } | null = null) {
    const seq = ++openSeq;
    if (!authResolved) {
      await Promise.race([
        checkSessionOnce(),
        new Promise<void>((resolve) => setTimeout(resolve, 800)),
      ]);
      if (seq !== openSeq) return;
    }
    replyTo = targetReply;
    dialog.setTitle(
      targetReply
        ? t("comments.replyingTo", { name: targetReply.authorName })
        : t("comments.write"),
    );
    renderIdentity();
    dialogOpen = true;
    dialog.open();
  }

  document.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest("[data-rin-new-comment]")) {
      void openDialog(null);
      return;
    }
    const replyTrigger = target.closest<HTMLElement>("[data-rin-comment-reply-id]");
    if (!replyTrigger) return;
    const rawId = replyTrigger.dataset.rinCommentReplyId;
    const parsedId = rawId ? Number.parseInt(rawId, 10) : Number.NaN;
    if (Number.isFinite(parsedId)) {
      void openDialog({
        id: parsedId,
        authorName: replyTrigger.dataset.rinCommentReplyName ?? "",
      });
    }
  });
}

export default mountCommentsIsland;
