<script setup lang="ts">
import { type AdminEntryListItemDTO, type EntryType, LOCALE_LABELS } from "@rin/contracts";
import { RENDER_VERSION } from "@rin/markdown/browser";
import { RinAlert, RinBadge, RinButton, RinCard, RinColumn, RinEmptyState, RinRow } from "@rin/ui";
import { FilePlus2, Pencil, RefreshCw, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { compileMarkdownInBrowser } from "../lib/markdown-renderer.ts";

const route = useRoute();
const { t } = useAdminI18n();
const entryType = computed<EntryType>(() => (route.meta.entryType === "page" ? "page" : "post"));

const items = ref<AdminEntryListItemDTO[]>([]);
const loading = ref(true);
const rerendering = ref(false);
const message = ref("");
const errorMsg = ref("");

function statusLabel(status: string): string {
  switch (status) {
    case "published":
      return t("adminEntries.statusPublished");
    case "archived":
      return t("adminEntries.statusArchived");
    default:
      return t("adminEntries.statusDraft");
  }
}

async function loadEntries() {
  loading.value = true;
  errorMsg.value = "";
  try {
    const listRes = await apiClient.listAdminEntries(entryType.value);
    items.value = listRes.items;
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminEntries.loadFailed");
  } finally {
    loading.value = false;
  }
}

onMounted(loadEntries);
watch(entryType, loadEntries);

async function handleDelete(id: number) {
  errorMsg.value = "";
  await apiClient.deleteEntry(id);
  await loadEntries();
}

async function handleBatchRerender() {
  rerendering.value = true;
  message.value = "";
  errorMsg.value = "";
  try {
    const { items: stale } = await apiClient.listStaleRenders();
    if (stale.length === 0) {
      message.value = t("adminEntries.allUpToDate");
      return;
    }

    let count = 0;
    for (const item of stale) {
      const compiled = await compileMarkdownInBrowser(item.contentMd);
      await apiClient.patchTranslationRender(item.entryId, item.locale, {
        renderedHtml: compiled.renderedHtml,
        toc: compiled.toc,
        features: compiled.features,
        renderVersion: RENDER_VERSION,
        renderMode: "browser-full",
      });
      count += 1;
    }

    message.value = t("adminEntries.rerenderDone", { count });
    await loadEntries();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminEntries.rerenderFailed");
  } finally {
    rerendering.value = false;
  }
}
</script>

<template>
  <RinColumn :gap="5">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <RinButton variant="secondary" size="sm" :disabled="rerendering" @click="handleBatchRerender">
        <RefreshCw width="14" height="14" />
        <span>{{ rerendering ? t("adminEntries.rerendering") : t("adminEntries.rerenderStale") }}</span>
      </RinButton>

      <RouterLink :to="`/entries/new?type=${entryType}`">
        <RinButton size="sm">
          <FilePlus2 width="14" height="14" />
          <span>{{ entryType === "page" ? t("adminEntries.newPage") : t("adminEntries.newPost") }}</span>
        </RinButton>
      </RouterLink>
    </RinRow>

    <RinAlert v-if="message" tone="success">{{ message }}</RinAlert>
    <RinAlert v-if="errorMsg" tone="error">{{ errorMsg }}</RinAlert>

    <div v-if="loading" class="admin-loading">{{ t("common.loading") }}</div>
    <RinEmptyState
      v-else-if="items.length === 0"
      :title="entryType === 'page' ? t('adminEntries.emptyPages') : t('adminEntries.emptyPosts')"
    />
    <RinCard v-else variant="elevated" padding="none">
      <div class="admin-divider-list">
        <div
          v-for="item in items"
          :key="item.id"
          class="admin-list-row"
          style="padding: 1rem 1.25rem; flex-wrap: wrap;"
        >
          <RinColumn :gap="1" style="min-width: 0;">
            <RinRow :gap="2" align="center" wrap>
              <RouterLink :to="`/entries/${item.id}`" class="rin-text" data-size="sm" data-weight="semibold">
                {{ item.translations[0]?.title || item.slug }}
              </RouterLink>
              <RinBadge :tone="item.status === 'published' ? 'success' : 'muted'">
                {{ statusLabel(item.status) }}
              </RinBadge>
              <RinBadge v-if="item.pinned" tone="accent">{{ t("adminEntries.pinned") }}</RinBadge>
            </RinRow>
            <RinRow :gap="2" align="center" wrap class="rin-text" data-size="xs" data-tone="muted">
              <code>/{{ item.type === "post" ? "post/" : "" }}{{ item.slug }}</code>
              <span>·</span>
              <span>{{ item.authorName }}</span>
              <span>·</span>
              <RinBadge
                v-for="tr in item.translations"
                :key="tr.locale"
                :tone="tr.renderMode === 'browser-full' ? 'default' : 'warning'"
              >
                {{ LOCALE_LABELS[tr.locale] }} · {{ tr.renderMode === "browser-full" ? t("adminEntries.renderFull") : t("adminEntries.renderFallback") }}
              </RinBadge>
            </RinRow>
          </RinColumn>

          <RinRow :gap="1" align="center">
            <RouterLink :to="`/entries/${item.id}`">
              <RinButton variant="ghost" size="sm" :title="t('common.edit')">
                <Pencil width="16" height="16" />
              </RinButton>
            </RouterLink>
            <RinButton variant="ghost" size="sm" :title="t('common.delete')" @click="handleDelete(item.id)">
              <Trash2 width="16" height="16" class="rin-text" data-tone="danger" />
            </RinButton>
          </RinRow>
        </div>
      </div>
    </RinCard>
  </RinColumn>
</template>
