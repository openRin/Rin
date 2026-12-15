<script setup lang="ts">
import type { AdminEntryListItemDTO, EntryType, UserDTO } from "@rin/contracts";
import { RENDER_VERSION } from "@rin/markdown/browser";
import { RinBadge, RinButton, RinCard, RinEmptyState } from "@rin/ui";
import { FilePlus2, Pencil, RefreshCw, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import AdminShell from "../components/AdminShell.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { compileMarkdownInBrowser } from "../lib/markdown-renderer.ts";

const route = useRoute();
const entryType = computed<EntryType>(() => (route.meta.entryType === "page" ? "page" : "post"));

const me = ref<UserDTO | null>(null);
const items = ref<AdminEntryListItemDTO[]>([]);
const loading = ref(true);
const rerendering = ref(false);
const message = ref("");
const errorMsg = ref("");

async function loadEntries() {
  loading.value = true;
  errorMsg.value = "";
  try {
    const [meRes, listRes] = await Promise.all([
      apiClient.getMe(),
      apiClient.listAdminEntries(entryType.value),
    ]);
    me.value = meRes.user;
    items.value = listRes.items;
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Failed to load entries";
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
      message.value = "All translations are already pre-rendered at latest version.";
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

    message.value = `Re-rendered ${count} translation(s) with full browser Shiki/KaTeX/Mermaid.`;
    await loadEntries();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Batch re-render failed";
  } finally {
    rerendering.value = false;
  }
}
</script>

<template>
  <AdminShell v-if="me" :user="me" :title="entryType === 'page' ? 'Custom Pages' : 'Entries'">
    <div class="space-y-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <RinButton variant="secondary" size="sm" :disabled="rerendering" @click="handleBatchRerender">
            <RefreshCw class="w-3.5 h-3.5" />
            <span>{{ rerendering ? "Re-rendering..." : "Re-render Stale Translations" }}</span>
          </RinButton>
        </div>

        <RouterLink :to="`/entries/new?type=${entryType}`">
          <RinButton size="sm">
            <FilePlus2 class="w-3.5 h-3.5" />
            <span>New {{ entryType === "page" ? "Page" : "Post" }}</span>
          </RinButton>
        </RouterLink>
      </div>

      <p v-if="message" class="rounded-[var(--rin-radius-md)] border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-600 dark:text-emerald-400">
        {{ message }}
      </p>
      <p v-if="errorMsg" class="rounded-[var(--rin-radius-md)] border border-[var(--rin-danger)]/30 bg-[var(--rin-danger)]/10 px-4 py-2 text-xs text-[var(--rin-danger)]">
        {{ errorMsg }}
      </p>

      <div v-if="loading" class="text-xs text-[var(--rin-text-muted)]">Loading...</div>
      <RinEmptyState
        v-else-if="items.length === 0"
        :title="`No ${entryType}s yet`"
        description="Create your first multi-lingual entry with full Markdown, KaTeX, and Mermaid."
      />
      <RinCard v-else variant="elevated" padding="none">
        <div class="divide-y divide-[var(--rin-border)]">
          <div
            v-for="item in items"
            :key="item.id"
            class="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
          >
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <RouterLink :to="`/entries/${item.id}`" class="text-sm font-semibold hover:underline">
                  {{ item.translations[0]?.title || item.slug }}
                </RouterLink>
                <RinBadge :tone="item.status === 'published' ? 'success' : 'muted'">
                  {{ item.status }}
                </RinBadge>
                <RinBadge v-if="item.pinned" tone="accent">Pinned</RinBadge>
              </div>
              <div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--rin-text-muted)]">
                <code>/{{ item.type === "post" ? "post/" : "" }}{{ item.slug }}</code>
                <span>·</span>
                <span>{{ item.authorName }}</span>
                <span>·</span>
                <RinBadge
                  v-for="tr in item.translations"
                  :key="tr.locale"
                  :tone="tr.renderMode === 'browser-full' ? 'default' : 'warning'"
                >
                  {{ tr.locale }} ({{ tr.renderMode === "browser-full" ? "full" : "fallback" }})
                </RinBadge>
              </div>
            </div>

            <div class="flex items-center gap-1">
              <RouterLink :to="`/entries/${item.id}`">
                <RinButton variant="ghost" size="sm">
                  <Pencil class="w-4 h-4" />
                </RinButton>
              </RouterLink>
              <RinButton variant="ghost" size="sm" @click="handleDelete(item.id)">
                <Trash2 class="w-4 h-4 text-[var(--rin-danger)]" />
              </RinButton>
            </div>
          </div>
        </div>
      </RinCard>
    </div>
  </AdminShell>
</template>
