<script setup lang="ts">
import {
  type EntryStatus,
  type EntryType,
  LOCALE_LABELS,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  type UpsertTranslationInput,
  type UserDTO,
} from "@rin/contracts";
import type { CompiledMarkdownResult } from "@rin/markdown/browser";
import { RinBadge, RinButton, RinCard, RinInput } from "@rin/ui";
import { Plus, Save, Sparkles, Trash2 } from "lucide-vue-next";
import { computed, onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import AdminShell from "../components/AdminShell.vue";
import MarkdownEditor from "../components/MarkdownEditor.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { compileMarkdownInBrowser } from "../lib/markdown-renderer.ts";

interface EditableTranslation {
  locale: SupportedLocale;
  title: string;
  summary: string;
  aiSummary: string;
  contentMd: string;
  compiled: CompiledMarkdownResult | null;
}

const route = useRoute();
const router = useRouter();

const entryId = computed(() => {
  const raw = route.params.id;
  if (!raw || raw === "new") return null;
  const num = Number.parseInt(String(raw), 10);
  return Number.isFinite(num) ? num : null;
});

const me = ref<UserDTO | null>(null);
const enabledLocales = ref<SupportedLocale[]>([...SUPPORTED_LOCALES]);
const activeLocale = ref<SupportedLocale>("zh-CN");

const slug = ref("");
const type = ref<EntryType>(route.query.type === "page" ? "page" : "post");
const status = ref<EntryStatus>("draft");
const pinned = ref(false);
const listed = ref(true);
const coverImage = ref("");
const tagsText = ref("");

const translations = reactive<EditableTranslation[]>([]);
const loading = ref(true);
const saving = ref(false);
const aiGenerating = ref(false);
const errorMsg = ref("");
const successMsg = ref("");

const currentTranslation = computed(() =>
  translations.find((tr) => tr.locale === activeLocale.value),
);

const unusedLocales = computed(() =>
  enabledLocales.value.filter((loc) => !translations.some((tr) => tr.locale === loc)),
);

onMounted(async () => {
  try {
    const [meRes, bootstrap] = await Promise.all([apiClient.getMe(), apiClient.getSiteBootstrap()]);
    me.value = meRes.user;
    enabledLocales.value = bootstrap.site.i18n.enabledLocales;

    if (entryId.value) {
      const detail = await apiClient.getAdminEntry(entryId.value);
      slug.value = detail.slug;
      type.value = detail.type;
      status.value = detail.status;
      pinned.value = detail.pinned;
      listed.value = detail.listed;
      coverImage.value = detail.coverImage ?? "";
      tagsText.value = detail.tagSlugs.join(", ");

      for (const tr of detail.translations) {
        translations.push({
          locale: tr.locale,
          title: tr.title,
          summary: tr.summary,
          aiSummary: tr.aiSummary ?? "",
          contentMd: tr.contentMd,
          compiled: null,
        });
      }
      if (translations[0]) {
        activeLocale.value = translations[0].locale;
      }
    } else {
      const def = bootstrap.site.i18n.defaultLocale;
      activeLocale.value = def;
      translations.push({
        locale: def,
        title: "",
        summary: "",
        aiSummary: "",
        contentMd: "",
        compiled: null,
      });
    }
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Failed to load entry";
  } finally {
    loading.value = false;
  }
});

function addTranslation(loc: SupportedLocale) {
  if (!translations.some((tr) => tr.locale === loc)) {
    translations.push({
      locale: loc,
      title: "",
      summary: "",
      aiSummary: "",
      contentMd: "",
      compiled: null,
    });
  }
  activeLocale.value = loc;
}

function removeTranslation(loc: SupportedLocale) {
  if (translations.length <= 1) return;
  const idx = translations.findIndex((tr) => tr.locale === loc);
  if (idx !== -1) {
    translations.splice(idx, 1);
    activeLocale.value = translations[0]!.locale;
  }
}

function handleCompiled(result: CompiledMarkdownResult) {
  if (currentTranslation.value) {
    currentTranslation.value.compiled = result;
  }
}

function autoGenerateSlug() {
  if (slug.value.trim()) return;
  const firstTitle = translations[0]?.title ?? "";
  const generated = firstTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  slug.value = generated || `post-${Date.now()}`;
}

async function handleSave(targetStatus?: EntryStatus) {
  if (targetStatus) {
    status.value = targetStatus;
  }
  autoGenerateSlug();

  errorMsg.value = "";
  successMsg.value = "";
  saving.value = true;

  try {
    const compiledTranslations: UpsertTranslationInput[] = [];
    for (const tr of translations) {
      const compiled = tr.compiled ?? (await compileMarkdownInBrowser(tr.contentMd));
      compiledTranslations.push({
        locale: tr.locale,
        title: tr.title || slug.value,
        summary: tr.summary,
        contentMd: tr.contentMd,
        renderedHtml: compiled.renderedHtml,
        toc: compiled.toc,
        features: compiled.features,
        renderVersion: compiled.renderVersion,
        renderMode: compiled.renderMode,
      });
    }

    const payload = {
      slug: slug.value.trim(),
      type: type.value,
      status: status.value,
      pinned: pinned.value,
      listed: listed.value,
      coverImage: coverImage.value.trim() || null,
      tagSlugs: tagsText.value
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
      translations: compiledTranslations,
    };

    if (entryId.value) {
      await apiClient.updateEntry(entryId.value, payload);
      successMsg.value = "Saved & pre-rendered successfully.";
    } else {
      const created = await apiClient.createEntry(payload);
      await router.replace(`/entries/${created.id}`);
      successMsg.value = "Entry created.";
    }
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Failed to save entry";
  } finally {
    saving.value = false;
  }
}

async function generateAiSummary() {
  if (!entryId.value || !currentTranslation.value) return;
  aiGenerating.value = true;
  errorMsg.value = "";
  successMsg.value = "";
  try {
    const res = await apiClient.generateAiSummary(entryId.value, currentTranslation.value.locale);
    if (res.queued) {
      successMsg.value = "AI summary queued in background worker.";
    } else if (res.ok && res.aiSummary) {
      currentTranslation.value.aiSummary = res.aiSummary;
      successMsg.value = "AI summary generated and saved.";
    } else {
      errorMsg.value = res.reason ?? "Failed to generate AI summary";
    }
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Failed to generate AI summary";
  } finally {
    aiGenerating.value = false;
  }
}
</script>

<template>
  <AdminShell v-if="me" :user="me" :title="entryId ? 'Edit Entry' : 'New Entry'">
    <div v-if="loading" class="text-xs text-[var(--rin-text-muted)]">Loading...</div>
    <div v-else class="space-y-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2">
          <button
            v-for="tr in translations"
            :key="tr.locale"
            type="button"
            :class="[
              'px-3 py-1.5 rounded-[var(--rin-radius-md)] text-xs font-medium border flex items-center gap-1.5 cursor-pointer',
              tr.locale === activeLocale
                ? 'border-[var(--rin-accent)] bg-[var(--rin-surface)] text-[var(--rin-text)]'
                : 'border-[var(--rin-border)] bg-[var(--rin-surface-muted)] text-[var(--rin-text-muted)]',
            ]"
            @click="activeLocale = tr.locale"
          >
            <span>{{ LOCALE_LABELS[tr.locale] }}</span>
            <Trash2
              v-if="translations.length > 1"
              class="w-3 h-3 opacity-60 hover:text-[var(--rin-danger)]"
              @click.stop="removeTranslation(tr.locale)"
            />
          </button>

          <button
            v-for="loc in unusedLocales"
            :key="loc"
            type="button"
            class="px-2.5 py-1.5 rounded-[var(--rin-radius-md)] border border-dashed border-[var(--rin-border)] text-xs text-[var(--rin-text-muted)] hover:text-[var(--rin-text)] flex items-center gap-1 cursor-pointer"
            @click="addTranslation(loc)"
          >
            <Plus class="w-3 h-3" />
            <span>{{ loc }}</span>
          </button>
        </div>

        <div class="flex items-center gap-2">
          <RinBadge :tone="status === 'published' ? 'success' : 'muted'">{{ status }}</RinBadge>
          <RinButton
            v-if="entryId"
            variant="secondary"
            size="sm"
            :disabled="aiGenerating"
            @click="generateAiSummary"
          >
            <Sparkles class="w-3.5 h-3.5" />
            <span>{{ aiGenerating ? "Summarizing..." : "AI Summary" }}</span>
          </RinButton>
          <RinButton variant="secondary" size="sm" :disabled="saving" @click="handleSave()">
            <Save class="w-3.5 h-3.5" />
            <span>Save</span>
          </RinButton>
          <RinButton size="sm" :disabled="saving" @click="handleSave('published')">
            Publish
          </RinButton>
        </div>
      </div>

      <p v-if="errorMsg" class="rounded-[var(--rin-radius-md)] border border-[var(--rin-danger)]/30 bg-[var(--rin-danger)]/10 px-4 py-2 text-xs text-[var(--rin-danger)]">
        {{ errorMsg }}
      </p>
      <p v-if="successMsg" class="rounded-[var(--rin-radius-md)] border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-600 dark:text-emerald-400">
        {{ successMsg }}
      </p>

      <RinCard variant="elevated" padding="md" class="space-y-4">
        <div class="grid gap-4 sm:grid-cols-4">
          <RinInput id="e-slug" v-model="slug" label="Slug (URL)" placeholder="my-first-post" />
          <RinInput id="e-tags" v-model="tagsText" label="Tags (comma-separated)" placeholder="astro, cloudflare" />
          <div class="flex flex-col gap-1.5">
            <label for="e-type" class="text-xs font-medium">Type</label>
            <select
              id="e-type"
              v-model="type"
              class="h-9 rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] px-3 text-sm"
            >
              <option value="post">Post</option>
              <option value="page">Custom Page</option>
            </select>
          </div>
          <div class="flex flex-col gap-1.5">
            <label for="e-status" class="text-xs font-medium">Status</label>
            <select
              id="e-status"
              v-model="status"
              class="h-9 rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] px-3 text-sm"
            >
              <option value="draft">Draft</option>
              <option value="published">Published</option>
              <option value="archived">Archived</option>
            </select>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-6">
          <RinInput id="e-cover" v-model="coverImage" label="Cover Image URL" class="flex-1 min-w-56" />
          <label class="inline-flex items-center gap-2 text-xs pt-5 cursor-pointer">
            <input v-model="pinned" type="checkbox" />
            <span>Pinned</span>
          </label>
          <label class="inline-flex items-center gap-2 text-xs pt-5 cursor-pointer">
            <input v-model="listed" type="checkbox" />
            <span>Listed in public feeds</span>
          </label>
        </div>
      </RinCard>

      <template v-if="currentTranslation">
        <RinCard variant="elevated" padding="md" class="space-y-4">
          <RinInput
            id="t-title"
            v-model="currentTranslation.title"
            :label="`Title (${currentTranslation.locale})`"
            required
          />
          <RinInput
            id="t-summary"
            v-model="currentTranslation.summary"
            :label="`Summary (${currentTranslation.locale})`"
          />
          <div
            v-if="currentTranslation.aiSummary"
            class="rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface-muted)] p-3 text-xs"
          >
            <span class="font-semibold">AI Summary:</span> {{ currentTranslation.aiSummary }}
          </div>
        </RinCard>

        <MarkdownEditor
          :key="currentTranslation.locale"
          v-model="currentTranslation.contentMd"
          @compiled="handleCompiled"
        />
      </template>
    </div>
  </AdminShell>
</template>
