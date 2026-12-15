<script setup lang="ts">
import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import { joinMarkdownBlocks, splitMarkdownBlocks } from "@openrin/markdown/edge";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinDialog,
  RinInput,
  RinRow,
  toast,
} from "@openrin/ui";
import { Languages } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

export interface ExistingTargetContent {
  title?: string;
  summary?: string;
  aiSummary?: string;
  contentMd: string;
}

export interface TranslateApplyPayload {
  locale: SupportedLocale;
  title?: string;
  summary?: string;
  aiSummary?: string;
  contentMd: string;
}

interface ReviewItem {
  locale: SupportedLocale;
  mode: "full" | "blocks";
  existing: ExistingTargetContent;
  proposedTitle: string;
  proposedSummary: string;
  proposedAiSummary: string;
  acceptTitle: boolean;
  acceptSummary: boolean;
  acceptAiSummary: boolean;
  blocks: Array<{
    targetIndex: number;
    originalText: string;
    proposedText: string;
    accepted: boolean;
  }>;
}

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

const activeReview = computed(
  () =>
    reviewItems.value.find((item) => item.locale === activeReviewLocale.value) ??
    reviewItems.value[0],
);

watch(open, (isOpen) => {
  if (!isOpen) return;
  step.value = "select";
  running.value = false;
  currentProgress.value = "";
  mode.value = "full";
  includeAiSummary.value = Boolean(props.sourceAiSummary?.trim());
  instructions.value = "";
  reviewItems.value = [];
  activeReviewLocale.value = null;

  // Pre-select brand-new locales only; never pre-select existing translations to avoid accidental overwrite.
  const newLocales = candidateLocales.value.filter((loc) => !hasTargetContent(loc));
  selectedLocales.value = newLocales;
  selectedBlockIndices.value = sourceBlocks.value.map((_, i) => i);
});

function toggleLocale(loc: SupportedLocale, checked: boolean) {
  if (checked) {
    if (!selectedLocales.value.includes(loc)) {
      selectedLocales.value = [...selectedLocales.value, loc];
    }
  } else {
    selectedLocales.value = selectedLocales.value.filter((l) => l !== loc);
  }
}

function toggleBlock(idx: number, checked: boolean) {
  if (checked) {
    if (!selectedBlockIndices.value.includes(idx)) {
      selectedBlockIndices.value = [...selectedBlockIndices.value, idx].sort((a, b) => a - b);
    }
  } else {
    selectedBlockIndices.value = selectedBlockIndices.value.filter((i) => i !== idx);
  }
}

function buildReviewItem(
  locale: SupportedLocale,
  existing: ExistingTargetContent,
  res: {
    title?: string;
    summary?: string;
    aiSummary?: string;
    contentMd?: string;
    blocks?: string[];
  },
  pickedIndices: number[],
): ReviewItem {
  const existingBlocks = splitMarkdownBlocks(existing.contentMd);
  if (mode.value === "blocks" && res.blocks) {
    const blocks = res.blocks.map((proposedText, idx) => {
      const targetIndex = pickedIndices[idx] ?? existingBlocks.length + idx;
      return {
        targetIndex,
        originalText: existingBlocks[targetIndex] ?? "",
        proposedText,
        accepted: true,
      };
    });
    return {
      locale,
      mode: "blocks",
      existing,
      proposedTitle: existing.title ?? "",
      proposedSummary: existing.summary ?? "",
      proposedAiSummary: existing.aiSummary ?? "",
      acceptTitle: false,
      acceptSummary: false,
      acceptAiSummary: false,
      blocks,
    };
  }

  const proposedBlocks = splitMarkdownBlocks(res.contentMd ?? "");
  const count = Math.max(existingBlocks.length, proposedBlocks.length);
  const blocks: ReviewItem["blocks"] = [];
  for (let i = 0; i < count; i += 1) {
    const orig = existingBlocks[i] ?? "";
    const prop = proposedBlocks[i] ?? "";
    if (orig !== prop) {
      blocks.push({
        targetIndex: i,
        originalText: orig,
        proposedText: prop,
        accepted: true,
      });
    }
  }
  const proposedTitle = res.title ?? existing.title ?? "";
  const proposedSummary = res.summary ?? existing.summary ?? "";
  const proposedAiSummary = res.aiSummary ?? existing.aiSummary ?? "";

  return {
    locale,
    mode: "full",
    existing,
    proposedTitle,
    proposedSummary,
    proposedAiSummary,
    acceptTitle: Boolean(proposedTitle && proposedTitle !== (existing.title ?? "")),
    acceptSummary: Boolean(proposedSummary && proposedSummary !== (existing.summary ?? "")),
    acceptAiSummary: Boolean(proposedAiSummary && proposedAiSummary !== (existing.aiSummary ?? "")),
    blocks,
  };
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

  running.value = true;
  const pendingReview: ReviewItem[] = [];
  let appliedDirectCount = 0;

  try {
    for (const targetLoc of targets) {
      currentProgress.value = LOCALE_LABELS[targetLoc];
      const existing = props.existingTargets[targetLoc];
      const isExisting = hasTargetContent(targetLoc) && existing;
      const useBlockCall = Boolean(isExisting && mode.value === "blocks");

      const res = await apiClient.aiTranslate({
        kind: props.kind,
        sourceLocale,
        targetLocale: targetLoc,
        title: sourceTitle,
        summary: sourceSummary,
        aiSummary: props.kind === "entry" && includeAiSummary.value ? sourceAiSummary : "",
        contentMd: useBlockCall ? "" : sourceContentMd || sourceTitle || "",
        blocks: useBlockCall ? pickedIndices.map((i) => blocksSnapshot[i] ?? "") : undefined,
        instructions: instructions.value.trim(),
      });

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
        pendingReview.push(buildReviewItem(targetLoc, existing, res, pickedIndices));
      }
    }

    if (pendingReview.length > 0) {
      reviewItems.value = pendingReview;
      activeReviewLocale.value = pendingReview[0]!.locale;
      step.value = "review";
    } else if (appliedDirectCount > 0) {
      open.value = false;
      toast.success(t("adminEditor.translatedNotice"));
    }
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminEditor.translateFailed"));
  } finally {
    running.value = false;
    currentProgress.value = "";
  }
}

