<script setup lang="ts">
import {
  LOCALE_LABELS,
  type SearchHitDTO,
  type SearchResponseDTO,
  type SupportedLocale,
} from "@rin/contracts";
import { buildLocalizedPath, createTranslator } from "@rin/i18n";
import { RinBadge, RinButton, RinCard, RinEmptyState, RinInput } from "@rin/ui";
import { Search } from "lucide-vue-next";
import { onMounted, ref, watch } from "vue";

const props = defineProps<{
  locale: SupportedLocale;
  defaultLocale: SupportedLocale;
  initialQuery?: string;
}>();

const t = createTranslator(props.locale);
const query = ref(props.initialQuery ?? "");
const items = ref<SearchHitDTO[]>([]);
const loading = ref(false);
const hasSearched = ref(false);
const errorMsg = ref("");

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let requestSeq = 0;

async function runSearch(rawQuery: string) {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    items.value = [];
    hasSearched.value = false;
    loading.value = false;
    return;
  }

  const seq = ++requestSeq;
  loading.value = true;
  errorMsg.value = "";
  try {
    const params = new URLSearchParams({
      q: trimmed,
      locale: props.locale,
    });
    const res = await fetch(`/api/v1/search?${params.toString()}`);
    if (!res.ok) {
      throw new Error(`Search failed (${res.status})`);
    }
    const data = (await res.json()) as SearchResponseDTO;
    if (seq === requestSeq) {
      items.value = data.items;
      hasSearched.value = true;
    }
  } catch (err) {
    if (seq === requestSeq) {
      errorMsg.value = err instanceof Error ? err.message : t("common.error");
    }
  } finally {
    if (seq === requestSeq) {
      loading.value = false;
    }
  }
}

watch(query, (nextVal) => {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    void runSearch(nextVal);
  }, 280);
});

onMounted(() => {
  if (query.value.trim()) {
    void runSearch(query.value);
  }
});

function buildEntryHref(hit: SearchHitDTO): string {
  const basePath = hit.type === "page" ? `/${hit.slug}` : `/post/${hit.slug}`;
  return buildLocalizedPath(basePath, props.locale, props.defaultLocale);
}
</script>

<template>
  <div class="space-y-6">
    <form class="rin-search-form flex gap-2" @submit.prevent="runSearch(query)">
      <div class="rin-search-input flex-1">
        <RinInput v-model="query" type="search" :placeholder="t('search.placeholder')" />
      </div>
      <RinButton type="submit" class="rin-search-submit" :disabled="loading">
        <Search class="w-4 h-4" />
        <span>{{ t("search.button") }}</span>
      </RinButton>
    </form>

    <div v-if="errorMsg" class="text-xs text-[var(--rin-danger)]">{{ errorMsg }}</div>

    <div v-if="loading" class="text-sm text-[var(--rin-text-muted)]">
      {{ t("common.loading") }}
    </div>

    <template v-else-if="hasSearched">
      <div class="text-xs text-[var(--rin-text-muted)]">
        {{ t("search.resultsCount", { count: items.length }) }}
      </div>

      <RinEmptyState v-if="items.length === 0" :title="t('search.noResults', { query: query.trim() })" />

      <div v-else class="rin-search-results space-y-3">
        <a
          v-for="hit in items"
          :key="`${hit.entryId}-${hit.locale}`"
          :href="buildEntryHref(hit)"
          class="rin-search-card block"
        >
          <RinCard variant="elevated" padding="md" class="hover:border-[var(--rin-accent)] transition-colors">
            <div class="flex items-center justify-between gap-2 text-xs text-[var(--rin-text-muted)]">
              <div class="flex items-center gap-2">
                <RinBadge tone="muted">{{ hit.type === "page" ? t("adminEditor.typePage") : t("adminEditor.typePost") }}</RinBadge>
                <RinBadge tone="muted">{{ LOCALE_LABELS[hit.locale] }}</RinBadge>
              </div>
              <time v-if="hit.publishedAt">{{ hit.publishedAt.slice(0, 10) }}</time>
            </div>
            <h2 class="mt-2 text-base font-semibold text-[var(--rin-text)]">{{ hit.title }}</h2>
            <p class="mt-1 text-sm text-[var(--rin-text-muted)] line-clamp-2">
              {{ hit.snippet || hit.summary }}
            </p>
          </RinCard>
        </a>
      </div>
    </template>
  </div>
</template>
