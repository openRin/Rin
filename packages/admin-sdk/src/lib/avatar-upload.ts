import type { MediaAssetDTO } from "@openrin/contracts";
import type { RinAvatarUploadLabels } from "@openrin/ui";
import { computed } from "vue";
import { invalidateCache } from "./cache.ts";
import { apiRequest } from "./http.ts";
import { useAdminI18n } from "./i18n.ts";

export function useAvatarUpload() {
  const { t } = useAdminI18n();

  async function uploadAvatar(file: File): Promise<string> {
    const form = new FormData();
    form.append("file", file);
    const { item } = await apiRequest<{ item: MediaAssetDTO }>("/api/v1/admin/media/upload", {
      method: "POST",
      body: form,
    });
    invalidateCache("/api/v1/admin/media");
    return item.url;
  }

  const avatarLabels = computed<Partial<RinAvatarUploadLabels>>(() => ({
    chooseFile: t("adminAvatar.chooseFile"),
    downloadFromUrl: t("adminAvatar.downloadFromUrl"),
    downloading: t("adminAvatar.downloading"),
    clear: t("adminAvatar.clear"),
    dropHint: t("adminAvatar.dropHint"),
    cropTitle: t("adminAvatar.cropTitle"),
    zoom: t("adminAvatar.zoom"),
    confirmUpload: t("adminAvatar.confirmUpload"),
    uploading: t("adminAvatar.uploading"),
    cancel: t("common.cancel"),
    invalidType: t("adminAvatar.invalidType"),
    fileTooLarge: t("adminAvatar.fileTooLarge"),
    invalidUrl: t("adminAvatar.invalidUrl"),
    corsError: t("adminAvatar.corsError"),
    uploadFailed: t("adminAvatar.uploadFailed"),
    uploaded: t("adminAvatar.uploaded"),
  }));

  return { uploadAvatar, avatarLabels };
}
