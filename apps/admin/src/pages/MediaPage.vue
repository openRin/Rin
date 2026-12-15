<script setup lang="ts">
import type { MediaAssetDTO, MediaReferenceDTO } from "@openrin/contracts";
import {
  confirmDialog,
  copyToClipboard,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinEmptyState,
  RinFileUpload,
  RinGrid,
  RinRow,
  toast,
} from "@openrin/ui";
import {
  Copy,
  ExternalLink,
  FileText,
  Globe,
  Link2,
  Sparkles,
  Trash2,
  User,
} from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { isModuleEnabled } from "../lib/modules.ts";

const { t } = useAdminI18n();
const router = useRouter();
const assets = ref<MediaAssetDTO[]>([]);
const uploading = ref(false);
const cleaning = ref(false);
const filter = ref<"all" | "entry" | "branding" | "unused">("all");

const cachedMedia = apiClient.peekMedia();
if (cachedMedia) {
  assets.value = cachedMedia.items;
}

const entryAssets = computed(() =>
  assets.value.filter((item) => item.categories?.includes("entry")),
);
const brandingAssets = computed(() =>
  assets.value.filter((item) => item.categories?.includes("branding")),
);
const unusedAssets = computed(() =>
  assets.value.filter((item) => (item.referenceCount ?? 0) === 0),
);
const unusedBytes = computed(() =>
  unusedAssets.value.reduce((acc, item) => acc + item.sizeBytes, 0),
);
const filteredAssets = computed(() => {
  switch (filter.value) {
    case "entry":
      return entryAssets.value;
    case "branding":
      return brandingAssets.value;
    case "unused":
      return unusedAssets.value;
    default:
      return assets.value;
  }
});

function refIcon(kind: MediaReferenceDTO["kind"]) {
  switch (kind) {
    case "entry":
      return FileText;
    case "moment":
      return Sparkles;
    case "friend":
    case "friends_notice":
      return Link2;
    case "user_avatar":
      return User;
    default:
      return Globe;
  }
}

function formatRefLabel(refItem: MediaReferenceDTO): string {
  switch (refItem.kind) {
    case "entry":
      return t("adminMedia.refEntry", { label: refItem.label });
    case "moment":
      return t("adminMedia.refMoment", { label: refItem.label });
    case "friend":
      return t("adminMedia.refFriend", { label: refItem.label });
    case "user_avatar":
      return t("adminMedia.refUserAvatar", { label: refItem.label });
    case "site_avatar":
      return t("adminMedia.refSiteAvatar");
    case "site_favicon":
      return t("adminMedia.refSiteFavicon");
    case "site_footer":
      return t("adminMedia.refSiteFooter");
    case "friends_notice":
      return t("adminMedia.refFriendsNotice");
  }
}

