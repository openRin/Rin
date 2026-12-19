import type { CommentDTO } from "@openrin/blog-core/contracts";
import type { AuthMeResponse, SupportedLocale, UserDTO } from "@openrin/contracts/lite";
import { createTurnstileWidget, el, lucideSvg, showToast } from "@openrin/ui/dom";
import { Send } from "lucide";
import { loadCommentsPublicTranslator } from "./i18n/island-async.ts";
import { createCommentDrawer, incrementCommentsCount } from "./island/comment-drawer.ts";
import { bindCommentsDelegation, createCommentHighlighter } from "./island/comment-highlight.ts";
import { createCommentPopover } from "./island/comment-popover.ts";
import {
  type CommentSortOrder,
  loadCommentSortOrder,
  saveCommentSortOrder,
  sortCommentList,
  updateSortButton,
} from "./island/comment-sort.ts";
import {
  clearCommentDraft,
  draftTargetKey,
  loadCommentDraft,
  readLegacyGuestProfile,
  saveCommentDraft,
} from "./island/draft-storage.ts";
import { loadGuestProfile, saveGuestProfile } from "./island/guest-profile-storage.ts";
import {
  appendCommentToThread,
  renderCommentIdentity,
  resolveCommentsTimeZone,
} from "./island/island-dom.ts";
import { pruneApprovedPendingComments, savePendingComment } from "./island/pending-storage.ts";

export interface CommentsIslandProps {
  entryId: number;
  locale: SupportedLocale;
  turnstileSiteKey?: string;
}