function setAllReviewBlocks(accepted: boolean) {
  const item = activeReview.value;
  if (!item) return;
  if (item.mode === "full") {
    item.acceptTitle = accepted && Boolean(item.proposedTitle);
    item.acceptSummary = accepted && Boolean(item.proposedSummary);
    item.acceptAiSummary = accepted && Boolean(item.proposedAiSummary);
  }
  for (const blk of item.blocks) {
    blk.accepted = accepted;
  }
}

function applyReviewed() {
  for (const item of reviewItems.value) {
    const mergedBlocks = splitMarkdownBlocks(item.existing.contentMd);
    if (item.mode === "blocks") {
      for (const blk of item.blocks) {
        if (!blk.accepted) continue;
        if (blk.targetIndex < mergedBlocks.length) {
          mergedBlocks[blk.targetIndex] = blk.proposedText;
        } else {
          mergedBlocks.push(blk.proposedText);
        }
      }
    } else {
      const nextBlocks: string[] = [];
      const changedByIndex = new Map(item.blocks.map((b) => [b.targetIndex, b]));
      const total = Math.max(mergedBlocks.length, ...item.blocks.map((b) => b.targetIndex + 1));
      for (let i = 0; i < total; i += 1) {
        const diff = changedByIndex.get(i);
        const val = diff
          ? diff.accepted
            ? diff.proposedText
            : diff.originalText
          : (mergedBlocks[i] ?? "");
        if (val.trim()) nextBlocks.push(val);
      }
      mergedBlocks.splice(0, mergedBlocks.length, ...nextBlocks);
    }

    emit("apply", {
      locale: item.locale,
      title: item.acceptTitle ? item.proposedTitle : item.existing.title,
      summary: item.acceptSummary ? item.proposedSummary : item.existing.summary,
      aiSummary: item.acceptAiSummary ? item.proposedAiSummary : item.existing.aiSummary,
      contentMd: joinMarkdownBlocks(mergedBlocks),
    });
  }

  open.value = false;
  toast.success(t("adminEditor.translateApplied"));
}
</script>

