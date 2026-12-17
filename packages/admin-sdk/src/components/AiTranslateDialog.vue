<script setup lang="ts">
import "../styles/translate.less";
import { type AiTranslateResponse, LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import { splitMarkdownBlocks } from "@openrin/markdown/edge";
import {
  RinBadge,
  RinButton,
  RinCheckbox,
  RinColumn,
  RinDialog,
  RinInput,
  RinRow,
  toast,
} from "@openrin/ui";
import { Languages } from "lucide-vue-next";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  buildApplyPayload,
  buildReviewItem,
  type ExistingTargetContent,
  type ReviewItem,
  type TranslateApplyPayload,
} from "../lib/ai-translate-review.ts";
import { apiRequest } from "../lib/http.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { toastApiError } from "../lib/ui-utils.ts";
import AiTranslateReviewStep from "./AiTranslateReviewStep.vue";
import LocaleCheckboxGroup from "./LocaleCheckboxGroup.vue";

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

const step = ref<"select" | "review">("select");
const running = ref(false);
const currentProgress = ref("");
const selectedLocales = ref<SupportedLocale[]>([]);
const mode = ref<"full" | "blocks">("full");
const selectedBlockIndices = ref<number[]>([]);
const includeAiSummary = ref(true);
const instructions = ref("");

const reviewItems = ref<ReviewItem[]>([]);
const activeReviewLocale = ref<SupportedLocale | null>(null);

const candidateLocales = computed(() =>
  props.enabledLocales.filter((loc) => loc !== props.sourceLocale),
);

const sourceBlocks = computed(() => splitMarkdownBlocks(props.sourceContentMd));

function hasTargetContent(loc: SupportedLocale): boolean {
  const existing = props.existingTargets[loc];
  return Boolean(existing && (existing.contentMd.trim() || existing.title?.trim()));
}

const hasExistingSelected = computed(() =>
  selectedLocales.value.some((loc) => hasTargetContent(loc)),
);

let runToken = 0;

onBeforeUnmount(() => {
  runToken += 1;
});

watch(open, (isOpen) => {
  if (!isOpen) {
    runToken += 1;
    running.value = false;
    currentProgress.value = "";
    return;
  }
  step.value = "select";
  running.value = false;
  currentProgress.value = "";
  mode.value = "full";
  includeAiSummary.value = Boolean(props.sourceAiSummary?.trim());
  instructions.value = "";
  reviewItems.value = [];
  activeReviewLocale.value = null;

  const newLocales = candidateLocales.value.filter((loc) => !hasTargetContent(loc));
  selectedLocales.value = newLocales;
  selectedBlockIndices.value = sourceBlocks.value.map((_, i) => i);
});

function toggleBlock(idx: number, checked: boolean) {
  if (checked) {
    if (!selectedBlockIndices.value.includes(idx)) {
      selectedBlockIndices.value = [...selectedBlockIndices.value, idx].sort((a, b) => a - b);
    }
  } else {
    selectedBlockIndices.value = selectedBlockIndices.value.filter((i) => i !== idx);
  }
}

async function startTranslation() {
  if (selectedLocales.value.length === 0) {
    toast.error(t("adminEditor.translateSelectAtLeastOne"));
    return;
  }
  const pickedIndices =
    mode.value === "blocks" && hasExistingSelected.value
      ? selectedBlockIndices.value.filter((i) => i >= 0 && i < sourceBlocks.value.length)
      : [];
  if (mode.value === "blocks" && hasExistingSelected.value && pickedIndices.length === 0) {
    toast.error(t("adminEditor.translateSelectBlocksEmpty"));
    return;
  }

  const sourceLocale = props.sourceLocale;
  const sourceTitle = props.sourceTitle ?? "";
  const sourceSummary = props.sourceSummary ?? "";
  const sourceAiSummary = props.sourceAiSummary ?? "";
  const sourceContentMd = props.sourceContentMd;
  const blocksSnapshot = [...sourceBlocks.value];
  const targets = [...selectedLocales.value];
  const token = ++runToken;

  running.value = true;
  const pendingReview: ReviewItem[] = [];
  let appliedDirectCount = 0;

  try {
    for (const targetLoc of targets) {
      if (token !== runToken) break;
      currentProgress.value = LOCALE_LABELS[targetLoc];
      const existing = props.existingTargets[targetLoc];
      const isExisting = hasTargetContent(targetLoc) && existing;
      const useBlockCall = Boolean(isExisting && mode.value === "blocks");

      const res = await apiRequest<AiTranslateResponse>("/api/v1/admin/ai/translate", {
        method: "POST",
        body: JSON.stringify({
          kind: props.kind,
          sourceLocale,
          targetLocale: targetLoc,
          title: sourceTitle,
          summary: sourceSummary,
          aiSummary: props.kind === "entry" && includeAiSummary.value ? sourceAiSummary : "",
          contentMd: useBlockCall ? "" : sourceContentMd || sourceTitle || "",
          blocks: useBlockCall ? pickedIndices.map((i) => blocksSnapshot[i] ?? "") : undefined,
          instructions: instructions.value.trim(),
        }),
      });
      if (token !== runToken) break;

      if (!res.ok) {
        toast.error(
          `${LOCALE_LABELS[targetLoc]}: ${res.reason ?? t("adminEditor.translateFailed")}`,
        );
        continue;
      }

      if (!isExisting) {
        emit("apply", {
          locale: targetLoc,
          title: res.title,
          summary: res.summary,
          aiSummary: res.aiSummary,
          contentMd: res.contentMd ?? "",
        });
        appliedDirectCount += 1;
      } else {
        pendingReview.push(buildReviewItem(targetLoc, mode.value, existing, res, pickedIndices));
      }
    }

    if (token !== runToken) return;

    if (pendingReview.length > 0) {
      reviewItems.value = pendingReview;
      activeReviewLocale.value = pendingReview[0]!.locale;
      step.value = "review";
    } else if (appliedDirectCount > 0) {
      open.value = false;
      toast.success(t("adminEditor.translatedNotice"));
    }
  } catch (err) {
    if (token === runToken) {
      toastApiError(err, t("adminEditor.translateFailed"));
    }
  } finally {
    if (token === runToken) {
      running.value = false;
      currentProgress.value = "";
    }
  }
}

function applyReviewed() {
  for (const item of reviewItems.value) {
    emit("apply", buildApplyPayload(item));
  }
  open.value = false;
  toast.success(t("adminEditor.translateApplied"));
}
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
        <RinBadge tone="default">{{ LOCALE_LABELS[sourceLocale] }}</RinBadge>
      </RinRow>

      <RinColumn :gap="2">
        <span class="rin-field-label">{{ t("adminEditor.translateTargetsLabel") }}</span>
        <LocaleCheckboxGroup
          v-model="selectedLocales"
          :locales="candidateLocales"
          :disabled-locales="running ? candidateLocales : []"
        >
          <template #badge="{ locale }">
            <RinBadge :tone="hasTargetContent(locale) ? 'warning' : 'muted'">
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