export async function mountCommentsIsland(
  root: HTMLElement,
  props: CommentsIslandProps,
): Promise<void> {
  const t = await loadCommentsPublicTranslator(props.locale);
  const { scrollAndHighlight } = createCommentHighlighter();
  const commentsRoot = document.querySelector<HTMLElement>("[data-rin-comments-root]");
  const siteTimeZone = resolveCommentsTimeZone(
    commentsRoot?.dataset.rinTimezone ? commentsRoot : root,
  );

  let currentSort: CommentSortOrder = loadCommentSortOrder();
  const applySortOrder = (order: CommentSortOrder, persist = false) => {
    currentSort = order;
    if (persist) saveCommentSortOrder(order);
    const list = document.querySelector<HTMLOListElement>("[data-rin-static-comments]");
    if (list) sortCommentList(list, order);
    const btn = document.querySelector<HTMLElement>("[data-rin-comments-sort-btn]");
    if (btn) updateSortButton(btn, order, t);
  };
  if (currentSort === "oldest") {
    applySortOrder("oldest");
  }

  const restorePendingComments = () => {
    const remaining = pruneApprovedPendingComments(props.entryId, (id) => {
      const existing = document.getElementById(`comment-${id}`);
      return Boolean(existing && existing.dataset.rinCommentPending !== "true");
    });
    for (const item of remaining) {
      appendCommentToThread(item.comment, t, item.replyToName, {
        pending: true,
        scroll: false,
        timezone: siteTimeZone,
      });
    }
  };
  restorePendingComments();

  let currentUser: UserDTO | null = null;
  let authResolved = false;
  let authCheckPromise: Promise<void> | null = null;
  let openSeq = 0;
  let submitting = false;
  let replyTo: { id: number; authorName: string } | null = null;
  let activeDraftParentId: number | null = null;
  let turnstileToken = "";

  const nameInput = el("input", {
    name: "author",
    autocomplete: "name",
    class: "rin-input",
    required: true,
  });
  const emailInput = el("input", {
    type: "email",
    name: "email",
    autocomplete: "email",
    class: "rin-input",
  });
  const websiteInput = el("input", {
    type: "url",
    name: "url",
    autocomplete: "url",
    class: "rin-input",
    placeholder: "https://",
  });
  const contentInput = el("textarea", {
    class: "rin-textarea",
    rows: 4,
    required: true,
    placeholder: t("comments.contentPlaceholder"),
  });

  const saveProfile = () =>
    saveGuestProfile({
      guestName: nameInput.value,
      guestEmail: emailInput.value,
      guestWebsite: websiteInput.value,
    });

  const guestProfile = loadGuestProfile();
  nameInput.value = guestProfile.guestName;
  emailInput.value = guestProfile.guestEmail;
  websiteInput.value = guestProfile.guestWebsite;
  if (!guestProfile.guestName && !guestProfile.guestEmail && !guestProfile.guestWebsite) {
    const legacy = readLegacyGuestProfile(props.entryId);
    if (legacy) {
      nameInput.value = legacy.guestName;
      emailInput.value = legacy.guestEmail;
      websiteInput.value = legacy.guestWebsite;
      saveProfile();
    }
  }

  const persistCurrentDraft = () =>
    saveCommentDraft(props.entryId, activeDraftParentId, contentInput.value);

  for (const input of [nameInput, emailInput, websiteInput]) {
    input.addEventListener("input", saveProfile);
  }
  contentInput.addEventListener("input", persistCurrentDraft);

  const identitySlot = el("div", { class: "rin-column", dataset: { gap: "3" } });
  const turnstileSlot = el("div");
  let turnstileHandle: ReturnType<typeof createTurnstileWidget> | null = null;

  function renderIdentity() {
    renderCommentIdentity(identitySlot, currentUser, { nameInput, emailInput, websiteInput }, t);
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
      onClick: () => popover.close({ restoreFocus: true }),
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
          showToast(t("comments.turnstileRequired"), "error");
          return;
        }
        submitting = true;
        submitBtn.disabled = true;
        submitLabel.textContent = t("comments.submitting");
        const activeReply = replyTo;
        const targetParentId = activeReply?.id ?? null;
        try {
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
              parentId: targetParentId,
              guestName: nameInput.value.trim(),
              guestEmail: emailInput.value.trim(),
              guestWebsite: websiteInput.value.trim(),
              content: contentInput.value.trim(),
              turnstileToken,
            }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            comment?: CommentDTO;
            error?: { message?: string };
          };
          if (!res.ok) {
            showToast(data.error?.message ?? t("common.error"), "error");
            turnstileToken = "";
            turnstileHandle?.reset();
            return;
          }
          if (!currentUser) saveProfile();
          clearCommentDraft(props.entryId, targetParentId);
          contentInput.value = "";
          replyTo = null;
          turnstileToken = "";
          turnstileHandle?.reset();
          popover.close({ restoreFocus: false });
          if (data.comment?.status === "pending") {
            savePendingComment(props.entryId, data.comment, activeReply?.authorName);
            appendCommentToThread(data.comment, t, activeReply?.authorName, {
              pending: true,
              scroll: false,
              timezone: siteTimeZone,
            });
            scrollAndHighlight(data.comment.id, false);
            showToast(t("comments.pendingNotice"), "info");
          } else if (data.comment) {
            showToast(t("comments.approvedNotice"), "success");
            appendCommentToThread(data.comment, t, activeReply?.authorName, {
              scroll: false,
              timezone: siteTimeZone,
            });
            scrollAndHighlight(data.comment.id, false);
            incrementCommentsCount();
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

  const popover = createCommentPopover({
    title: t("comments.write"),
    closeLabel: t("common.cancel"),
    body: form,
    onClose: persistCurrentDraft,
  });

  function checkSessionOnce(): Promise<void> {
    if (authCheckPromise) return authCheckPromise;
    authCheckPromise = (async () => {
      try {
        const res = await fetch("/api/v1/auth/me", { credentials: "include" });
        if (res.ok) {
          currentUser = ((await res.json()) as AuthMeResponse).user;
          if (popover.isOpen()) {
            renderIdentity();
            popover.reposition();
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

  async function openForAnchor(
    anchor: HTMLElement,
    targetReply: { id: number; authorName: string } | null,
  ) {
    const nextParentId = targetReply?.id ?? null;
    if (popover.isOpen() && popover.getAnchor() === anchor) {
      popover.close({ restoreFocus: true });
      return;
    }
    if (popover.isOpen() && draftTargetKey(activeDraftParentId) !== draftTargetKey(nextParentId)) {
      persistCurrentDraft();
    }
    restorePendingComments();
    const seq = ++openSeq;
    if (!authResolved) {
      await Promise.race([
        checkSessionOnce(),
        new Promise<void>((resolve) => setTimeout(resolve, 800)),
      ]);
      if (seq !== openSeq) return;
    }
    replyTo = targetReply;
    activeDraftParentId = nextParentId;
    contentInput.value = loadCommentDraft(props.entryId, nextParentId);
    popover.setTitle(
      targetReply
        ? t("comments.replyingTo", { name: targetReply.authorName })
        : t("comments.write"),
    );
    renderIdentity();
    popover.open(anchor);
    popover.reposition();
    const rect = popover.element.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    if (rect.top < 12 || rect.bottom > vh - 12) {
      popover.element.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    contentInput.focus({ preventScroll: true });
    const end = contentInput.value.length;
    contentInput.setSelectionRange(end, end);
  }

  const drawer = commentsRoot
    ? createCommentDrawer({
        rootSection: commentsRoot,
        title: t("comments.title"),
        openLabel: t("comments.openDrawer"),
        backToTopLabel: t("comments.backToTop"),
        closeLabel: t("comments.closeDrawer"),
        onBeforeClose: () => popover.close({ restoreFocus: false }),
        isPopoverOpen: () => popover.isOpen(),
      })
    : null;

  bindCommentsDelegation({
    onParentLink: (id) => scrollAndHighlight(id, true),
    onNewComment: (anchor) => void openForAnchor(anchor, null),
    onReply: (anchor, target) => void openForAnchor(anchor, target),
    onToggleSort: () => applySortOrder(currentSort === "newest" ? "oldest" : "newest", true),
  });

  const isInlineCommentsVisible = (): boolean => {
    if (!commentsRoot) return false;
    const rect = commentsRoot.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    return rect.top < vh * 0.85 && rect.bottom > 0;
  };

  const handleHash = (hash: string) => {
    if (hash === "#comments") {
      if (drawer && !drawer.isOpen() && !isInlineCommentsVisible()) {
        drawer.open();
      }
      return;
    }
    if (/^#comment-\d+$/.test(hash)) {
      const id = Number.parseInt(hash.slice(9), 10);
      if (!Number.isFinite(id)) return;
      if (drawer && !drawer.isOpen() && !isInlineCommentsVisible()) {
        drawer.open(null, { focusClose: false });
        requestAnimationFrame(() => scrollAndHighlight(id, false));
      } else {
        scrollAndHighlight(id, false);
      }
    }
  };

  handleHash(window.location.hash);
  window.addEventListener("hashchange", () => handleHash(window.location.hash));
}

export default mountCommentsIsland;
