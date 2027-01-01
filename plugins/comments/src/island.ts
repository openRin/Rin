import type { CommentDTO } from "@openrin/blog-core/contracts";
import type { AuthMeResponse, SupportedLocale, UserDTO } from "@openrin/contracts/lite";
import {
  collectLightboxGallery,
  createTurnstileWidget,
  el,
  lucideSvg,
  openLightbox,
  showToast,
} from "@openrin/ui/dom";
import { Send } from "lucide";
import { loadCommentsPublicTranslator } from "./i18n/island-async.ts";
import { createCommentDrawer, incrementCommentsCount } from "./island/comment-drawer.ts";
import { viewportHeight } from "./island/comment-drawer-dom.ts";
import * as navigation from "./island/comment-highlight.ts";
import { createCommentImagePicker } from "./island/comment-images.ts";
import { createCommentPopover } from "./island/comment-popover.ts";
import * as sort from "./island/comment-sort.ts";
import * as drafts from "./island/draft-storage.ts";
import { loadGuestProfile, saveGuestProfile } from "./island/guest-profile-storage.ts";
import * as thread from "./island/island-dom.ts";
import { pruneApprovedPendingComments, savePendingComment } from "./island/pending-storage.ts";

export interface CommentsIslandProps {
  entryId: number;
  locale: SupportedLocale;
  turnstileSiteKey?: string;
  imagesEnabled?: boolean;
  imageMaxCount?: number;
  imageMaxSizeKb?: number;
}

type Reply = { id: number; authorName: string };
type PostResult = { comment?: CommentDTO; error?: { message?: string } };

