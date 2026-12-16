<script setup lang="ts">
import {
  type EntryStatus,
  type EntryType,
  LOCALE_LABELS,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  type UpsertTranslationInput,
} from "@openrin/contracts";
import { buildLocalizedPath } from "@openrin/i18n";
import type { CompiledMarkdownResult } from "@openrin/markdown/browser";
import { extractImagesFromMarkdown } from "@openrin/markdown/edge";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinInput,
  RinRow,
  type RinSelectOption,
  toast,
} from "@openrin/ui";
import {
  ExternalLink,
  GripVertical,
  Languages,
  Plus,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "lucide-vue-next";
import { computed, onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import AdminSkeleton from "../components/AdminSkeleton.vue";
import AiTranslateDialog, {
  type ExistingTargetContent,
  type TranslateApplyPayload,
} from "../components/AiTranslateDialog.vue";
import ArticleImagePickerDialog from "../components/ArticleImagePickerDialog.vue";
import EntrySettingsDialog from "../components/EntrySettingsDialog.vue";
import MarkdownEditor from "../components/MarkdownEditor.vue";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { compileMarkdownInBrowser } from "../lib/markdown-renderer.ts";
import { isModuleEnabled } from "../lib/modules.ts";
import {
  checkStaleRenders,
  isTranslationVersionOutdated,
  RENDER_VERSION,
} from "../lib/render-version.ts";
import { toastApiError } from "../lib/ui-utils.ts";

interface EditableTranslation {
  locale: SupportedLocale;
  title: string;
  summary: string;
  aiSummary: string;
  contentMd: string;
  cachedRenderVersion: number;
  compiled: CompiledMarkdownResult | null;
}

const route = useRoute();
const router = useRouter();
const { t } = useAdminI18n();

const entryId = computed(() => {
  const raw = route.params.id;
  if (!raw) return null;
  const num = Number.parseInt(String(raw), 10);
  return Number.isFinite(num) ? num : null;
});

const enabledLocales = ref<SupportedLocale[]>([...SUPPORTED_LOCALES]);
const defaultLocale = ref<SupportedLocale>("zh-CN");
const activeLocale = ref<SupportedLocale>("zh-CN");

const slug = ref("");
const type = ref<EntryType>(route.query.type === "page" ? "page" : "post");
const status = ref<EntryStatus>("draft");
const pinned = ref(false);
const listed = ref(true);
const coverImage = ref("");
const tagsText = ref("");

const translations = reactive<EditableTranslation[]>([]);
const loading = ref(true);
const draggingLocale = ref<SupportedLocale | null>(null);
const dragOverLocale = ref<SupportedLocale | null>(null);

function handleLocaleDragStart(loc: SupportedLocale) {
  draggingLocale.value = loc;
}

function handleLocaleDragOver(loc: SupportedLocale) {
  if (draggingLocale.value && draggingLocale.value !== loc) {
    dragOverLocale.value = loc;
  }
}

function handleLocaleDrop(targetLoc: SupportedLocale) {
  const fromLoc = draggingLocale.value;
  draggingLocale.value = null;
  dragOverLocale.value = null;
  if (!fromLoc || fromLoc === targetLoc) return;
  const fromIdx = translations.findIndex((tr) => tr.locale === fromLoc);
  const toIdx = translations.findIndex((tr) => tr.locale === targetLoc);
  if (fromIdx < 0 || toIdx < 0) return;
  const [moved] = translations.splice(fromIdx, 1);
  if (moved) {
    translations.splice(toIdx, 0, moved);
  }
}

function handleLocaleDragEnd() {
  draggingLocale.value = null;
  dragOverLocale.value = null;
}
const saving = ref(false);
const aiGenerating = ref(false);
const settingsDialogOpen = ref(false);
const translateDialogOpen = ref(false);
const imagePickerOpen = ref(false);
let pendingCoverUrlHandler: ((url: string) => Promise<void>) | null = null;

const currentTranslation = computed(() =>
  translations.find((tr) => tr.locale === activeLocale.value),
);

const unusedLocales = computed(() =>
  enabledLocales.value.filter((loc) => !translations.some((tr) => tr.locale === loc)),
);

const canTranslate = computed(() => enabledLocales.value.some((loc) => loc !== activeLocale.value));

const existingTranslateTargets = computed<Partial<Record<SupportedLocale, ExistingTargetContent>>>(
  () => {
    const map: Partial<Record<SupportedLocale, ExistingTargetContent>> = {};
    for (const tr of translations) {
      map[tr.locale] = {
        title: tr.title,
        summary: tr.summary,
        aiSummary: tr.aiSummary,
        contentMd: tr.contentMd,
      };
    }
    return map;
  },
);

const articleImages = computed(() => {
  const seen = new Set<string>();
  const all: string[] = [];
  const activeMd = currentTranslation.value?.contentMd ?? "";
  for (const url of extractImagesFromMarkdown(activeMd)) {
    if (!seen.has(url)) {
      seen.add(url);
      all.push(url);
    }
  }
  for (const tr of translations) {
    if (tr.locale === activeLocale.value) continue;
    for (const url of extractImagesFromMarkdown(tr.contentMd)) {
      if (!seen.has(url)) {
        seen.add(url);
        all.push(url);
      }
    }
  }
  return all;
});

const typeOptions = computed<RinSelectOption[]>(() => [
  { value: "post", label: t("adminEditor.typePost") },
  { value: "page", label: t("adminEditor.typePage") },
]);

const statusOptions = computed<RinSelectOption[]>(() => [
  { value: "draft", label: t("adminEntries.statusDraft") },
  { value: "published", label: t("adminEntries.statusPublished") },
  { value: "archived", label: t("adminEntries.statusArchived") },
]);

const statusBadgeLabel = computed(() => {
  switch (status.value) {
    case "published":
      return t("adminEntries.statusPublished");
    case "archived":
      return t("adminEntries.statusArchived");
    default:
      return t("adminEntries.statusDraft");
  }
});

const statusBadgeTone = computed<"success" | "warning" | "muted">(() => {
  switch (status.value) {
    case "published":
      return "success";
    case "draft":
      return "warning";
    default:
      return "muted";
  }
});

const visibilityBadgeLabel = computed(() => {
  if (status.value !== "published") {
    return t("adminEntries.visibilityPrivate");
  }
  return listed.value ? t("adminEntries.visibilityPublic") : t("adminEntries.visibilityUnlisted");
});

const visibilityBadgeTone = computed<"default" | "warning" | "muted">(() => {
  if (status.value !== "published") {
    return "muted";
  }
  return listed.value ? "default" : "warning";
});

const publicEntryHref = computed(() => {
  const cleanSlug = slug.value.trim();
  if (!entryId.value || status.value !== "published" || !cleanSlug) {
    return null;
  }
  const basePath = type.value === "page" ? `/${cleanSlug}` : `/post/${cleanSlug}`;
  return buildLocalizedPath(basePath, activeLocale.value, defaultLocale.value);
});

onMounted(async () => {
  try {
    const bootstrap = await apiClient.getSiteBootstrap();
    enabledLocales.value = bootstrap.site.i18n.enabledLocales;
    defaultLocale.value = bootstrap.site.i18n.defaultLocale;

    if (entryId.value) {
      const detail = await apiClient.getAdminEntry(entryId.value);
      slug.value = detail.slug;
      type.value = detail.type;
      status.value = detail.status;
      pinned.value = detail.pinned;
      listed.value = detail.listed;
      coverImage.value = detail.coverImage ?? "";
      tagsText.value = detail.tagSlugs.join(", ");

      for (const tr of detail.translations) {
        translations.push({
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          aiSummary: tr.aiSummary ?? "",
          contentMd: tr.contentMd,
          cachedRenderVersion: tr.renderVersion,
          compiled: null,
        });
      }
      if (translations[0]) {
        activeLocale.value = translations[0].locale;
      }
    } else {
      const def = bootstrap.site.i18n.defaultLocale;
      activeLocale.value = def;
      translations.push({
        locale: def,
        title: "",
        summary: "",
        aiSummary: "",
        contentMd: "",
        cachedRenderVersion: RENDER_VERSION,
        compiled: null,
      });
    }
  } catch (err) {
    toastApiError(err, t("adminEditor.loadFailed"));
  } finally {
    loading.value = false;
  }
});

function addTranslation(loc: SupportedLocale, activate = true) {
  if (!translations.some((tr) => tr.locale === loc)) {
    translations.push({
      locale: loc,
      title: "",
      summary: "",
      aiSummary: "",
      contentMd: "",
      cachedRenderVersion: RENDER_VERSION,
      compiled: null,
    });
  }
  if (activate) {
    activeLocale.value = loc;
  }
}

function removeTranslation(loc: SupportedLocale) {
  if (translations.length <= 1) return;
  const idx = translations.findIndex((tr) => tr.locale === loc);
  if (idx !== -1) {
    translations.splice(idx, 1);
    activeLocale.value = translations[0]!.locale;
  }
}

function handleCompiled(result: CompiledMarkdownResult) {
  if (currentTranslation.value) {
    currentTranslation.value.compiled = result;
  }
}

async function handleSave(targetStatus?: EntryStatus) {
  if (saving.value) return;
  if (targetStatus) {
    status.value = targetStatus;
  }

  saving.value = true;

  try {
    const compiledTranslations: UpsertTranslationInput[] = [];
    for (const tr of translations) {
      const compiled = tr.compiled ?? (await compileMarkdownInBrowser(tr.contentMd));
      compiledTranslations.push({
        locale: tr.locale,
        title: tr.title || slug.value,
        summary: tr.summary,
        aiSummary: tr.aiSummary.trim() || null,
        contentMd: tr.contentMd,
        renderedHtml: compiled.renderedHtml,
        toc: compiled.toc,
        features: compiled.features,
        renderVersion: compiled.renderVersion,
        renderMode: compiled.renderMode,
      });
    }

    const payload = {
      slug: slug.value.trim(),
      type: type.value,
      status: status.value,
      pinned: pinned.value,
      listed: listed.value,
      coverImage: coverImage.value.trim() || null,
      tagSlugs: tagsText.value
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
      translations: compiledTranslations,
    };

    if (entryId.value) {
      const updated = await apiClient.updateEntry(entryId.value, payload);
      slug.value = updated.slug;
      for (const tr of translations) {
        tr.cachedRenderVersion = RENDER_VERSION;
      }
      void checkStaleRenders({ force: true });
      toast.success(t("adminEditor.savedRendered"));
    } else {
      const created = await apiClient.createEntry(payload);
      slug.value = created.slug;
      for (const tr of translations) {
        tr.cachedRenderVersion = RENDER_VERSION;
      }
      void checkStaleRenders({ force: true });
      await router.replace(`/entries/${created.id}`);
      toast.success(t("adminEditor.createdNotice"));
    }
  } catch (err) {
    toastApiError(err, t("adminEditor.saveFailed"));
  } finally {
    saving.value = false;
  }
}

async function generateAiSummary() {
  if (!entryId.value || !currentTranslation.value) return;
  aiGenerating.value = true;
  try {
    const res = await apiClient.generateAiSummary(entryId.value, currentTranslation.value.locale, {
      title: currentTranslation.value.title,
      contentMd: currentTranslation.value.contentMd,
    });
    if (res.queued) {
      toast.info(t("adminEditor.aiQueued"));
    } else if (res.ok && res.aiSummary) {
      currentTranslation.value.aiSummary = res.aiSummary;
      toast.success(t("adminEditor.aiGenerated"));
    } else {
      toast.error(res.reason ?? t("adminEditor.aiFailed"));
    }
  } catch (err) {
    toastApiError(err, t("adminEditor.aiFailed"));
  } finally {
    aiGenerating.value = false;
  }
}

function openTranslateDialog() {
  const src = currentTranslation.value;
  if (!src) return;
  if (!src.title.trim() && !src.contentMd.trim()) {
    toast.error(t("adminEditor.translateEmpty"));
    return;
  }
  translateDialogOpen.value = true;
}

function applyTranslatedTarget(payload: TranslateApplyPayload) {
  addTranslation(payload.locale, false);
  const dest = translations.find((tr) => tr.locale === payload.locale);
  if (!dest) return;
  if (payload.title !== undefined) dest.title = payload.title;
  if (payload.summary !== undefined) dest.summary = payload.summary;
  if (payload.aiSummary !== undefined) dest.aiSummary = payload.aiSummary;
  dest.contentMd = payload.contentMd;
  dest.compiled = null;
}

function openArticleImagePicker(openUrlFn: (url?: string) => Promise<void>) {
  pendingCoverUrlHandler = openUrlFn;
  imagePickerOpen.value = true;
}

function handlePickedArticleImage(url: string) {
  if (pendingCoverUrlHandler) {
    void pendingCoverUrlHandler(url);
  }
}

async function confirmRemoveActiveTranslation() {
  const loc = activeLocale.value;
  const ok = await confirmDialog({
    title: t("adminConfirm.removeLocaleTitle"),
    description: t("adminConfirm.removeLocaleDesc", { locale: LOCALE_LABELS[loc] }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    removeTranslation(loc);
  }
}

async function confirmDeleteCurrentEntry() {
  if (!entryId.value) return;
  const title =
    currentTranslation.value?.title || translations[0]?.title || slug.value || `#${entryId.value}`;
  const ok = await confirmDialog({
    title: t("adminConfirm.deleteEntryTitle"),
    description: t("adminConfirm.deleteEntryDesc", { title }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (!ok) return;
  try {
    await apiClient.deleteEntry(entryId.value);
    await router.replace(type.value === "page" ? "/pages" : "/entries");
  } catch (err) {
    toastApiError(err, t("common.error"));
  }
}

const editorMoreMenuItems = computed<RinDropdownMenuItem[]>(() => {
  const menu: RinDropdownMenuItem[] = [];
  if (translations.length > 1) {
    menu.push({
      id: "remove-locale",
      label: t("adminConfirm.removeCurrentLocale", { locale: LOCALE_LABELS[activeLocale.value] }),
      icon: Trash2,
      tone: "danger",
      onSelect: () => {
        void confirmRemoveActiveTranslation();
      },
    });
  }
  if (entryId.value) {
    menu.push({
      id: "delete-entry",
      label: t("common.delete"),
      icon: Trash2,
      tone: "danger",
      separatorBefore: menu.length > 0,
      onSelect: () => {
        void confirmDeleteCurrentEntry();
      },
    });
  }
  return menu;
});
</script>

<template>
  <div>
    <AdminSkeleton v-if="loading" variant="editor" />
    <RinColumn v-else :gap="5">
      <RinRow :gap="3" align="center" justify="between" wrap>
        <RinRow :gap="2" align="center" wrap>
          <button
            v-for="(tr, idx) in translations"
            :key="tr.locale"
            type="button"
            draggable="true"
            class="admin-locale-tab"
            :data-active="tr.locale === activeLocale ? 'true' : undefined"
            :data-drag-over="dragOverLocale === tr.locale ? 'true' : undefined"
            @click="activeLocale = tr.locale"
            @dragstart="handleLocaleDragStart(tr.locale)"
            @dragover.prevent="handleLocaleDragOver(tr.locale)"
            @drop.prevent="handleLocaleDrop(tr.locale)"
            @dragend="handleLocaleDragEnd"
          >
            <GripVertical :size="12" style="opacity: 0.45; cursor: grab;" />
            <span>{{ LOCALE_LABELS[tr.locale] }}</span>
            <span v-if="idx === 0 && translations.length > 1" class="admin-locale-primary">★</span>
          </button>

          <button
            v-for="loc in unusedLocales"
            :key="loc"
            type="button"
            class="admin-locale-tab"
            style="border-style: dashed;"
            @click="addTranslation(loc)"
          >
            <Plus :size="12" />
            <span>{{ LOCALE_LABELS[loc] }}</span>
          </button>
        </RinRow>

        <RinRow :gap="2" align="center" wrap>
          <RinBadge :tone="statusBadgeTone">{{ statusBadgeLabel }}</RinBadge>
          <RinBadge :tone="visibilityBadgeTone">{{ visibilityBadgeLabel }}</RinBadge>
          <RinBadge
            v-if="entryId && currentTranslation && isTranslationVersionOutdated(currentTranslation.cachedRenderVersion)"
            tone="warning"
            :title="t('adminEntries.renderVersionHint', { current: currentTranslation.cachedRenderVersion, latest: RENDER_VERSION })"
          >
            v{{ currentTranslation.cachedRenderVersion }} → v{{ RENDER_VERSION }}
          </RinBadge>
          <RinButton
            v-if="publicEntryHref"
            as="a"
            :href="publicEntryHref"
            target="_blank"
            rel="noopener noreferrer"
            variant="secondary"
            size="sm"
            :title="publicEntryHref"
          >
            <ExternalLink :size="14" />
            <span>{{ t("adminEditor.viewEntry") }}</span>
          </RinButton>
          <RinButton variant="secondary" size="sm" @click="settingsDialogOpen = true">
            <SlidersHorizontal :size="14" />
            <span>{{ t("adminEditor.entrySettings") }}</span>
          </RinButton>
          <RinButton
            v-if="canTranslate"
            variant="secondary"
            size="sm"
            :disabled="saving"
            @click="openTranslateDialog"
          >
            <Languages :size="14" />
            <span>{{ t("adminEditor.aiTranslate") }}</span>
          </RinButton>
          <RinButton
            v-if="entryId && isModuleEnabled('ai-summary')"
            variant="secondary"
            size="sm"
            :disabled="aiGenerating"
            @click="generateAiSummary"
          >
            <Sparkles :size="14" />
            <span>{{ aiGenerating ? t("adminEditor.summarizing") : t("adminEditor.aiSummary") }}</span>
          </RinButton>
          <RinButton variant="secondary" size="sm" :disabled="saving" @click="handleSave()">
            <Save :size="14" />
            <span>{{ t("common.save") }}</span>
          </RinButton>
          <RinButton size="sm" :disabled="saving" @click="handleSave('published')">
            {{ t("adminEditor.publish") }}
          </RinButton>
          <RinDropdownMenu
            v-if="editorMoreMenuItems.length > 0"
            :items="editorMoreMenuItems"
            :aria-label="t('common.moreActions')"
          />
        </RinRow>
      </RinRow>

      <template v-if="currentTranslation">
        <RinInput
          id="t-title"
          v-model="currentTranslation.title"
          :placeholder="t('adminEditor.titleLabel', { locale: LOCALE_LABELS[currentTranslation.locale] })"
          required
        />

        <MarkdownEditor
          :key="currentTranslation.locale"
          v-model="currentTranslation.contentMd"
          @compiled="handleCompiled"
        />
      </template>

      <EntrySettingsDialog
        v-model:open="settingsDialogOpen"
        v-model:slug="slug"
        v-model:tags-text="tagsText"
        v-model:type="type"
        v-model:status="status"
        v-model:cover-image="coverImage"
        v-model:pinned="pinned"
        v-model:listed="listed"
        :type-options="typeOptions"
        :status-options="statusOptions"
        :current-translation="currentTranslation ?? null"
        @extract-cover="openArticleImagePicker"
      />

      <AiTranslateDialog
        v-if="currentTranslation"
        v-model:open="translateDialogOpen"
        kind="entry"
        :source-locale="currentTranslation.locale"
        :source-title="currentTranslation.title"
        :source-summary="currentTranslation.summary"
        :source-ai-summary="currentTranslation.aiSummary"
        :source-content-md="currentTranslation.contentMd"
        :enabled-locales="enabledLocales"
        :existing-targets="existingTranslateTargets"
        @apply="applyTranslatedTarget"
      />

      <ArticleImagePickerDialog
        v-model:open="imagePickerOpen"
        :images="articleImages"
        @select="handlePickedArticleImage"
      />
    </RinColumn>
  </div>
</template>
