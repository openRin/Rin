import type { CommentDTO } from "@openrin/blog-core/contracts";
import type { AuthMeResponse, SupportedLocale, UserDTO } from "@openrin/contracts/lite";
import { createDialog, createTurnstileWidget, el, lucideSvg, showToast } from "@openrin/ui/dom";
import { Send } from "lucide";
import { loadCommentsPublicTranslator } from "./i18n/island-async.ts";
import { loadGuestProfile, saveGuestProfile } from "./island/guest-profile-storage.ts";
import { appendCommentToThread, renderCommentIdentity } from "./island/island-dom.ts";
import { pruneApprovedPendingComments, savePendingComment } from "./island/pending-storage.ts";

export interface CommentsIslandProps {
  entryId: number;
  locale: SupportedLocale;
  turnstileSiteKey?: string;
}

export async function mountCommentsIsland(
  _root: HTMLElement,
  props: CommentsIslandProps,
): Promise<void> {
  const t = await loadCommentsPublicTranslator(props.locale);
  const draftKey = `rin-comment-draft-${props.entryId}`;

  const restorePendingComments = () => {
    const remaining = pruneApprovedPendingComments(props.entryId, (id) => {
      const existing = document.getElementById(`comment-${id}`);
      return Boolean(existing && existing.dataset.rinCommentPending !== "true");
    });
    for (const item of remaining) {
      appendCommentToThread(item.comment, t, item.replyToName, { pending: true, scroll: false });
    }
  };
  restorePendingComments();

  let currentUser: UserDTO | null = null;
  let authResolved = false;
  let authCheckPromise: Promise<void> | null = null;
  let dialogOpen = false;
  let openSeq = 0;
  let submitting = false;
  let replyTo: { id: number; authorName: string } | null = null;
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

  const saveProfile = () => {
    saveGuestProfile({
      guestName: nameInput.value,
      guestEmail: emailInput.value,
      guestWebsite: websiteInput.value,
    });
  };
  const guestProfile = loadGuestProfile();
  nameInput.value = guestProfile.guestName;
  emailInput.value = guestProfile.guestEmail;
  websiteInput.value = guestProfile.guestWebsite;
  const hasGlobalProfile = Boolean(
    guestProfile.guestName || guestProfile.guestEmail || guestProfile.guestWebsite,
  );

  try {
    const raw = localStorage.getItem(draftKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<string, unknown>>;
      if (typeof parsed.content === "string") contentInput.value = parsed.content;
      if (!hasGlobalProfile) {
        nameInput.value = typeof parsed.guestName === "string" ? parsed.guestName : "";
        emailInput.value = typeof parsed.guestEmail === "string" ? parsed.guestEmail : "";
        websiteInput.value = typeof parsed.guestWebsite === "string" ? parsed.guestWebsite : "";
        if (nameInput.value || emailInput.value || websiteInput.value) saveProfile();
      }
    }
  } catch {
    // Ignore corrupted draft
  }

  const saveDraft = () => {
    try {
      if (!contentInput.value) localStorage.removeItem(draftKey);
      else localStorage.setItem(draftKey, JSON.stringify({ content: contentInput.value }));
    } catch {
      // Ignore storage errors
    }
  };
  for (const input of [nameInput, emailInput, websiteInput]) {
    input.addEventListener("input", saveProfile);
  }
  contentInput.addEventListener("input", saveDraft);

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
          showToast(t("comments.turnstileRequired"), "error");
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
          contentInput.value = "";
          replyTo = null;
          turnstileToken = "";
          turnstileHandle?.reset();
          dialog.close();
          try {
            localStorage.removeItem(draftKey);
          } catch {
            // Ignore storage errors
          }
          if (data.comment?.status === "pending") {
            savePendingComment(props.entryId, data.comment, activeReply?.authorName);
            appendCommentToThread(data.comment, t, activeReply?.authorName, {
              pending: true,
              scroll: true,
            });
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

  async function openDialog(targetReply: { id: number; authorName: string } | null = null) {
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