function navigateToRef(refItem: MediaReferenceDTO) {
  switch (refItem.kind) {
    case "entry":
      if (refItem.id) void router.push(`/entries/${refItem.id}`);
      break;
    case "friend":
      if (isModuleEnabled("friends")) {
        void router.push({
          path: "/friends",
          ...(refItem.id ? { query: { highlight: String(refItem.id) } } : {}),
        });
      }
      break;
    case "moment":
      if (isModuleEnabled("moments")) {
        void router.push("/moments");
      }
      break;
    case "user_avatar":
      void router.push("/users");
      break;
    case "site_avatar":
    case "site_favicon":
    case "site_footer":
      void router.push("/settings");
      break;
    case "friends_notice":
      if (isModuleEnabled("friends")) {
        void router.push("/friends");
      }
      break;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function loadMedia(force = false) {
  const mediaRes = await apiClient.listMedia(force);
  assets.value = mediaRes.items;
}

onMounted(() => loadMedia());

async function handleFiles(files: File[]) {
  if (files.length === 0) return;
  uploading.value = true;
  try {
    for (const file of files) {
      await apiClient.uploadMedia(file);
    }
    await loadMedia(true);
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminMedia.uploadFailed"));
  } finally {
    uploading.value = false;
  }
}

async function copyMarkdown(asset: MediaAssetDTO) {
  await copyToClipboard(`![](${asset.url})`, {
    onSuccess: () => toast.success(t("common.copied")),
    onError: () => toast.error(t("common.copyFailed")),
  });
}

async function handleDelete(id: number) {
  const idx = assets.value.findIndex((item) => item.id === id);
  if (idx === -1) return;
  const removed = assets.value[idx];
  if (!removed) return;
  assets.value.splice(idx, 1);

  try {
    await apiClient.deleteMedia(id);
  } catch (err) {
    if (!assets.value.some((item) => item.id === removed.id)) {
      assets.value.splice(Math.min(idx, assets.value.length), 0, removed);
    }
    toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
  }
}

async function confirmDelete(asset: MediaAssetDTO) {
  const refCount = asset.referenceCount ?? 0;
  const ok = await confirmDialog({
    title: t("adminConfirm.deleteMediaTitle"),
    description:
      refCount > 0
        ? t("adminConfirm.deleteMediaInUseDesc", { key: asset.key, count: refCount })
        : t("adminConfirm.deleteMediaDesc", { key: asset.key }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    await handleDelete(asset.id);
  }
}

async function confirmCleanupUnused() {
  const count = unusedAssets.value.length;
  if (count === 0) {
    toast.info(t("adminMedia.cleanupNone"));
    return;
  }
  const sizeLabel = formatBytes(unusedBytes.value);
  const ok = await confirmDialog({
    title: t("adminConfirm.cleanupMediaTitle"),
    description: t("adminConfirm.cleanupMediaDesc", { count, size: sizeLabel }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (!ok) return;

  cleaning.value = true;
  try {
    const res = await apiClient.cleanupUnusedMedia();
    const removedIds = new Set(res.deletedIds);
    assets.value = assets.value.filter((item) => !removedIds.has(item.id));
    if (res.deletedCount > 0) {
      toast.success(
        t("adminMedia.cleanupDone", {
          count: res.deletedCount,
          size: formatBytes(res.freedBytes),
        }),
      );
    } else {
      toast.info(t("adminMedia.cleanupNone"));
    }
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
  } finally {
    cleaning.value = false;
  }
}

const toolbarMenuItems = computed<RinDropdownMenuItem[]>(() => [
  {
    id: "cleanup-unused",
    label: t("adminMedia.cleanupUnused", { count: unusedAssets.value.length }),
    icon: Trash2,
    tone: "danger",
    disabled: cleaning.value || unusedAssets.value.length === 0,
    onSelect: () => {
      void confirmCleanupUnused();
    },
  },
]);

function getMediaMenuItems(asset: MediaAssetDTO): RinDropdownMenuItem[] {
  return [
    {
      id: "open",
      label: t("common.openInNewTab"),
      icon: ExternalLink,
      onSelect: () => {
        window.open(asset.url, "_blank", "noopener,noreferrer");
      },
    },
    {
      id: "delete",
      label: t("common.delete"),
      icon: Trash2,
      tone: "danger",
      onSelect: () => {
        void confirmDelete(asset);
      },
    },
  ];
}
</script>

<template>
  <RinColumn :gap="6">
    <RinFileUpload
      variant="dropzone"
      accept="image/*"
      multiple
      :loading="uploading"
      :label="uploading ? t('adminMedia.uploading') : t('adminMedia.uploadPrompt')"
      @select="handleFiles"
    />

    <RinRow v-if="assets.length > 0" :gap="2" align="center" justify="between" wrap>
      <RinRow :gap="2" align="center" wrap>
        <RinButton
          size="sm"
          :variant="filter === 'all' ? 'primary' : 'secondary'"
          @click="filter = 'all'"
        >
          {{ t("adminMedia.filterAll", { count: assets.length }) }}
        </RinButton>
        <RinButton
          size="sm"
          :variant="filter === 'entry' ? 'primary' : 'secondary'"
          @click="filter = 'entry'"
        >
          {{ t("adminMedia.filterEntry", { count: entryAssets.length }) }}
        </RinButton>
        <RinButton
          size="sm"
          :variant="filter === 'branding' ? 'primary' : 'secondary'"
          @click="filter = 'branding'"
        >
          {{ t("adminMedia.filterBranding", { count: brandingAssets.length }) }}
        </RinButton>
        <RinButton
          size="sm"
          :variant="filter === 'unused' ? 'primary' : 'secondary'"
          @click="filter = 'unused'"
        >
          {{ t("adminMedia.filterUnused", { count: unusedAssets.length }) }}
        </RinButton>
      </RinRow>

      <RinDropdownMenu :items="toolbarMenuItems" :aria-label="t('common.moreActions')" />
    </RinRow>

    <RinEmptyState
      v-if="filteredAssets.length === 0"
      :title="
        filter === 'unused' && assets.length > 0
          ? t('adminMedia.emptyUnused')
          : assets.length > 0
            ? t('adminMedia.emptyFiltered')
            : t('adminMedia.empty')
      "
    />

    <RinGrid v-else :cols="3" :gap="4">
      <RinCard v-for="asset in filteredAssets" :key="asset.id" variant="elevated" padding="sm">
        <RinColumn :gap="3">
          <img :src="asset.url" :alt="asset.key" class="admin-media-thumb" loading="lazy" />
          <RinRow :gap="2" align="center" justify="between" wrap>
            <RinRow :gap="1" align="center" wrap>
              <RinBadge tone="muted">{{ asset.storageBackend.toUpperCase() }}</RinBadge>
              <RinBadge :tone="(asset.referenceCount ?? 0) > 0 ? 'success' : 'warning'">
                {{
                  (asset.referenceCount ?? 0) > 0
                    ? t("adminMedia.usedCount", { count: asset.referenceCount ?? 0 })
                    : t("adminMedia.unused")
                }}
              </RinBadge>
              <span class="rin-text" data-size="xs" data-tone="muted">{{ formatBytes(asset.sizeBytes) }}</span>
            </RinRow>
            <RinRow :gap="1" align="center">
              <RinButton variant="ghost" size="sm" :title="t('adminMedia.copyMarkdown')" @click="copyMarkdown(asset)">
                <Copy :size="14" />
              </RinButton>
              <RinDropdownMenu :items="getMediaMenuItems(asset)" :aria-label="t('common.moreActions')" />
            </RinRow>
          </RinRow>
          <RinRow v-if="(asset.references?.length ?? 0) > 0" :gap="1" align="center" wrap>
            <button
              v-for="(refItem, idx) in asset.references"
              :key="`${asset.id}-${refItem.kind}-${refItem.id ?? idx}`"
              type="button"
              class="admin-media-ref-tag"
              :data-kind="refItem.kind"
              :title="formatRefLabel(refItem)"
              @click="navigateToRef(refItem)"
            >
              <component :is="refIcon(refItem.kind)" :size="12" />
              <span>{{ formatRefLabel(refItem) }}</span>
            </button>
          </RinRow>
        </RinColumn>
      </RinCard>
    </RinGrid>
  </RinColumn>
</template>
