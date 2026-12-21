<script setup lang="ts">
import {
  RinBadge,
  RinButton,
  RinColumn,
  RinDialog,
  RinEmptyState,
  RinRow,
  RinSegmented,
  RinSpinner,
} from "@openrin/ui";
import { Clock, RotateCcw, Trash2 } from "lucide-vue-next";
import { useRevisionsDialog } from "./use-revisions-dialog.ts";
import "./revisions.less";

const open = defineModel<boolean>("open", { default: false });

const props = defineProps<{
  entryId: number;
  locale: string;
  currentTitle: string;
  currentSummary: string;
  currentContentMd: string;
  reloadEntry?: () => Promise<void> | void;
}>();

const {
  t,
  items,
  loadingList,
  selectedId,
  selectedDetail,
  loadingDetail,
  restoring,
  deleting,
  viewMode,
  localeLabel,
  viewOptions,
  contentDiff,
  titleChanged,
  summaryChanged,
  isIdenticalToCurrent,
  formatTimestamp,
  reasonLabel,
  reasonTone,
  selectRevision,
  handleRestore,
  handleDelete,
} = useRevisionsDialog(props, open);
</script>

<template>
  <RinDialog
    v-model:open="open"
    :title="t('revisions.dialogTitle')"
    :description="t('revisions.dialogDescription')"
    size="lg"
  >
    <RinColumn :gap="4">
      <RinRow align="center" justify="between" :gap="3" wrap>
        <RinRow align="center" :gap="2">
          <RinBadge tone="accent">{{ localeLabel }}</RinBadge>
          <RinBadge v-if="!loadingList" variant="counter" tone="muted">
            {{ t("revisions.countBadge", { count: items.length }) }}
          </RinBadge>
        </RinRow>
        <RinRow v-if="selectedDetail || loadingDetail" align="center" :gap="2" wrap>
          <RinSegmented
            :model-value="viewMode"
            :options="viewOptions"
            size="sm"
            @update:model-value="viewMode = $event as 'diff' | 'preview'"
          />
          <RinButton
            type="button"
            variant="ghost"
            size="sm"
            :disabled="loadingDetail || !selectedDetail || deleting || restoring"
            :aria-label="t('revisions.deleteAction')"
            :title="t('revisions.deleteAction')"
            @click="handleDelete"
          >
            <Trash2 :size="14" />
          </RinButton>
          <RinButton
            type="button"
            size="sm"
            :disabled="loadingDetail || !selectedDetail || restoring || deleting"
            @click="handleRestore"
          >
            <RotateCcw :size="14" />
            <span>{{ restoring ? t("revisions.restoring") : t("revisions.restoreAction") }}</span>
          </RinButton>
        </RinRow>
      </RinRow>

      <div v-if="loadingList" class="rev-center-state">
        <RinSpinner />
      </div>

      <RinEmptyState
        v-else-if="items.length === 0"
        :title="t('revisions.emptyTitle')"
        :description="t('revisions.emptyDesc')"
      />

      <div v-else class="rev-dialog-body">
        <div class="rev-timeline" role="listbox" :aria-label="t('revisions.dialogTitle')">
          <button
            v-for="item in items"
            :key="item.id"
            type="button"
            role="option"
            class="rev-item"
            :class="{ 'is-active': item.id === selectedId }"
            :aria-selected="item.id === selectedId"
            @click="selectRevision(item.id)"
          >
            <RinRow align="center" justify="between" :gap="2">
              <RinRow align="center" :gap="1">
                <Clock :size="12" />
                <span class="rev-item-time">{{ formatTimestamp(item.createdAt) }}</span>
              </RinRow>
              <RinBadge :tone="reasonTone(item.reason)" :dot="false">{{ reasonLabel(item.reason) }}</RinBadge>
            </RinRow>
            <span class="rev-item-title">{{ item.title || t("revisions.untitled") }}</span>
            <RinRow align="center" justify="between" :gap="2">
              <span class="rev-item-meta">{{ item.authorName || "" }}</span>
              <span class="rev-item-meta">
                {{ t("revisions.charsCount", { count: item.contentLength }) }}
              </span>
            </RinRow>
          </button>
        </div>

        <div class="rev-detail-pane">
          <div v-if="loadingDetail" class="rev-center-state">
            <RinSpinner />
          </div>

          <div v-else-if="!selectedDetail" class="rev-center-state">
            {{ t("revisions.selectPrompt") }}
          </div>

          <template v-else-if="viewMode === 'diff'">
            <div v-if="titleChanged || summaryChanged" class="rev-meta-box">
              <RinColumn :gap="2">
                <RinColumn v-if="titleChanged" :gap="1">
                  <span class="rev-meta-label">{{ t("revisions.titleLabel") }}</span>
                  <RinRow :gap="2" wrap>
                    <span class="rev-inline-diff-old">
                      {{ selectedDetail.title || t("revisions.untitled") }}
                    </span>
                    <span class="rev-inline-diff-new">
                      {{ props.currentTitle || t("revisions.untitled") }}
                    </span>
                  </RinRow>
                </RinColumn>
                <RinColumn v-if="summaryChanged" :gap="1">
                  <span class="rev-meta-label">{{ t("revisions.summaryLabel") }}</span>
                  <RinRow :gap="2" wrap>
                    <span v-if="selectedDetail.summary" class="rev-inline-diff-old">
                      {{ selectedDetail.summary }}
                    </span>
                    <span v-if="props.currentSummary" class="rev-inline-diff-new">
                      {{ props.currentSummary }}
                    </span>
                  </RinRow>
                </RinColumn>
              </RinColumn>
            </div>

            <div v-if="isIdenticalToCurrent" class="rev-center-state">
              {{ t("revisions.unchangedNotice") }}
            </div>

            <template v-else-if="contentDiff">
              <RinRow align="center" justify="between" :gap="2" wrap>
                <RinRow align="center" :gap="2">
                  <span class="rev-diff-stat is-added">
                    {{ t("revisions.diffStatsAdded", { count: contentDiff.added }) }}
                  </span>
                  <span class="rev-diff-stat is-removed">
                    {{ t("revisions.diffStatsRemoved", { count: contentDiff.removed }) }}
                  </span>
                </RinRow>
                <span v-if="contentDiff.truncated" class="rev-item-meta">
                  {{ t("revisions.truncatedNotice") }}
                </span>
              </RinRow>

              <div class="rev-diff-surface">
                <div
                  v-for="(line, idx) in contentDiff.lines"
                  :key="idx"
                  class="rev-diff-line"
                  :class="{
                    'is-added': line.kind === 'added',
                    'is-removed': line.kind === 'removed',
                  }"
                >
                  <span class="rev-diff-gutter">
                    {{ line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " " }}
                  </span>
                  <span>{{ line.text || " " }}</span>
                </div>
              </div>
            </template>
          </template>

          <template v-else>
            <div class="rev-meta-box">
              <RinColumn :gap="2">
                <RinColumn :gap="1">
                  <span class="rev-meta-label">{{ t("revisions.titleLabel") }}</span>
                  <span class="rev-meta-value">
                    {{ selectedDetail.title || t("revisions.untitled") }}
                  </span>
                </RinColumn>
                <RinColumn v-if="selectedDetail.summary" :gap="1">
                  <span class="rev-meta-label">{{ t("revisions.summaryLabel") }}</span>
                  <span class="rev-meta-value">{{ selectedDetail.summary }}</span>
                </RinColumn>
              </RinColumn>
            </div>
            <RinColumn :gap="1" class="rev-preview-wrap">
              <span class="rev-meta-label">{{ t("revisions.contentLabel") }}</span>
              <pre class="rev-preview-code">{{ selectedDetail.contentMd }}</pre>
            </RinColumn>
          </template>
        </div>
      </div>
    </RinColumn>
  </RinDialog>
</template>
