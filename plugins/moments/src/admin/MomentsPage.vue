<script setup lang="ts">
import "./moments.less";
import { AdminBatchBar, AdminBatchControls, AdminListState } from "@openrin/admin-ui";
import { useProsePreview } from "@openrin/blog-admin";
import { formatDateTimeInTz } from "@openrin/blog-core/format-time";
import { LOCALE_LABELS } from "@openrin/contracts";
import {
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinDropdownMenu,
  RinGrid,
  RinImage,
  RinRow,
} from "@openrin/ui";
import { Pencil, Plus, Trash2 } from "lucide-vue-next";
import { ref, watch } from "vue";
import MomentsStaleRendersBanner from "./MomentsStaleRendersBanner.vue";
import { useMomentsPage } from "./use-moments-page.ts";

const {
  t,
  siteTimeZone,
  router,
  total,
  hasMore,
  items,
  loading,
  loadingMore,
  hasLoaded,
  load,
  batch,
  renderMomentHtml,
  handlePreviewImageError,
  loadMore,
  confirmBatchDelete,
  getMomentMenuItems,
  getMomentLocales,
} = useMomentsPage();

const listRef = ref<HTMLElement | null>(null);
const { run: runProseEnhancements } = useProsePreview(listRef);
watch(items, () => runProseEnhancements(), { flush: "post", immediate: true });
</script>

<template>
  <RinColumn :gap="6" :class="{ 'admin-has-batch-bar': batch.hasSelection.value }">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <RinRow :gap="2" align="center" wrap>
        <AdminBatchControls
          :selecting="batch.selecting.value"
          :total="items.length"
          :selected-count="batch.selectedCount.value"
          :all-selected="batch.allSelected.value"
          :some-selected="batch.someSelected.value"
          :disabled="batch.effectiveBusy.value"
          @enter="batch.enterSelection"
          @exit="batch.exitSelection"
          @toggle-all="batch.toggleAll"
        />
      </RinRow>
      <RinButton size="sm" @click="void router.push('/moments/new')">
        <Plus :size="14" />
        <span>{{ t("adminMoments.newTitle") }}</span>
      </RinButton>
    </RinRow>

    <MomentsStaleRendersBanner @rerendered="void load(true)" />

    <div ref="listRef" style="display: contents">
      <AdminListState
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="items.length === 0"
      :loading-text="t('common.loading')"
      :empty-title="t('adminMoments.empty')"
    >
      <RinCard
        v-for="m in items"
        :key="m.id"
        variant="elevated"
        padding="md"
        class="admin-selectable-item"
        :data-selecting="batch.selecting.value ? 'true' : 'false'"
        :data-selected="batch.isSelected(m.id) ? 'true' : 'false'"
        @click="batch.handleItemClick(m.id, $event)"
      >
        <RinRow :gap="4" align="start" justify="between">
          <RinRow :gap="3" align="start" style="min-width: 0; flex: 1 1 0%;">
            <RinCheckbox
              v-if="batch.selecting.value"
              class="admin-select-checkbox"
              :model-value="batch.isSelected(m.id)"
              :disabled="batch.effectiveBusy.value"
              :aria-label="t('adminBatch.selectItem', { label: `#${m.id}` })"
              @select="(checked, ev) => batch.toggleItem(m.id, checked, ev)"
            />
            <RinColumn :gap="2" style="min-width: 0; flex: 1 1 0%;">
              <RinRow :gap="2" align="center" wrap class="rin-text" data-size="xs" data-tone="muted">
                <span>
                  {{ m.authorName }} · {{ formatDateTimeInTz(m.createdAt, siteTimeZone) }}<template v-if="getMomentLocales(m).length > 0"> · {{ getMomentLocales(m).map((loc) => LOCALE_LABELS[loc]).join(" · ") }}</template>
                </span>
              </RinRow>
              <div
                class="rin-prose admin-moment-prose"
                @error.capture="handlePreviewImageError"
                v-html="renderMomentHtml(m)"
              />
              <RinGrid v-if="m.media.length > 0" :cols="3" :gap="2">
                <RinImage
                  v-for="url in m.media"
                  :key="url"
                  :src="url"
                  alt=""
                  size="sm"
                  class="admin-moment-media-thumb"
                />
              </RinGrid>
            </RinColumn>
          </RinRow>
          <RinRow :gap="1" align="center" style="flex-shrink: 0;">
            <RinButton
              size="sm"
              variant="ghost"
              :title="t('common.edit')"
              :aria-label="t('common.edit')"
              @click="void router.push(`/moments/${m.id}`)"
            >
              <Pencil :size="14" />
            </RinButton>
            <RinDropdownMenu :items="getMomentMenuItems(m)" :aria-label="t('common.moreActions')" />
          </RinRow>
        </RinRow>
      </RinCard>
    </AdminListState>
    </div>

    <RinRow v-if="hasMore" :gap="3" align="center" justify="center" wrap>
      <span class="rin-text" data-size="xs" data-tone="muted">
        {{ t("adminMoments.showingCount", { shown: items.length, total }) }}
      </span>
      <RinButton
        type="button"
        size="sm"
        variant="secondary"
        :loading="loadingMore"
        :disabled="loadingMore || loading"
        @click="void loadMore()"
      >
        {{ t("adminMoments.loadMore") }}
      </RinButton>
    </RinRow>

    <AdminBatchBar
      :open="batch.hasSelection.value"
      :selected-count="batch.selectedCount.value"
      :busy="batch.effectiveBusy.value"
      @clear="batch.clearSelection"
    >
      <template #actions>
        <RinButton
          type="button"
          variant="danger"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void confirmBatchDelete()"
        >
          <Trash2 :size="14" />
          <span>{{ t("adminMoments.batchDelete") }}</span>
        </RinButton>
      </template>
    </AdminBatchBar>
  </RinColumn>
</template>
