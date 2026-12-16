import type { FriendDTO, SupportedLocale } from "@openrin/contracts/lite";
import { loadTranslator } from "@openrin/i18n/async";
import {
  createDialog,
  createTurnstileWidget,
  el,
  lucideSvg,
  showToast,
} from "@openrin/theme-sdk/dom";
import { Upload, X } from "lucide";

export interface FriendApplyIslandProps {
  locale: SupportedLocale;
  turnstileSiteKey?: string;
}

async function resizeAvatarToBlob(file: File, size = 256): Promise<File> {
  if (!file.type.startsWith("image/")) {
    throw new Error("INVALID_TYPE");
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("LOAD_FAILED"));
      image.src = url;
    });
    const minSide = Math.min(img.naturalWidth || size, img.naturalHeight || size);
    const sx = Math.max(0, ((img.naturalWidth || size) - minSide) / 2);
    const sy = Math.max(0, ((img.naturalHeight || size) - minSide) / 2);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", 0.9),
    );
    if (!blob) return file;
    const baseName = file.name.replace(/\.\w+$/, "") || "avatar";
    return new File([blob], `${baseName}.webp`, { type: "image/webp" });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function mountFriendApplyIsland(
  root: HTMLElement,
  props: FriendApplyIslandProps,
): Promise<void> {
  const t = await loadTranslator(props.locale);

  let submitting = false;
  let turnstileToken = "";
  let pendingAvatarFile: File | null = null;
  let stagedPreviewUrl = "";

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
  const avatarUrlInput = el("input", {
    type: "url",
    class: "rin-input",
    placeholder: t("friends.avatarUrlLabel"),
    onInput: () => {
      if (avatarUrlInput.value !== stagedPreviewUrl) {
        clearStagedAvatar();
        renderPreview();
      }
    },
  });
  const descInput = el("input", {
    class: "rin-input",
    placeholder: t("friends.descLabel"),
  });

  const fileInput = el("input", {
    type: "file",
    accept: "image/*",
    hidden: true,
    onChange: () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (file) void stageFile(file);
    },
  });

  const previewSlot = el("div", { class: "rin-avatar", dataset: { size: "lg" } });
  const clearBtn = el(
    "button",
    {
      type: "button",
      class: "rin-button",
      dataset: { variant: "ghost", size: "sm" },
      onClick: () => {
        clearStagedAvatar();
        avatarUrlInput.value = "";
        renderPreview();
      },
    },
    lucideSvg(X, 14),
    el("span", null, t("adminAvatar.clear")),
  );

  function clearStagedAvatar() {
    if (stagedPreviewUrl) {
      URL.revokeObjectURL(stagedPreviewUrl);
      stagedPreviewUrl = "";
    }
    pendingAvatarFile = null;
  }

  function renderPreview() {
    const src = stagedPreviewUrl || avatarUrlInput.value.trim();
    if (src) {
      previewSlot.replaceChildren(el("img", { src, alt: nameInput.value || "Avatar" }));
      clearBtn.hidden = false;
    } else {
      previewSlot.replaceChildren("?");
      clearBtn.hidden = true;
    }
  }
  renderPreview();

  async function stageFile(file: File) {
    try {
      const processed = await resizeAvatarToBlob(file);
      clearStagedAvatar();
      pendingAvatarFile = processed;
      stagedPreviewUrl = URL.createObjectURL(processed);
      avatarUrlInput.value = stagedPreviewUrl;
      renderPreview();
      showToast(t("friends.avatarStaged"), "info");
    } catch {
      showToast(t("adminAvatar.invalidType"), "error");
    }
  }

  const chooseBtn = el(
    "button",
    {
      type: "button",
      class: "rin-button",
      dataset: { variant: "secondary", size: "sm" },
      onClick: () => fileInput.click(),
    },
    lucideSvg(Upload, 14),
    el("span", null, t("adminAvatar.chooseFile")),
  );

  const avatarBox = el(
    "div",
    {
      class: "rin-column",
      dataset: { gap: "2" },
      onDragover: (e: DragEvent) => e.preventDefault(),
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        const file = e.dataTransfer?.files?.[0];
        if (file) void stageFile(file);
      },
    },
    el("span", { class: "rin-field-label" }, t("friends.avatarUrlLabel")),
    el(
      "div",
      { class: "rin-row", dataset: { gap: "3", align: "center" } },
      previewSlot,
      el(
        "div",
        { class: "rin-column", dataset: { gap: "2" }, style: "flex: 1; min-width: 0;" },
        avatarUrlInput,
        el(
          "div",
          { class: "rin-row", dataset: { gap: "2", align: "center" } },
          chooseBtn,
          clearBtn,
          fileInput,
        ),
      ),
    ),
  );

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
        const fileToUpload = pendingAvatarFile;
        if (!fileToUpload && !avatarUrlInput.value.trim()) {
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
                avatarUrl: avatarUrlInput.value.trim(),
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
          avatarUrlInput.value = "";
          descInput.value = "";
          clearStagedAvatar();
          renderPreview();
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
      avatarBox,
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
      clearStagedAvatar();
      renderPreview();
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
