<script setup lang="ts">
import { mutateJson, useTopbarPublicLink } from "@openrin/admin-runtime";
import { AdminSkeleton, PluginSlot } from "@openrin/admin-ui";
import { AiTranslateDialog, type EmbedPreviewFetcher, MarkdownEditor } from "@openrin/blog-admin";
import type { EntryType } from "@openrin/blog-core/contracts";
import { LOCALE_LABELS } from "@openrin/contracts";
import { RinButton, RinColumn, RinDropdownMenu, RinInput, RinRow, RinSegmented } from "@openrin/ui";
import { Languages, Save, SlidersHorizontal } from "lucide-vue-next";
import { defineAsyncComponent } from "vue";
import EntryLocaleTabs from "./EntryLocaleTabs.vue";
import EntryStatusChips from "./EntryStatusChips.vue";
import { mediaImagePicker } from "./media-service.ts";
import { useEntryEditor } from "./use-entry-editor.ts";

const EntrySettingsDialog = defineAsyncComponent(() => import("./EntrySettingsDialog.vue"));

const fetchEntryEmbedPreviews: EmbedPreviewFetcher = (payload) =>
  mutateJson("POST", "/api/v1/admin/entries/embeds/preview", payload);

const {
  t,
  entryId,
  enabledLocales,
  activeLocale,
  slug,
  type,
  status,
  pinned,
  listed,
  allowRawHtml,
  isAdminUser,
  coverImage,
  autoCoverFromContent,
  publishedAt,
  tagsText,
  categoryId,
  hasPassword,
  password,
  clearPassword,
  passwordHint,
  pluginMeta,
  setPluginMeta,
  translations,
  loading,
  saving,
  aiGenerating,
  settingsDialogOpen,
  translateDialogOpen,
  imagePickerOpen,
  currentTranslation,
  unusedLocales,
  canTranslate,
  existingTranslateTargets,
  articleImages,
  typeOptions,
  statusOptions,
  entryPathPreview,
  statusBadgeLabel,
  visibilityBadgeLabel,
  publicEntryHref,
  editorMoreMenuItems,
  addTranslation,
  reorderTranslations,
  reloadEntry,
  handleSave,
  generateAiSummary,
  openTranslateDialog,
  applyTranslatedTarget,
  openArticleImagePicker,
  handlePickedArticleImage,
} = useEntryEditor();

useTopbarPublicLink(() =>
  publicEntryHref.value
    ? {
        href: publicEntryHref.value,
        label: t("adminEditor.viewEntry"),
        title: publicEntryHref.value,
        icon: "external-link",
      }
    : null,
);
</script>

<template>
  <div>
    <AdminSkeleton v-if="loading" variant="editor" />
    <RinColumn v-else :gap="5">
      <RinRow :gap="3" align="center" justify="between" wrap>
        <RinRow :gap="2" align="center" wrap>
          <EntryLocaleTabs
            :translations="translations"
            :unused-locales="unusedLocales"
            :active-locale="activeLocale"
            @select="activeLocale = $event"
            @add="addTranslation($event)"
            @reorder="reorderTranslations"
          />
          <RinSegmented
            role="group"
            :aria-label="t('adminEditor.typeLabel')"
            :model-value="type"
            :options="typeOptions"
            @update:model-value="type = $event as EntryType"
          />
        </RinRow>

        <RinRow :gap="2" align="center" wrap>
          <EntryStatusChips
            :status="status"
            :listed="listed"
            :status-label="statusBadgeLabel"
            :visibility-label="visibilityBadgeLabel"
            :is-protected="(hasPassword && !clearPassword) || password.length > 0"
            :protected-label="t('adminEditor.passwordProtectedBadge')"
            :is-raw-html="allowRawHtml"
            :raw-html-label="t('adminEditor.rawHtmlBadge')"
          />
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
          <PluginSlot
            name="editor:actions"
            :slot-props="{
              entryId,
              aiGenerating,
              onGenerateAiSummary: generateAiSummary,
            }"
          />
          <PluginSlot
            name="editor:header-actions"
            :slot-props="{
              entryId,
              locale: activeLocale,
              reloadEntry,
              currentTitle: currentTranslation?.title ?? '',
              currentSummary: currentTranslation?.summary ?? '',
              currentContentMd: currentTranslation?.contentMd ?? '',
              pluginMeta,
              setPluginMeta,
            }"
          />
          <RinButton
            v-if="status === 'published'"
            size="sm"
            :disabled="saving"
            @click="handleSave()"
          >
            <Save :size="14" />
            <span>{{ t("common.save") }}</span>
          </RinButton>
          <template v-else>
            <RinButton variant="secondary" size="sm" :disabled="saving" @click="handleSave()">
              <Save :size="14" />
              <span>{{ status === "draft" ? t("adminEditor.saveDraft") : t("common.save") }}</span>
            </RinButton>
            <RinButton size="sm" :disabled="saving" @click="handleSave('published')">
              {{ t("adminEditor.publish") }}
            </RinButton>
          </template>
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
          :aria-label="t('adminEditor.titleLabel', { locale: LOCALE_LABELS[currentTranslation.locale] })"
          required
        />

        <MarkdownEditor
          :key="currentTranslation.locale"
          :model-value="currentTranslation.contentMd"
          :entry-slug="slug"
          :entry-id="entryId"
          :locale="activeLocale"
          :allow-raw-html="allowRawHtml"
          :raw-html-preview-notice="t('adminEditor.rawHtmlPreviewNotice')"
          :raw-html-title="t('adminEditor.rawHtmlBadge')"
          :embed-preview-fetcher="fetchEntryEmbedPreviews"
          @update:model-value="currentTranslation.contentMd = $event"
        />
      </template>

      <EntrySettingsDialog
        v-if="settingsDialogOpen"
        v-model:open="settingsDialogOpen"
        v-model:slug="slug"
        v-model:type="type"
        v-model:tags-text="tagsText"
        v-model:category-id="categoryId"
        v-model:status="status"
        v-model:cover-image="coverImage"
        v-model:published-at="publishedAt"
        v-model:pinned="pinned"
        v-model:listed="listed"
        v-model:allow-raw-html="allowRawHtml"
        v-model:password="password"
        v-model:clear-password="clearPassword"
        v-model:password-hint="passwordHint"
        :has-password="hasPassword"
        :can-allow-raw-html="isAdminUser"
        :auto-cover-from-content="autoCoverFromContent"
        :type-options="typeOptions"
        :status-options="statusOptions"
        :path-preview="entryPathPreview"
        :entry-id="entryId"
        :plugin-meta="pluginMeta"
        :set-plugin-meta="setPluginMeta"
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

      <component
        :is="mediaImagePicker"
        v-if="mediaImagePicker && imagePickerOpen"
        v-model:open="imagePickerOpen"
        :images="articleImages"
        @select="handlePickedArticleImage"
      />
    </RinColumn>
  </div>
</template>
