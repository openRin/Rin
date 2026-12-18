import type { FriendDTO } from "@openrin/blog-core/contracts";
import { loadBlogPublicTranslator } from "@openrin/blog-core/i18n/async";
import type { SupportedLocale } from "@openrin/contracts/lite";
import { createDialog, createTurnstileWidget, el, showToast } from "@openrin/ui/dom";
import { createFriendAvatarUpload } from "./island/friend-avatar-upload.ts";

export interface FriendApplyIslandProps {
  locale: SupportedLocale;
  turnstileSiteKey?: string;
}

export async function mountFriendApplyIsland(
  root: HTMLElement,
  props: FriendApplyIslandProps,
): Promise<void> {
  const t = await loadBlogPublicTranslator(props.locale);

  let submitting = false;
  let turnstileToken = "";

  const nameInput = el("input", {
    class: "rin-input",
    required: true,
    placeholder: t("friends.nameLabel"),
  });
  const siteUrlInput = el("input", {
    type: "url",
    class: "rin-input",
    required: true,
    placeholder: t("friends.siteUrlLabel"),
  });
  const descInput = el("input", {
    class: "rin-input",
    placeholder: t("friends.descLabel"),
  });

  const avatarUpload = createFriendAvatarUpload({
    t,
    getAlt: () => nameInput.value.trim(),
  });

  let turnstileHandle: ReturnType<typeof createTurnstileWidget> | null = null;
  const turnstileSlot = el("div");
  if (props.turnstileSiteKey) {
    turnstileHandle = createTurnstileWidget(props.turnstileSiteKey, (token) => {
      turnstileToken = token;
    });
    turnstileSlot.append(turnstileHandle.element);
  }

  const submitBtn = el(
    "button",
    { type: "submit", class: "rin-button", dataset: { variant: "primary", size: "sm" } },
    t("friends.submitApply"),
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
        if (submitting) return;
        if (props.turnstileSiteKey && !turnstileToken) {
          showToast(t("friends.turnstileRequired"), "error");
          return;
        }
        const fileToUpload = avatarUpload.getStagedFile();
        const avatarUrl = avatarUpload.getUrl();
        if (!fileToUpload && !avatarUrl) {
          showToast(t("friends.avatarUrlLabel"), "error");
          return;
        }
        submitting = true;
        submitBtn.disabled = true;
        try {
          let res: Response;
          if (fileToUpload) {
            const fd = new FormData();
            fd.append("name", nameInput.value.trim());
            fd.append("siteUrl", siteUrlInput.value.trim());
            fd.append("description", descInput.value.trim());
            fd.append("turnstileToken", turnstileToken);
            fd.append("avatarFile", fileToUpload);
            res = await fetch("/api/v1/friends/apply", {
              method: "POST",
              headers: { "Accept-Language": props.locale, "X-Rin-Locale": props.locale },
              credentials: "include",
              body: fd,
            });
          } else {
            res = await fetch("/api/v1/friends/apply", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Accept-Language": props.locale,
                "X-Rin-Locale": props.locale,
              },
              credentials: "include",
              body: JSON.stringify({
                name: nameInput.value.trim(),
                siteUrl: siteUrlInput.value.trim(),
                avatarUrl,
                description: descInput.value.trim(),
                turnstileToken,
              }),
            });
          }
          const data = (await res.json()) as { friend?: FriendDTO; error?: { message?: string } };
          if (!res.ok) {
            showToast(data.error?.message ?? t("common.error"), "error");
            turnstileHandle?.reset();
            return;
          }
          nameInput.value = "";
          siteUrlInput.value = "";
          descInput.value = "";
          avatarUpload.reset();
          turnstileHandle?.reset();
          dialog.close();
          showToast(
            data.friend?.status === "approved"
              ? t("friends.applyApproved")
              : t("friends.applySuccess"),
            "success",
          );
        } catch (err) {
          showToast(err instanceof Error ? err.message : t("common.error"), "error");
          turnstileHandle?.reset();
        } finally {
          submitting = false;
          submitBtn.disabled = false;
        }
      },
    },
    el(
      "div",
      { class: "rin-column", dataset: { gap: "3" } },
      el("div", { class: "rin-grid", dataset: { cols: "2", gap: "3" } }, nameInput, siteUrlInput),
      avatarUpload.element,
      descInput,
      turnstileSlot,
      el("div", { class: "rin-row", dataset: { gap: "2", justify: "end" } }, cancelBtn, submitBtn),
    ),
  );

  const dialog = createDialog({
    title: t("friends.applyTitle"),
    size: "md",
    body: form,
    onClose: () => {
      avatarUpload.reset();
    },
  });

  const triggerBtn = el(
    "button",
    {
      type: "button",
      class: "rin-button",
      dataset: { variant: "secondary", size: "sm" },
      onClick: () => dialog.open(),
    },
    t("friends.applyToggle"),
  );

  root.replaceChildren(el("span", { class: "rin-friend-apply" }, triggerBtn));
}

export default mountFriendApplyIsland;
