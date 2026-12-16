<script setup lang="ts">
import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import { RinButton, RinCard, RinCheckbox, RinColumn, RinRow } from "@openrin/ui";
import { computed } from "vue";
import type { ReviewItem } from "../lib/ai-translate-review.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const props = defineProps<{
  reviewItems: ReviewItem[];
  activeLocale: SupportedLocale | null;
}>();

const emit = defineEmits<{
  "update:activeLocale": [locale: SupportedLocale];
  back: [];
  apply: [];
}>();

const { t } = useAdminI18n();

const activeReview = computed(
  () =>
    props.reviewItems.find((item) => item.locale === props.activeLocale) ?? props.reviewItems[0],
);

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
</script>

<template>
  <RinColumn v-if="activeReview" :gap="4">
    <RinRow v-if="props.reviewItems.length > 1" :gap="2" wrap>
      <button
        v-for="item in props.reviewItems"
        :key="item.locale"
        type="button"
        class="admin-locale-tab"
        :data-active="item.locale === activeReview.locale ? 'true' : undefined"
        @click="emit('update:activeLocale', item.locale)"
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
      <RinCard
        v-if="
          activeReview.mode === 'full' &&
          activeReview.proposedTitle !== (activeReview.existing.title ?? '')
        "
        variant="bordered"
        padding="sm"
      >
        <RinColumn :gap="2">
          <RinCheckbox
            v-model="activeReview.acceptTitle"
            :label="t('adminEditor.titleLabel', { locale: LOCALE_LABELS[activeReview.locale] })"
          />
          <div class="admin-translate-diff-row">
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ t("adminEditor.translateOriginal") }}: {{ activeReview.existing.title }}
            </span>
            <span class="rin-text" data-size="xs">
              {{ t("adminEditor.translateProposed") }}: {{ activeReview.proposedTitle }}
            </span>
          </div>
        </RinColumn>
      </RinCard>

      <RinCard
        v-if="
          activeReview.mode === 'full' &&
          activeReview.proposedSummary !== (activeReview.existing.summary ?? '')
        "
        variant="bordered"
        padding="sm"
      >
        <RinColumn :gap="2">
          <RinCheckbox
            v-model="activeReview.acceptSummary"
            :label="t('adminEditor.summaryLabel', { locale: LOCALE_LABELS[activeReview.locale] })"
          />
          <div class="admin-translate-diff-row">
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ t("adminEditor.translateOriginal") }}: {{ activeReview.existing.summary }}
            </span>
            <span class="rin-text" data-size="xs">
              {{ t("adminEditor.translateProposed") }}: {{ activeReview.proposedSummary }}
            </span>
          </div>
        </RinColumn>
      </RinCard>

      <RinCard
        v-if="
          activeReview.mode === 'full' &&
          activeReview.proposedAiSummary &&
          activeReview.proposedAiSummary !== (activeReview.existing.aiSummary ?? '')
        "
        variant="bordered"
        padding="sm"
      >
        <RinColumn :gap="2">
          <RinCheckbox
            v-model="activeReview.acceptAiSummary"
            :label="t('adminEditor.aiSummary')"
          />
          <div class="admin-translate-diff-row">
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ t("adminEditor.translateOriginal") }}: {{ activeReview.existing.aiSummary }}
            </span>
            <span class="rin-text" data-size="xs">
              {{ t("adminEditor.translateProposed") }}: {{ activeReview.proposedAiSummary }}
            </span>
          </div>
        </RinColumn>
      </RinCard>

      <RinCard v-for="(blk, idx) in activeReview.blocks" :key="idx" variant="bordered" padding="sm">
        <RinColumn :gap="2">
          <RinCheckbox
            v-model="blk.accepted"
            :label="
              blk.originalText
                ? t('adminEditor.translateBlockReplace', { index: blk.targetIndex + 1 })
                : t('adminEditor.translateBlockAppend')
            "
          />
          <div class="admin-translate-diff-row">
            <span v-if="blk.originalText" class="rin-text" data-size="xs" data-tone="muted">
              {{ t("adminEditor.translateOriginal") }}: {{ blk.originalText }}
            </span>
            <span class="rin-text" data-size="xs">
              {{ t("adminEditor.translateProposed") }}: {{ blk.proposedText }}
            </span>
          </div>
        </RinColumn>
      </RinCard>
    </div>

    <RinRow :gap="2" justify="end">
      <RinButton type="button" variant="secondary" size="sm" @click="emit('back')">
        {{ t("common.cancel") }}
      </RinButton>
      <RinButton type="button" size="sm" @click="emit('apply')">
        {{ t("adminEditor.translateReviewApply") }}
      </RinButton>
    </RinRow>
  </RinColumn>
</template>
