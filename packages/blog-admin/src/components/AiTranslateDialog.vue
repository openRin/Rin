<script setup lang="ts">
import "../styles/translate.less";
import { useAdminI18n } from "@openrin/admin-runtime";
import { LocaleCheckboxGroup } from "@openrin/admin-ui";
import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinCheckbox,
  RinColumn,
  RinDialog,
  RinInput,
  RinRow,
} from "@openrin/ui";
import { Languages } from "lucide-vue-next";
import type { ExistingTargetContent, TranslateApplyPayload } from "../lib/ai-translate-review.ts";
import { useAiTranslate } from "../lib/use-ai-translate.ts";
import AiTranslateReviewStep from "./AiTranslateReviewStep.vue";

export type { ExistingTargetContent, TranslateApplyPayload };

const open = defineModel<boolean>("open", { default: false });

const props = defineProps<{
  kind: "entry" | "moment";
  sourceLocale: SupportedLocale;
  sourceTitle?: string;
  sourceSummary?: string;
  sourceAiSummary?: string;
  sourceContentMd: string;
  enabledLocales: SupportedLocale[];
  existingTargets: Partial<Record<SupportedLocale, ExistingTargetContent>>;
}>();

const emit = defineEmits<{
  apply: [payload: TranslateApplyPayload];
}>();

const { t } = useAdminI18n();
const {
  step,
  running,
  currentProgress,
  selectedLocales,
  mode,
  selectedBlockIndices,
  includeAiSummary,
  instructions,
  reviewItems,
  activeReviewLocale,
  candidateLocales,
  sourceBlocks,
  hasTargetContent,
  hasExistingSelected,
  toggleBlock,
  startTranslation,
  applyReviewed,
} = useAiTranslate(open, props, (payload) => emit("apply", payload));
</script>

<template>
  <RinDialog
    v-model:open="open"
    :title="
      step === 'select'
        ? t('adminEditor.translateDialogTitle')
        : t('adminEditor.translateReviewTitle')
    "
    size="lg"
  >
    <RinColumn v-if="step === 'select'" :gap="4">
      <RinRow :gap="2" align="center" wrap>
        <span class="rin-text" data-size="xs" data-tone="muted">
          {{ t("adminEditor.translateSourceLabel") }}
        </span>
        <span class="rin-text" data-size="xs" data-weight="semibold">
          {{ LOCALE_LABELS[sourceLocale] }}
        </span>
      </RinRow>

      <RinColumn :gap="2">
        <span class="rin-field-label">{{ t("adminEditor.translateTargetsLabel") }}</span>
        <LocaleCheckboxGroup
          v-model="selectedLocales"
          :locales="candidateLocales"
          :disabled-locales="running ? candidateLocales : []"
        >
          <template #badge="{ locale }">
            <RinBadge variant="dot" :tone="hasTargetContent(locale) ? 'warning' : 'muted'">
              {{
                hasTargetContent(locale)
                  ? t("adminEditor.translateTagExisting")
                  : t("adminEditor.translateTagNew")
              }}
            </RinBadge>
          </template>
        </LocaleCheckboxGroup>
      </RinColumn>

      <RinColumn v-if="hasExistingSelected" :gap="3">
        <span class="rin-text" data-size="xs" data-tone="muted">
          {{ t("adminEditor.translateExistingHint") }}
        </span>

        <RinRow :gap="2" wrap>
          <RinButton
            type="button"
            size="sm"
            :variant="mode === 'full' ? 'primary' : 'secondary'"
            :disabled="running"
            @click="mode = 'full'"
          >
            {{ t("adminEditor.translateModeFull") }}
          </RinButton>
          <RinButton
            type="button"
            size="sm"
            :variant="mode === 'blocks' ? 'primary' : 'secondary'"
            :disabled="running"
            @click="mode = 'blocks'"
          >
            {{ t("adminEditor.translateModeBlocks") }}
          </RinButton>
        </RinRow>

        <RinColumn v-if="mode === 'blocks' && sourceBlocks.length > 0" :gap="2">
          <span class="rin-field-label">{{ t("adminEditor.translateSelectBlocks") }}</span>
          <div class="admin-translate-block-list">
            <div v-for="(blk, idx) in sourceBlocks" :key="idx" class="admin-translate-block-item">
              <RinCheckbox
                :model-value="selectedBlockIndices.includes(idx)"
                :label="`#${idx + 1} · ${blk.replace(/\s+/g, ' ').slice(0, 72)}`"
                :disabled="running"
                @update:model-value="toggleBlock(idx, $event)"
              />
            </div>
          </div>
        </RinColumn>
      </RinColumn>

      <RinCheckbox
        v-if="kind === 'entry' && sourceAiSummary?.trim() && (!hasExistingSelected || mode === 'full')"
        v-model="includeAiSummary"
        :label="t('adminEditor.translateIncludeAiSummary')"
        :disabled="running"
      />

      <RinInput
        v-model="instructions"
        :label="t('adminEditor.translateInstructions')"
        :placeholder="t('adminEditor.translateInstructionsPlaceholder')"
        :disabled="running"
      />

      <RinRow :gap="2" align="center" justify="end">
        <span
          v-if="running && currentProgress"
          class="rin-text"
          data-size="xs"
          data-tone="muted"
          style="margin-right: auto;"
        >
          {{ t("adminEditor.translating") }} ({{ currentProgress }})
        </span>
        <RinButton type="button" variant="secondary" size="sm" :disabled="running" @click="open = false">
          {{ t("common.cancel") }}
        </RinButton>
        <RinButton
          type="button"
          size="sm"
          :disabled="running || selectedLocales.length === 0"
          @click="startTranslation"
        >
          <Languages :size="14" />
          <span>{{ running ? t("adminEditor.translating") : t("adminEditor.translateStart") }}</span>
        </RinButton>
      </RinRow>
    </RinColumn>

    <AiTranslateReviewStep
      v-else
      :review-items="reviewItems"
      :active-locale="activeReviewLocale"
      @update:active-locale="activeReviewLocale = $event"
      @back="step = 'select'"
      @apply="applyReviewed"
    />
  </RinDialog>
</template>
