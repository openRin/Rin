import "@openrin/ui/styles/avatar-upload.less";
import type { loadTranslator } from "@openrin/i18n/async";
import { fetchImageFileFromUrl } from "@openrin/ui/canvas-crop";
import { el, lucideSvg, showToast } from "@openrin/ui/dom";
import { Crop, Download, Image as ImageIcon, Upload, X } from "lucide";
import type { createFriendAvatarCropper } from "./friend-avatar-cropper.ts";

type Translator = Awaited<ReturnType<typeof loadTranslator>>;

const MAX_SIZE_BYTES = 10 * 1024 * 1024;

export interface FriendAvatarUploadHandle {
  element: HTMLElement;
  getStagedFile: () => File | null;
  getUrl: () => string;
  reset: () => void;
}

export function createFriendAvatarUpload(options: {
  t: Translator;
  getAlt: () => string;
}): FriendAvatarUploadHandle {
  const { t, getAlt } = options;

  let stagedSourceFile: File | null = null;
  let stagedCroppedFile: File | null = null;
  let stagedPreviewUrl = "";
  let downloading = false;

  const urlInput = el("input", {
    type: "url",
    class: "rin-input",
    placeholder: "https://example.com/avatar.png",
    onInput: () => {
      if (stagedCroppedFile || stagedSourceFile) {
        clearStaged();
      }
      renderState();
    },
  });

  const fileInput = el("input", {
    type: "file",
    accept: "image/*",
    hidden: true,
    onChange: () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (file) void openCropperWithFile(file);
    },
  });

  const dropButton = el("button", {
    type: "button",
    class: "rin-avatar-upload-drop",
    dataset: { shape: "circle" },
    title: t("avatarPicker.dropHint"),
    onClick: () => fileInput.click(),
    onDragover: (e: DragEvent) => {
      e.preventDefault();
      dropButton.dataset.dragging = "true";
    },
    onDragleave: (e: DragEvent) => {
      e.preventDefault();
      delete dropButton.dataset.dragging;
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      delete dropButton.dataset.dragging;
      const file = e.dataTransfer?.files?.[0];
      if (file) void openCropperWithFile(file);
    },
  });

  const chooseBtn = el(
    "button",
    {
      type: "button",
      class: "rin-button",
      dataset: { variant: "secondary", size: "sm" },
      onClick: () => fileInput.click(),
    },
    lucideSvg(Upload, 14),
    el("span", null, t("avatarPicker.chooseFile")),
  );

  const importOrCropIcon = el("span", { style: "display: inline-flex;" });
  const importOrCropLabel = el("span");
  const importOrCropBtn = el(
    "button",
    {
      type: "button",
      class: "rin-button",
      dataset: { variant: "secondary", size: "sm" },
      onClick: () => {
        if (stagedSourceFile) {
          void openCropperWithFile(stagedSourceFile);
        } else {
          void importFromUrl();
        }
      },
    },
    importOrCropIcon,
    importOrCropLabel,
  );

  const clearBtn = el(
    "button",
    {
      type: "button",
      class: "rin-button",
      dataset: { variant: "ghost", size: "sm" },
      onClick: () => {
        clearStaged();
        urlInput.value = "";
        renderState();
      },
    },
    lucideSvg(X, 14),
    el("span", null, t("avatarPicker.clear")),
  );

  const stagedHint = el(
    "span",
    { class: "rin-text", dataset: { size: "xs", tone: "muted" }, hidden: true },
    t("friends.avatarStaged"),
  );

  function clearStaged() {
    if (stagedPreviewUrl) {
      URL.revokeObjectURL(stagedPreviewUrl);
      stagedPreviewUrl = "";
    }
    stagedSourceFile = null;
    stagedCroppedFile = null;
  }

  function renderState() {
    const rawUrl = urlInput.value.trim();
    const previewSrc = stagedPreviewUrl || rawUrl;
    const overlay = el(
      "span",
      { class: "rin-avatar-upload-overlay", "aria-hidden": "true" },
      lucideSvg(Upload, 16),
    );

    if (previewSrc) {
      const img = el("img", {
        src: previewSrc,
        alt: getAlt() || "Avatar",
        onError: () => {
          dropButton.replaceChildren(lucideSvg(ImageIcon, 22), overlay);
        },
      });
      dropButton.replaceChildren(img, overlay);
    } else {
      dropButton.replaceChildren(lucideSvg(ImageIcon, 22), overlay);
    }

    const isHttp = /^https?:\/\/.+/i.test(rawUrl);
    if (stagedSourceFile) {
      importOrCropBtn.hidden = false;
      importOrCropIcon.replaceChildren(lucideSvg(Crop, 14));
      importOrCropLabel.textContent = t("avatarPicker.cropCurrent");
    } else if (isHttp) {
      importOrCropBtn.hidden = false;
      importOrCropIcon.replaceChildren(lucideSvg(Download, 14));
      importOrCropLabel.textContent = downloading
        ? t("avatarPicker.downloading")
        : t("avatarPicker.downloadFromUrl");
    } else {
      importOrCropBtn.hidden = true;
    }

    importOrCropBtn.disabled = downloading;
    chooseBtn.disabled = downloading;
    clearBtn.hidden = !stagedCroppedFile && !rawUrl;
    stagedHint.hidden = !stagedCroppedFile;
  }

  type CropperHandle = ReturnType<typeof createFriendAvatarCropper>;
  let cropper: CropperHandle | null = null;
  let cropperPromise: Promise<CropperHandle> | null = null;

  async function ensureCropper(): Promise<CropperHandle> {
    if (cropper) return cropper;
    if (!cropperPromise) {
      cropperPromise = import("./friend-avatar-cropper.ts")
        .then(({ createFriendAvatarCropper: createCropper }) => {
          cropper = createCropper({
            t,
            onCropped: (source, cropped) => {
              clearStaged();
              stagedSourceFile = source;
              stagedCroppedFile = cropped;
              stagedPreviewUrl = URL.createObjectURL(cropped);
              urlInput.value = "";
              renderState();
              showToast(t("friends.avatarStaged"), "info");
            },
          });
          return cropper;
        })
        .catch((err) => {
          cropperPromise = null;
          throw err;
        });
    }
    return cropperPromise;
  }

  async function openCropperWithFile(file: File) {
    if (file.size > MAX_SIZE_BYTES) {
      showToast(t("avatarPicker.fileTooLarge"), "error");
      return;
    }
    if (file.type && !file.type.startsWith("image/")) {
      showToast(t("avatarPicker.invalidType"), "error");
      return;
    }
    if (file.type === "image/svg+xml") {
      clearStaged();
      stagedSourceFile = file;
      stagedCroppedFile = file;
      stagedPreviewUrl = URL.createObjectURL(file);
      urlInput.value = "";
      renderState();
      showToast(t("friends.avatarStaged"), "info");
      return;
    }
    const activeCropper = await ensureCropper();
    await activeCropper.openWithFile(file);
  }

  async function importFromUrl() {
    downloading = true;
    renderState();
    try {
      const file = await fetchImageFileFromUrl(urlInput.value, MAX_SIZE_BYTES);
      await openCropperWithFile(file);
    } catch (err) {
      const code = err instanceof Error ? err.message : "";
      if (code === "INVALID_URL") showToast(t("avatarPicker.invalidUrl"), "error");
      else if (code === "FILE_TOO_LARGE") showToast(t("avatarPicker.fileTooLarge"), "error");
      else showToast(t("avatarPicker.corsError"), "error");
    } finally {
      downloading = false;
      renderState();
    }
  }

  renderState();

  const element = el(
    "div",
    { class: "rin-field" },
    el("span", { class: "rin-field-label" }, t("friends.avatarUrlLabel")),
    el(
      "div",
      { class: "rin-avatar-upload" },
      dropButton,
      fileInput,
      el(
        "div",
        { class: "rin-column", dataset: { gap: "2" }, style: "flex: 1 1 14rem; min-width: 0;" },
        urlInput,
        el(
          "div",
          { class: "rin-row", dataset: { gap: "2", wrap: "true" } },
          chooseBtn,
          importOrCropBtn,
          clearBtn,
        ),
        stagedHint,
      ),
    ),
  );

  return {
    element,
    getStagedFile: () => stagedCroppedFile,
    getUrl: () => urlInput.value.trim(),
    reset: () => {
      clearStaged();
      urlInput.value = "";
      renderState();
    },
  };
}
