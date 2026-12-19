<script setup lang="ts">
import { AdminSkeleton, PluginSlot } from "@openrin/admin-ui";
import { AiTranslateDialog, MarkdownEditor } from "@openrin/blog-admin";
import { LOCALE_LABELS } from "@openrin/contracts";
import { RinBadge, RinButton, RinColumn, RinDropdownMenu, RinInput, RinRow } from "@openrin/ui";
import { ExternalLink, Languages, Lock, Save, SlidersHorizontal } from "lucide-vue-next";
import EntryLocaleTabs from "./EntryLocaleTabs.vue";
import EntrySettingsDialog from "./EntrySettingsDialog.vue";
import { mediaImagePicker } from "./media-service.ts";
import { useEntryEditor } from "./use-entry-editor.ts";

const {
  t,
  entryId,
  enabledLocales,
  activeLocale,
  slug,
  status,
  pinned,
  listed,
  coverImage,
  tagsText,
  categoryId,
  hasPassword,
  password,
  clearPassword,
  passwordHint,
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
  statusOptions,
  statusBadgeLabel,
  statusBadgeTone,
  visibilityBadgeLabel,
  visibilityBadgeTone,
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
</script>

<template>
  <div>
    <AdminSkeleton v-if="loading" variant="editor" />
    <RinColumn v-else :gap="5">
      <RinRow :gap="3" align="center" justify="between" wrap>
        <EntryLocaleTabs
          :translations="translations"
          :unused-locales="unusedLocales"
          :active-locale="activeLocale"
          @select="activeLocale = $event"
          @add="addTranslation($event)"
          @reorder="reorderTranslations"
        />

        <RinRow :gap="2" align="center" wrap>
          <RinBadge :tone="statusBadgeTone">{{ statusBadgeLabel }}</RinBadge>
          <RinBadge :tone="visibilityBadgeTone">{{ visibilityBadgeLabel }}</RinBadge>
          <RinBadge
            v-if="(hasPassword && !clearPassword) || password.length > 0"
            tone="warning"
          >
            <Lock :size="11" />
            <span>{{ t("adminEditor.passwordProtectedBadge") }}</span>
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
            }"
          />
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
          :model-value="currentTranslation.contentMd"
          @update:model-value="currentTranslation.contentMd = $event"
        />
      </template>

      <EntrySettingsDialog
        v-model:open="settingsDialogOpen"
        v-model:slug="slug"
        v-model:tags-text="tagsText"
        v-model:category-id="categoryId"
        v-model:status="status"
        v-model:cover-image="coverImage"
        v-model:pinned="pinned"
        v-model:listed="listed"
        v-model:password="password"
        v-model:clear-password="clearPassword"
        v-model:password-hint="passwordHint"
        :has-password="hasPassword"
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

      <component
        :is="mediaImagePicker"
        v-if="mediaImagePicker"
        v-model:open="imagePickerOpen"
        :images="articleImages"
        @select="handlePickedArticleImage"
      />
    </RinColumn>
  </div>
</template>
