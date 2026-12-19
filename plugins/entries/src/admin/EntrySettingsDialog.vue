<script setup lang="ts">
import { isModuleEnabled, useAdminI18n, useAvatarUpload } from "@openrin/admin-runtime";
import { PluginSlot } from "@openrin/admin-ui";
import type { EntryStatus } from "@openrin/blog-core/contracts";
import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinCheckbox,
  RinColumn,
  RinDialog,
  RinGrid,
  RinImageUpload,
  RinInput,
  RinRow,
  RinSelect,
  type RinSelectOption,
  RinTextarea,
} from "@openrin/ui";
import { Images, Lock } from "lucide-vue-next";
import EntryTagPicker from "./EntryTagPicker.vue";

const open = defineModel<boolean>("open", { default: false });
const slug = defineModel<string>("slug", { default: "" });
const tagsText = defineModel<string>("tagsText", { default: "" });
const status = defineModel<EntryStatus>("status", { default: "draft" });
const coverImage = defineModel<string>("coverImage", { default: "" });
const pinned = defineModel<boolean>("pinned", { default: false });
const listed = defineModel<boolean>("listed", { default: true });
const password = defineModel<string>("password", { default: "" });
const clearPassword = defineModel<boolean>("clearPassword", { default: false });
const passwordHint = defineModel<string>("passwordHint", { default: "" });

const props = defineProps<{
  hasPassword: boolean;
  statusOptions: readonly RinSelectOption[];
  currentTranslation: {
    locale: SupportedLocale;
    summary: string;
    aiSummary: string;
  } | null;
}>();

const emit = defineEmits<{
  extractCover: [openUrl: (url?: string) => Promise<void>];
}>();

const { t } = useAdminI18n();
const { uploadAvatar, avatarLabels } = useAvatarUpload();
</script>

<template>
  <RinDialog v-model:open="open" :title="t('adminEditor.entrySettings')" size="lg">
    <RinColumn :gap="4">
      <RinGrid :cols="2" :gap="4">
        <RinInput
          id="e-slug"
          v-model="slug"
          :label="t('adminEditor.slug')"
          :placeholder="t('adminEditor.slugPlaceholder')"
        />
        <RinSelect
          id="e-status"
          :model-value="status"
          :label="t('common.status')"
          :options="props.statusOptions"
          @update:model-value="status = $event as EntryStatus"
        />
      </RinGrid>

      <EntryTagPicker
        v-if="isModuleEnabled('tags')"
        id="e-tags"
        v-model="tagsText"
        :label="t('adminEditor.tags')"
        :placeholder="t('adminEditor.tagsPlaceholder')"
      />

      <RinImageUpload
        v-model="coverImage"
        :upload-fn="uploadAvatar"
        :aspect-ratio="16 / 9"
        :output-width="1280"
        shape="rounded"
        :label="t('adminEditor.coverImage')"
        :labels="avatarLabels"
      >
        <template #actions="{ openUrl, busy }">
          <RinButton
            type="button"
            variant="secondary"
            size="sm"
            :disabled="busy"
            @click="emit('extractCover', openUrl)"
          >
            <Images :size="14" />
            <span>{{ t("adminEditor.extractFromContent") }}</span>
          </RinButton>
        </template>
      </RinImageUpload>

      <template v-if="props.currentTranslation">
        <RinInput
          id="t-summary"
          v-model="props.currentTranslation.summary"
          :label="
            t('adminEditor.summaryLabel', {
              locale: LOCALE_LABELS[props.currentTranslation.locale],
            })
          "
        />
        <RinColumn
          v-if="isModuleEnabled('ai-summary') || Boolean(props.currentTranslation.aiSummary)"
          :gap="2"
        >
          <RinRow align="center" justify="between">
            <span class="rin-field-label">{{ t("adminEditor.aiSummary") }}</span>
            <RinButton
              v-if="props.currentTranslation.aiSummary"
              type="button"
              variant="ghost"
              size="sm"
              @click="props.currentTranslation.aiSummary = ''"
            >
              {{ t("adminEditor.clearAiSummary") }}
            </RinButton>
          </RinRow>
          <RinTextarea
            v-model="props.currentTranslation.aiSummary"
            :rows="2"
            :placeholder="t('adminEditor.aiSummaryPlaceholder')"
          />
        </RinColumn>
      </template>

      <RinRow :gap="5" align="center" wrap>
        <RinCheckbox id="e-pinned" v-model="pinned" :label="t('adminEditor.pinned')" />
        <RinCheckbox id="e-listed" v-model="listed" :label="t('adminEditor.listed')" />
      </RinRow>

      <div class="entry-password-box">
        <RinColumn :gap="3">
          <RinRow :gap="2" align="center" justify="between" wrap>
            <RinRow :gap="2" align="center">
              <Lock :size="15" class="entry-password-icon" />
              <span class="rin-text" data-size="sm" data-weight="semibold">
                {{ t("adminEditor.passwordSection") }}
              </span>
              <RinBadge v-if="props.hasPassword && !clearPassword" tone="warning">
                {{ t("adminEditor.passwordProtectedBadge") }}
              </RinBadge>
            </RinRow>
            <RinCheckbox
              v-if="props.hasPassword"
              id="e-clear-password"
              v-model="clearPassword"
              :label="t('adminEditor.passwordClear')"
            />
          </RinRow>

          <p
            v-if="props.hasPassword && clearPassword"
            class="rin-text entry-password-clear-note"
            data-size="xs"
            data-tone="muted"
          >
            {{ t("adminEditor.passwordClearNotice") }}
          </p>

          <template v-else>
            <RinInput
              id="e-password"
              v-model="password"
              type="password"
              autocomplete="new-password"
              :label="t('adminEditor.passwordLabel')"
              :placeholder="
                props.hasPassword
                  ? t('adminEditor.passwordChangePlaceholder')
                  : t('adminEditor.passwordPlaceholder')
              "
            />
            <RinInput
              v-if="props.hasPassword || password.length > 0"
              id="e-password-hint"
              v-model="passwordHint"
              :label="t('adminEditor.passwordHintLabel')"
              :placeholder="t('adminEditor.passwordHintPlaceholder')"
            />
          </template>
        </RinColumn>
      </div>

      <PluginSlot
        name="editor:meta"
        :slot-props="{ tagsText, currentTranslation: props.currentTranslation }"
      />

      <RinRow justify="end">
        <RinButton type="button" size="sm" @click="open = false">
          {{ t("common.save") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>

<style lang="less" scoped>
.entry-password-box {
  padding: 0.875rem 1rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface-muted);
}

.entry-password-icon {
  color: var(--rin-text-muted);
  flex-shrink: 0;
}

.entry-password-clear-note {
  margin: 0;
}
</style>
