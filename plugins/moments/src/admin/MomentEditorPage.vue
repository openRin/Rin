<script setup lang="ts">
import { useTopbarPublicLink } from "@openrin/admin-runtime";
import { AdminSkeleton } from "@openrin/admin-ui";
import { AiTranslateDialog, MarkdownEditor } from "@openrin/blog-admin";
import { LOCALE_LABELS } from "@openrin/contracts";
import { RinButton, RinColumn, RinDropdownMenu, RinRow } from "@openrin/ui";
import { ArrowLeft, Languages, Plus, Send } from "lucide-vue-next";
import { useMomentEditor } from "./use-moment-editor.ts";

const {
  t,
  router,
  momentId,
  loading,
  saving,
  translateDialogOpen,
  enabledLocales,
  activeLocale,
  drafts,
  currentDraft,
  unusedLocales,
  canTranslate,
  existingTranslateTargets,
  addDraftLocale,
  openTranslateDialog,
  applyTranslatedMoment,
  moreMenuItems,
  submit,
} = useMomentEditor();

useTopbarPublicLink(() => ({
  href: "/moments",
  label: t("adminMoments.visitPage"),
  title: t("adminMoments.visitPage"),
  icon: "external-link",
}));
</script>

<template>
  <div>
    <AdminSkeleton v-if="loading" variant="editor" />
    <RinColumn v-else :gap="5">
      <RinRow :gap="3" align="center" justify="between" wrap>
        <RinRow :gap="2" align="center" wrap>
          <button
            v-for="draft in drafts"
            :key="draft.locale"
            type="button"
            class="admin-locale-tab"
            :data-active="draft.locale === activeLocale ? 'true' : undefined"
            @click="activeLocale = draft.locale"
          >
            <span>{{ LOCALE_LABELS[draft.locale] }}</span>
          </button>

          <button
            v-for="loc in unusedLocales"
            :key="loc"
            type="button"
            class="admin-locale-tab"
            style="border-style: dashed;"
            @click="addDraftLocale(loc)"
          >
            <Plus :size="12" />
            <span>{{ LOCALE_LABELS[loc] }}</span>
          </button>
        </RinRow>

        <RinRow :gap="2" align="center" wrap>
          <RinButton variant="secondary" size="sm" :disabled="saving" @click="void router.push('/moments')">
            <ArrowLeft :size="14" />
            <span>{{ t("common.cancel") }}</span>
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
          <RinButton size="sm" :disabled="saving" @click="void submit()">
            <Send :size="14" />
            <span>{{ momentId ? t("adminMoments.update") : t("adminMoments.publish") }}</span>
          </RinButton>
          <RinDropdownMenu
            v-if="moreMenuItems.length > 0"
            :items="moreMenuItems"
            :aria-label="t('common.moreActions')"
          />
        </RinRow>
      </RinRow>

      <MarkdownEditor
        v-if="currentDraft"
        :key="currentDraft.locale"
        :model-value="currentDraft.contentMd"
        :placeholder="t('adminMoments.placeholder')"
        @update:model-value="currentDraft.contentMd = $event"
      />

      <AiTranslateDialog
        v-if="currentDraft"
        v-model:open="translateDialogOpen"
        kind="moment"
        :source-locale="currentDraft.locale"
        :source-content-md="currentDraft.contentMd"
        :enabled-locales="enabledLocales"
        :existing-targets="existingTranslateTargets"
        @apply="applyTranslatedMoment"
      />
    </RinColumn>
  </div>
</template>