export async function mountCommentsIsland(root: HTMLElement, props: CommentsIslandProps) {
  const { entryId, locale, turnstileSiteKey } = props;
  const t = await loadCommentsPublicTranslator(locale);
  const { scrollAndHighlight } = navigation.createCommentHighlighter();
  const section = document.querySelector<HTMLElement>("[data-rin-comments-root]");
  const timezone = thread.resolveCommentsTimeZone(section?.dataset.rinTimezone ? section : root);
  const appendOptions = { scroll: false, timezone };
  const pendingOptions = { ...appendOptions, pending: true };

  let order = sort.loadCommentSortOrder();
  function applySort() {
    const list = document.querySelector<HTMLOListElement>("[data-rin-static-comments]");
    const button = document.querySelector<HTMLElement>("[data-rin-comments-sort-btn]");
    if (list) sort.sortCommentList(list, order);
    if (button) sort.updateSortButton(button, order, t);
  }
  if (order === "oldest") applySort();

  function restorePending() {
    const remaining = pruneApprovedPendingComments(entryId, (id) => {
      const item = document.getElementById(`comment-${id}`);
      return Boolean(item && item.dataset.rinCommentPending !== "true");
    });
    for (const { comment, replyToName } of remaining) {
      thread.appendCommentToThread(comment, t, replyToName, pendingOptions);
    }
  }
  restorePending();

  const saved = loadGuestProfile();
  const legacy = Object.values(saved).some(Boolean) ? null : drafts.readLegacyGuestProfile(entryId);
  if (legacy) saveGuestProfile(legacy);
  const { guestName, guestEmail, guestWebsite } = legacy ?? saved;
  const saveProfile = () => saveGuestProfile(profile());
  const guestField = { class: "rin-input", onInput: saveProfile };
  const input = (name: string, value: string, attrs: Record<string, unknown>) =>
    el("input", { ...guestField, name, autocomplete: name, ...attrs, value });
  const nameInput = input("author", guestName, { autocomplete: "name", required: true });
  const emailInput = input("email", guestEmail, { type: "email" });
  const websiteInput = input("url", guestWebsite, { type: "url", placeholder: "https://" });
  const profile = () => ({
    guestName: nameInput.value.trim(),
    guestEmail: emailInput.value.trim(),
    guestWebsite: websiteInput.value.trim(),
  });

  let reply: Reply | undefined;
  const placeholder = t("comments.contentPlaceholder");
  const textarea = { class: "rin-textarea", rows: 4, required: true };
  const editor = el("textarea", { ...textarea, placeholder, "aria-label": placeholder });
  const saveDraft = () => drafts.saveCommentDraft(entryId, reply?.id ?? null, editor.value);
  editor.addEventListener("input", saveDraft);

  let user: UserDTO | null = null;
  let widget: ReturnType<typeof createTurnstileWidget> | undefined;
  let turnstileToken = "";
  const siteKey = () => (user?.role === "admin" ? undefined : turnstileSiteKey);
  const column = { class: "rin-column", dataset: { gap: "3" } };
  const identity = el("div", column);
  const challenge = el("div");
  function resetTurnstile() {
    turnstileToken = "";
    widget?.reset();
  }
  function renderIdentity() {
    thread.renderCommentIdentity(identity, user, { nameInput, emailInput, websiteInput }, t);
    const key = siteKey();
    if (!key) {
      widget?.destroy();
      widget = undefined;
      challenge.replaceChildren();
      return;
    }
    if (widget) {
      widget.ensureRendered?.();
      return;
    }
    widget = createTurnstileWidget(key, (token) => {
      turnstileToken = token;
    });
    challenge.replaceChildren(widget.element);
  }

  const writeTitle = t("comments.write");
  const label = el("span", null, t("comments.submit"));
  const button = (variant: string) => ({ class: "rin-button", dataset: { variant, size: "sm" } });
  const submit = el("button", { ...button("primary"), type: "submit" }, lucideSvg(Send, 14), label);
  const cancel = el("button", { ...button("secondary"), type: "button" }, t("common.cancel"));
  const cancelEdit = () => popover.close({ restoreFocus: true });
  cancel.addEventListener("click", cancelEdit);
  const row = { class: "rin-row", dataset: { gap: "2", justify: "end" } };
  const imagePicker = props.imagesEnabled
    ? createCommentImagePicker({
        editor,
        maxCount: Math.min(4, Math.max(1, Math.floor(props.imageMaxCount ?? 2))),
        maxSizeKb: Math.min(512, Math.max(32, Math.floor(props.imageMaxSizeKb ?? 200))),
        t,
        onChange: () => popover.reposition(),
      })
    : undefined;
  const fields = imagePicker
    ? el(
        "div",
        column,
        identity,
        editor,
        imagePicker.element,
        challenge,
        el("div", row, cancel, submit),
      )
    : el("div", column, identity, editor, challenge, el("div", row, cancel, submit));
  const imageDrafts = new Map<
    string,
    ReturnType<typeof createCommentImagePicker> extends infer H
      ? H extends { snapshot: () => infer S }
        ? S
        : never
      : never
  >();
  function saveImageDraft() {
    if (!imagePicker) return;
    const key = drafts.draftTargetKey(reply?.id ?? null);
    const snap = imagePicker.snapshot();
    imageDrafts.delete(key);
    if (snap.length > 0) {
      imageDrafts.set(key, snap);
      while (imageDrafts.size > drafts.MAX_COMMENT_DRAFTS) {
        const oldest = imageDrafts.keys().next().value;
        if (oldest === undefined) break;
        imageDrafts.delete(oldest);
      }
    }
  }
  const popover = createCommentPopover({
    title: writeTitle,
    closeLabel: t("common.cancel"),
    body: el("form", { onSubmit }, fields),
    onClose: () => {
      saveDraft();
      saveImageDraft();
    },
  });

  async function onSubmit(event: Event) {
    event.preventDefault();
    const content = editor.value.trim();
    if (submit.disabled || !content) return;
    if (imagePicker?.isProcessing()) return showToast(t("comments.imageCompressing"), "info");
    if (siteKey() && !turnstileToken) {
      widget?.ensureRendered?.();
      return showToast(t("comments.turnstileRequired"), "error");
    }
    submit.disabled = true;
    label.textContent = t("comments.submitting");
    const parentId = reply?.id ?? null;
    const author = reply?.authorName;
    const images = imagePicker?.getPayload() ?? [];
    const previewUrls = imagePicker?.getPreviewUrls() ?? [];
    try {
      const payload = {
        entryId,
        parentId,
        ...profile(),
        content,
        turnstileToken,
        ...(images.length > 0 ? { images } : {}),
      };
      const res = await fetch("/api/v1/comments", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "Accept-Language": locale,
          "X-Rin-Locale": locale,
        },
        body: JSON.stringify(payload),
      });
      const { comment, error } = (await res.json().catch(() => {
        // Non-JSON responses fall back to the HTTP status.
        return {};
      })) as PostResult;
      if (!res.ok) throw new Error(error?.message ?? t("common.error"));
      if (!user) saveProfile();
      drafts.clearCommentDraft(entryId, parentId);
      imageDrafts.delete(drafts.draftTargetKey(parentId));
      editor.value = "";
      imagePicker?.clear();
      resetTurnstile();
      popover.close({ restoreFocus: false });
      reply = undefined;
      if (!comment) return;
      const append = (options: thread.AppendCommentOptions) => {
        thread.appendCommentToThread(comment, t, author, {
          ...options,
          ...(previewUrls.length > 0 ? { previewUrls } : {}),
        });
        scrollAndHighlight(comment.id, false);
      };
      if (comment.status === "pending") {
        savePendingComment(entryId, comment, author);
        append(pendingOptions);
        return showToast(t("comments.pendingNotice"), "info");
      }
      showToast(t("comments.approvedNotice"), "success");
      append(appendOptions);
      incrementCommentsCount();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t("common.error"), "error");
      resetTurnstile();
    } finally {
      submit.disabled = false;
      label.textContent = t("comments.submit");
    }
  }

  let authResolved = false;
  let session: Promise<void> | undefined;
  let openSeq = 0;
  async function checkSession() {
    try {
      const res = await fetch("/api/v1/auth/me", { credentials: "include" });
      if (!res.ok) return;
      user = ((await res.json()) as AuthMeResponse).user;
      if (popover.isOpen()) {
        renderIdentity();
        popover.reposition();
      }
    } catch {
      // Keep the guest form available when session lookup fails.
    } finally {
      authResolved = true;
    }
  }

  async function openForAnchor(anchor: HTMLElement, target?: Reply) {
    if (popover.isOpen() && popover.getAnchor() === anchor) return cancelEdit();
    if (popover.isOpen() && reply?.id !== target?.id) {
      saveDraft();
      saveImageDraft();
    }
    restorePending();
    const seq = ++openSeq;
    if (!authResolved) {
      session ??= checkSession();
      await Promise.race([session, new Promise<void>((resolve) => setTimeout(resolve, 800))]);
      if (seq !== openSeq) return;
    }
    reply = target;
    const targetKey = drafts.draftTargetKey(target?.id ?? null);
    editor.value = drafts.loadCommentDraft(entryId, target?.id ?? null);
    imagePicker?.restore(imageDrafts.get(targetKey) ?? []);
    popover.setTitle(target ? t("comments.replyingTo", { name: target.authorName }) : writeTitle);
    popover.open(anchor);
    renderIdentity();
    popover.reposition();
    const { top, bottom } = popover.element.getBoundingClientRect();
    if (top < 12 || bottom > viewportHeight() - 12) {
      popover.element.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(editor.value.length, editor.value.length);
  }

  const drawer =
    section &&
    createCommentDrawer({
      rootSection: section,
      title: t("comments.title"),
      openLabel: t("comments.openDrawer"),
      backToTopLabel: t("comments.backToTop"),
      closeLabel: t("comments.closeDrawer"),
      onBeforeClose: () => popover.close({ restoreFocus: false }),
      isPopoverOpen: popover.isOpen,
    });
  navigation.bindCommentsDelegation({
    onParentLink: (id) => scrollAndHighlight(id, true),
    onNewComment: openForAnchor,
    onReply: openForAnchor,
    onToggleSort() {
      order = order === "newest" ? "oldest" : "newest";
      sort.saveCommentSortOrder(order);
      applySort();
    },
  });

  function handleHash() {
    const { hash } = window.location;
    const id = navigation.parseCommentHashId(hash);
    if (id === null && hash !== "#comments") return;
    const rect = drawer?.isOpen() ? null : section?.getBoundingClientRect();
    if (drawer && rect && (rect.top >= viewportHeight() * 0.85 || rect.bottom <= 0)) {
      if (id === null) return drawer.open();
      drawer.open(null, { focusClose: false });
      requestAnimationFrame(() => scrollAndHighlight(id, false));
    } else if (id !== null) scrollAndHighlight(id, false);
  }
  if (section) {
    section.addEventListener("click", (event) => {
      if (event.defaultPrevented) return;
      const eventTarget = event.target as HTMLElement | null;
      const triggerBtn = eventTarget?.closest?.("button.rin-comment-image-btn");
      const target = (eventTarget?.closest?.("img[data-rin-lightbox-target]") ??
        triggerBtn?.querySelector?.("img[data-rin-lightbox-target]") ??
        null) as HTMLImageElement | null;
      if (!target || !section.contains(target)) return;
      const { items, index } = collectLightboxGallery(target, "img[data-rin-lightbox-target]");
      if (items.length > 0) {
        event.preventDefault();
        openLightbox(items, index, { lang: locale });
      }
    });
  }

  handleHash();
  window.addEventListener("hashchange", handleHash);
}

export default mountCommentsIsland;
