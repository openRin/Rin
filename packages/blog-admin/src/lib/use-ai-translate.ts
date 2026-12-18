import { apiRequest, toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import type { AiTranslateResponse } from "@openrin/blog-core/contracts";
import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import { splitMarkdownBlocks } from "@openrin/markdown/edge";
import { toast } from "@openrin/ui";
import { computed, onBeforeUnmount, type Ref, ref, watch } from "vue";
import {
  buildApplyPayload,
  buildReviewItem,
  type ExistingTargetContent,
  type ReviewItem,
  type TranslateApplyPayload,
} from "./ai-translate-review.ts";

export interface UseAiTranslateProps {
  kind: "entry" | "moment";
  sourceLocale: SupportedLocale;
  sourceTitle?: string;
  sourceSummary?: string;
  sourceAiSummary?: string;
  sourceContentMd: string;
  enabledLocales: SupportedLocale[];
  existingTargets: Partial<Record<SupportedLocale, ExistingTargetContent>>;
}

export function useAiTranslate(
  open: Ref<boolean>,
  props: UseAiTranslateProps,
  onApply: (payload: TranslateApplyPayload) => void,
) {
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

    selectedLocales.value = candidateLocales.value.filter((loc) => !hasTargetContent(loc));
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
            sourceLocale: props.sourceLocale,
            targetLocale: targetLoc,
            title: props.sourceTitle ?? "",
            summary: props.sourceSummary ?? "",
            aiSummary:
              props.kind === "entry" && includeAiSummary.value ? (props.sourceAiSummary ?? "") : "",
            contentMd: useBlockCall ? "" : props.sourceContentMd || props.sourceTitle || "",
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
          onApply({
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
      onApply(buildApplyPayload(item));
    }
    open.value = false;
    toast.success(t("adminEditor.translateApplied"));
  }

  return {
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
  };
}
