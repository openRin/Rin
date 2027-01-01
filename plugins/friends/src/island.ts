import type { FriendDTO } from "@openrin/blog-core/contracts";
import type { SupportedLocale } from "@openrin/contracts/lite";
import { createDialog, createTurnstileWidget, el, showToast } from "@openrin/ui/dom";
import { loadFriendsPublicTranslator } from "./i18n/island-async.ts";
import { createFriendAvatarUpload } from "./island/friend-avatar-upload.ts";

export interface FriendApplyIslandProps {
  locale: SupportedLocale;
  turnstileSiteKey?: string;
}

export async function mountFriendApplyIsland(
  root: HTMLElement,
  props: FriendApplyIslandProps,
): Promise<void> {
  const t = await loadFriendsPublicTranslator(props.locale);

  let submitting = false;
  let turnstileToken = "";

  const field = (label: string, input: HTMLInputElement) =>
    el("label", { class: "rin-field" }, el("span", { class: "rin-field-label" }, label), input);

  const nameInput = el("input", {
    class: "rin-input",
    required: true,
    placeholder: t("friends.nameLabel"),
  });
  const siteUrlInput = el("input", {
    type: "url",
    class: "rin-input",
    required: true,
    autocomplete: "url",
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
  function ensureTurnstile() {
    if (!props.turnstileSiteKey) return;
    if (!turnstileHandle) {
      turnstileHandle = createTurnstileWidget(props.turnstileSiteKey, (token) => {
        turnstileToken = token;
      });
      turnstileSlot.replaceChildren(turnstileHandle.element);
    } else {
      turnstileHandle.ensureRendered?.();
    }
  }

  const actionBtn = (
    variant: "primary" | "secondary",
    label: string,
    extra: Record<string, unknown>,
  ) => el("button", { class: "rin-button", dataset: { variant, size: "sm" }, ...extra }, label);

  const submitBtn = actionBtn("primary", t("friends.submitApply"), { type: "submit" });
  const cancelBtn = actionBtn("secondary", t("common.cancel"), {
    type: "button",
    onClick: () => dialog.close(),
  });

  const form = el(
    "form",
    {
      onSubmit: async (event: Event) => {
        event.preventDefault();
        if (submitting) return;
        if (props.turnstileSiteKey && !turnstileToken) {
          turnstileHandle?.ensureRendered?.();
          showToast(t("friends.turnstileRequired"), "error");
          return;
        }
        const fileToUpload = avatarUpload.getStagedFile();
        const avatarUrl = avatarUpload.getUrl();
        if (!fileToUpload && !avatarUrl) {
          showToast(t("friends.avatarUrlLabel"), "error");
          return;
        }
        const fields = {
          name: nameInput.value.trim(),
          siteUrl: siteUrlInput.value.trim(),
          description: descInput.value.trim(),
          turnstileToken,
        };
        submitting = true;
        submitBtn.disabled = true;
        try {
          const headers: Record<string, string> = {
            "Accept-Language": props.locale,
            "X-Rin-Locale": props.locale,
          };
          let body: BodyInit;
          if (fileToUpload) {
            const fd = new FormData();
            for (const [k, v] of Object.entries(fields)) fd.append(k, v);
            fd.append("avatarFile", fileToUpload);
            body = fd;
          } else {
            headers["Content-Type"] = "application/json";
            body = JSON.stringify({ ...fields, avatarUrl });
          }
          const res = await fetch("/api/v1/friends/apply", {
            method: "POST",
            headers,
            credentials: "include",
            body,
          });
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
      el(
        "div",
        { class: "rin-grid", dataset: { cols: "2", gap: "3" } },
        field(t("friends.nameLabel"), nameInput),
        field(t("friends.siteUrlLabel"), siteUrlInput),
      ),
      avatarUpload.element,
      field(t("friends.descLabel"), descInput),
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

  const triggerBtn = actionBtn("primary", t("friends.applyToggle"), {
    type: "button",
    onClick: () => {
      dialog.open();
      ensureTurnstile();
    },
  });

  root.replaceChildren(el("span", { class: "rin-friend-apply" }, triggerBtn));
}

export default mountFriendApplyIsland;
