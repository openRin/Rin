<script setup lang="ts">
import {
  LOCALE_LABELS,
  type SearchHitDTO,
  type SearchResponseDTO,
  type SupportedLocale,
} from "@rin/contracts";
import { buildLocalizedPath, createTranslator } from "@rin/i18n";
import {
  RinAlert,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinEmptyState,
  RinInput,
  RinRow,
} from "@rin/ui";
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
  <RinColumn :gap="6">
    <form class="rin-search-form" @submit.prevent="runSearch(query)">
      <RinRow :gap="2" align="center">
        <div class="rin-search-input-wrap rin-search-input">
          <RinInput v-model="query" type="search" :placeholder="t('search.placeholder')" />
        </div>
        <RinButton type="submit" class="rin-search-submit" :disabled="loading">
          <Search width="16" height="16" />
          <span>{{ t("search.button") }}</span>
        </RinButton>
      </RinRow>
    </form>

    <RinAlert v-if="errorMsg" tone="error">{{ errorMsg }}</RinAlert>

    <span v-if="loading" class="rin-text" data-size="sm" data-tone="muted">
      {{ t("common.loading") }}
    </span>

    <template v-else-if="hasSearched">
      <span class="rin-text" data-size="xs" data-tone="muted">
        {{ t("search.resultsCount", { count: items.length }) }}
      </span>

      <RinEmptyState v-if="items.length === 0" :title="t('search.noResults', { query: query.trim() })" />

      <RinColumn v-else :gap="3" class="rin-search-results">
        <a
          v-for="hit in items"
          :key="`${hit.entryId}-${hit.locale}`"
          :href="buildEntryHref(hit)"
          class="rin-search-card"
        >
          <RinCard variant="elevated" padding="md" interactive>
            <RinColumn :gap="2">
              <RinRow :gap="2" align="center" justify="between">
                <RinRow :gap="2" align="center">
                  <RinBadge tone="muted">{{ hit.type === "page" ? t("adminEditor.typePage") : t("adminEditor.typePost") }}</RinBadge>
                  <RinBadge tone="muted">{{ LOCALE_LABELS[hit.locale] }}</RinBadge>
                </RinRow>
                <time v-if="hit.publishedAt" class="rin-text" data-size="xs" data-tone="muted">
                  {{ hit.publishedAt.slice(0, 10) }}
                </time>
              </RinRow>
              <h2 class="rin-text" data-size="md" data-weight="semibold">{{ hit.title }}</h2>
              <p class="rin-text" data-size="sm" data-tone="muted" data-clamp="2">
                {{ hit.snippet || hit.summary }}
              </p>
            </RinColumn>
          </RinCard>
        </a>
      </RinColumn>
    </template>
  </RinColumn>
</template>