<template>
  <RinDialog
    v-model:open="open"
    :title="step === 'select' ? t('adminEditor.translateDialogTitle') : t('adminEditor.translateReviewTitle')"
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
        <RinRow :gap="3" wrap>
          <RinRow v-for="loc in candidateLocales" :key="loc" :gap="2" align="center">
            <RinCheckbox
              :model-value="selectedLocales.includes(loc)"
              :label="LOCALE_LABELS[loc]"
              :disabled="running"
              @update:model-value="toggleLocale(loc, $event)"
            />
            <RinBadge :tone="hasTargetContent(loc) ? 'warning' : 'muted'">
              {{ hasTargetContent(loc) ? t("adminEditor.translateTagExisting") : t("adminEditor.translateTagNew") }}
            </RinBadge>
          </RinRow>
        </RinRow>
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
        <span v-if="running && currentProgress" class="rin-text" data-size="xs" data-tone="muted" style="margin-right: auto;">
          {{ t("adminEditor.translating") }} ({{ currentProgress }})
        </span>
        <RinButton type="button" variant="secondary" size="sm" :disabled="running" @click="open = false">
          {{ t("common.cancel") }}
        </RinButton>
        <RinButton type="button" size="sm" :disabled="running || selectedLocales.length === 0" @click="startTranslation">
          <Languages :size="14" />
          <span>{{ running ? t("adminEditor.translating") : t("adminEditor.translateStart") }}</span>
        </RinButton>
      </RinRow>
    </RinColumn>

    <RinColumn v-else-if="activeReview" :gap="4">
      <RinRow v-if="reviewItems.length > 1" :gap="2" wrap>
        <button
          v-for="item in reviewItems"
          :key="item.locale"
          type="button"
          class="admin-locale-tab"
          :data-active="item.locale === activeReview.locale ? 'true' : undefined"
          @click="activeReviewLocale = item.locale"
        >
          {{ LOCALE_LABELS[item.locale] }}
        </button>
      </RinRow>

      <RinRow :gap="2" justify="end">
        <RinButton type="button" variant="ghost" size="sm" @click="setAllReviewBlocks(true)">
          {{ t("adminEditor.translateSelectAll") }}
        </RinButton>
        <RinButton type="button" variant="ghost" size="sm" @click="setAllReviewBlocks(false)">
          {{ t("adminEditor.translateKeepAll") }}
        </RinButton>
      </RinRow>

      <div class="admin-translate-block-list">
        <RinCard v-if="activeReview.mode === 'full' && activeReview.proposedTitle !== (activeReview.existing.title ?? '')" variant="bordered" padding="sm">
          <RinColumn :gap="2">
            <RinCheckbox v-model="activeReview.acceptTitle" :label="t('adminEditor.titleLabel', { locale: LOCALE_LABELS[activeReview.locale] })" />
            <div class="admin-translate-diff-row">
              <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminEditor.translateOriginal") }}: {{ activeReview.existing.title }}</span>
              <span class="rin-text" data-size="xs">{{ t("adminEditor.translateProposed") }}: {{ activeReview.proposedTitle }}</span>
            </div>
          </RinColumn>
        </RinCard>

        <RinCard v-if="activeReview.mode === 'full' && activeReview.proposedSummary !== (activeReview.existing.summary ?? '')" variant="bordered" padding="sm">
          <RinColumn :gap="2">
            <RinCheckbox v-model="activeReview.acceptSummary" :label="t('adminEditor.summaryLabel', { locale: LOCALE_LABELS[activeReview.locale] })" />
            <div class="admin-translate-diff-row">
              <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminEditor.translateOriginal") }}: {{ activeReview.existing.summary }}</span>
              <span class="rin-text" data-size="xs">{{ t("adminEditor.translateProposed") }}: {{ activeReview.proposedSummary }}</span>
            </div>
          </RinColumn>
        </RinCard>

        <RinCard v-if="activeReview.mode === 'full' && activeReview.proposedAiSummary && activeReview.proposedAiSummary !== (activeReview.existing.aiSummary ?? '')" variant="bordered" padding="sm">
          <RinColumn :gap="2">
            <RinCheckbox v-model="activeReview.acceptAiSummary" :label="t('adminEditor.aiSummary')" />
            <div class="admin-translate-diff-row">
              <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminEditor.translateOriginal") }}: {{ activeReview.existing.aiSummary }}</span>
              <span class="rin-text" data-size="xs">{{ t("adminEditor.translateProposed") }}: {{ activeReview.proposedAiSummary }}</span>
            </div>
          </RinColumn>
        </RinCard>

        <RinCard v-for="(blk, idx) in activeReview.blocks" :key="idx" variant="bordered" padding="sm">
          <RinColumn :gap="2">
            <RinCheckbox
              v-model="blk.accepted"
              :label="blk.originalText ? t('adminEditor.translateBlockReplace', { index: blk.targetIndex + 1 }) : t('adminEditor.translateBlockAppend')"
            />
            <div class="admin-translate-diff-row">
              <span v-if="blk.originalText" class="rin-text" data-size="xs" data-tone="muted">{{ t("adminEditor.translateOriginal") }}: {{ blk.originalText }}</span>
              <span class="rin-text" data-size="xs">{{ t("adminEditor.translateProposed") }}: {{ blk.proposedText }}</span>
            </div>
          </RinColumn>
        </RinCard>
      </div>

      <RinRow :gap="2" justify="end">
        <RinButton type="button" variant="secondary" size="sm" @click="step = 'select'">
          {{ t("common.cancel") }}
        </RinButton>
        <RinButton type="button" size="sm" @click="applyReviewed">
          {{ t("adminEditor.translateReviewApply") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>
