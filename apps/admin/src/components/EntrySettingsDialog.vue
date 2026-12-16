<script setup lang="ts">
import {
  type EntryStatus,
  type EntryType,
  LOCALE_LABELS,
  type SupportedLocale,
} from "@openrin/contracts";
import {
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
import { Images } from "lucide-vue-next";
import { useAvatarUpload } from "../lib/avatar-upload.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { isModuleEnabled } from "../lib/modules.ts";
import PluginSlot from "./PluginSlot.vue";

const open = defineModel<boolean>("open", { default: false });
const slug = defineModel<string>("slug", { default: "" });
const tagsText = defineModel<string>("tagsText", { default: "" });
const type = defineModel<EntryType>("type", { default: "post" });
const status = defineModel<EntryStatus>("status", { default: "draft" });
const coverImage = defineModel<string>("coverImage", { default: "" });
const pinned = defineModel<boolean>("pinned", { default: false });
const listed = defineModel<boolean>("listed", { default: true });

const props = defineProps<{
  typeOptions: readonly RinSelectOption[];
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
        <RinInput
          v-if="isModuleEnabled('tags')"
          id="e-tags"
          v-model="tagsText"
          :label="t('adminEditor.tags')"
          :placeholder="t('adminEditor.tagsPlaceholder')"
        />
        <RinSelect
          id="e-type"
          :model-value="type"
          :label="t('common.type')"
          :options="props.typeOptions"
          @update:model-value="type = $event as EntryType"
        />
        <RinSelect
          id="e-status"
          :model-value="status"
          :label="t('common.status')"
          :options="props.statusOptions"
          @update:model-value="status = $event as EntryStatus"
        />
      </RinGrid>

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
