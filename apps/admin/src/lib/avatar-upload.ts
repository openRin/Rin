import type { RinAvatarUploadLabels } from "@openrin/ui";
import { computed } from "vue";
import { apiClient } from "./api-client.ts";
import { useAdminI18n } from "./i18n.ts";

export function useAvatarUpload() {
  const { t } = useAdminI18n();

  async function uploadAvatar(file: File): Promise<string> {
    const { item } = await apiClient.uploadMedia(file);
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
