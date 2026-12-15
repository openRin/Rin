<script setup lang="ts">
import {
  LOCALE_LABELS,
  type MomentDTO,
  type MomentTranslationsMap,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  type UserDTO,
} from "@rin/contracts";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinEmptyState,
  RinInput,
  RinSelect,
  type RinSelectOption,
} from "@rin/ui";
import { Languages, Pencil, Plus, Send, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { compileMarkdownInBrowser } from "../lib/markdown-renderer.ts";
import { ensureCurrentUser } from "../lib/session.ts";

interface MomentLocaleDraft {
  locale: SupportedLocale;
  contentMd: string;
}

const { t } = useAdminI18n();
const me = ref<UserDTO | null>(null);
const items = ref<MomentDTO[]>([]);
const loading = ref(true);
const saving = ref(false);
const aiTranslating = ref(false);
const errorMsg = ref("");
const successMsg = ref("");

const defaultLocale = ref<SupportedLocale>("zh-CN");
const enabledLocales = ref<SupportedLocale[]>([...SUPPORTED_LOCALES]);
const activeLocale = ref<SupportedLocale>("zh-CN");
const translateTarget = ref<SupportedLocale>("en");

const editingId = ref<number | null>(null);
const drafts = ref<MomentLocaleDraft[]>([{ locale: "zh-CN", contentMd: "" }]);
const mediaUrlsText = ref("");

const currentDraft = computed(() => drafts.value.find((d) => d.locale === activeLocale.value));

const unusedLocales = computed(() =>
  enabledLocales.value.filter((loc) => !drafts.value.some((d) => d.locale === loc)),
);

const translateTargetOptions = computed<RinSelectOption[]>(() =>
  enabledLocales.value
    .filter((loc) => loc !== activeLocale.value)
    .map((loc) => ({ value: loc, label: LOCALE_LABELS[loc] })),
);

function syncTranslateTarget() {
  const validTargets = enabledLocales.value.filter((loc) => loc !== activeLocale.value);
  if (validTargets.length > 0 && !validTargets.includes(translateTarget.value)) {
    translateTarget.value = validTargets[0]!;
  }
}

watch([activeLocale, enabledLocales], syncTranslateTarget, { immediate: true });

async function load() {
  loading.value = true;
  errorMsg.value = "";
  try {
    const res = await apiClient.listMoments(50, 0);
    items.value = res.items;
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminMoments.loadFailed");
  } finally {
    loading.value = false;
  }
}

function addDraftLocale(loc: SupportedLocale) {
  if (!drafts.value.some((d) => d.locale === loc)) {
    drafts.value.push({ locale: loc, contentMd: "" });
  }
  activeLocale.value = loc;
}

function removeDraftLocale(loc: SupportedLocale) {
  if (drafts.value.length <= 1 || loc === defaultLocale.value) return;
  drafts.value = drafts.value.filter((d) => d.locale !== loc);
  activeLocale.value = drafts.value[0]?.locale ?? defaultLocale.value;
}

function resetForm() {
  editingId.value = null;
  mediaUrlsText.value = "";
  activeLocale.value = defaultLocale.value;
  drafts.value = [{ locale: defaultLocale.value, contentMd: "" }];
  syncTranslateTarget();
}

onMounted(async () => {
  try {
    const [currentUser, bootstrap] = await Promise.all([
      ensureCurrentUser(),
      apiClient.getSiteBootstrap(),
    ]);
    me.value = currentUser;
    defaultLocale.value = bootstrap.site.i18n.defaultLocale;
    enabledLocales.value = bootstrap.site.i18n.enabledLocales;
    resetForm();
    await load();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminMoments.authFailed");
    loading.value = false;
  }
});

function startEdit(m: MomentDTO) {
  editingId.value = m.id;
  mediaUrlsText.value = m.media.join(", ");
  successMsg.value = "";
  errorMsg.value = "";

  const defaultContent = m.translations?.[defaultLocale.value]?.contentMd ?? m.contentMd;
  const nextDrafts: MomentLocaleDraft[] = [
    { locale: defaultLocale.value, contentMd: defaultContent },
  ];
  for (const [loc, tr] of Object.entries(m.translations ?? {})) {
    if (
      loc !== defaultLocale.value &&
      SUPPORTED_LOCALES.includes(loc as SupportedLocale) &&
      tr?.contentMd
    ) {
      nextDrafts.push({ locale: loc as SupportedLocale, contentMd: tr.contentMd });
    }
  }
  drafts.value = nextDrafts;
  activeLocale.value = defaultLocale.value;
  syncTranslateTarget();
}

async function translateCurrentMoment() {
  const src = currentDraft.value;
  if (!src || !src.contentMd.trim()) {
    errorMsg.value = t("adminEditor.translateEmpty");
    return;
  }
  const targetLoc = translateTarget.value;
  if (!targetLoc || targetLoc === src.locale) return;

  aiTranslating.value = true;
  errorMsg.value = "";
  successMsg.value = "";
  try {
    const res = await apiClient.aiTranslate({
      kind: "moment",
      sourceLocale: src.locale,
      targetLocale: targetLoc,
      contentMd: src.contentMd,
    });
    if (!res.ok) {
      errorMsg.value = res.reason ?? t("adminEditor.translateFailed");
      return;
    }
    addDraftLocale(targetLoc);
    const dest = drafts.value.find((d) => d.locale === targetLoc);
    if (dest) {
      dest.contentMd = res.contentMd ?? "";
    }
    successMsg.value = t("adminEditor.translatedNotice");
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminEditor.translateFailed");
  } finally {
    aiTranslating.value = false;
  }
}

async function submit() {
  const primaryDraft =
    drafts.value.find((d) => d.locale === defaultLocale.value) ?? drafts.value[0];
  const fallbackDraft = drafts.value.find((d) => d.contentMd.trim().length > 0);
  const primaryMd = (primaryDraft?.contentMd.trim() || fallbackDraft?.contentMd.trim()) ?? "";
  if (!primaryMd) {
    errorMsg.value = t("adminEditor.translateEmpty");
    return;
  }

  saving.value = true;
  errorMsg.value = "";
  successMsg.value = "";
  try {
    const primaryCompiled = await compileMarkdownInBrowser(primaryMd);
    const translations: MomentTranslationsMap = {};
    for (const draft of drafts.value) {
      const trimmed = draft.contentMd.trim();
      if (!trimmed) continue;
      const compiledHtml =
        trimmed === primaryMd
          ? primaryCompiled.renderedHtml
          : (await compileMarkdownInBrowser(trimmed)).renderedHtml;
      translations[draft.locale] = {
        contentMd: trimmed,
        renderedHtml: compiledHtml,
      };
    }

    const media = mediaUrlsText.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const payload = {
      contentMd: primaryMd,
      renderedHtml: primaryCompiled.renderedHtml,
      media,
      translations,
    };

    if (editingId.value) {
      await apiClient.updateMoment(editingId.value, payload);
    } else {
      await apiClient.createMoment(payload);
    }
    resetForm();
    await load();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminMoments.saveFailed");
  } finally {
    saving.value = false;
  }
}

async function remove(id: number) {
  await apiClient.deleteMoment(id);
  await load();
}

function getMomentLocales(m: MomentDTO): SupportedLocale[] {
  return Object.keys(m.translations ?? {}).filter((loc) =>
    SUPPORTED_LOCALES.includes(loc as SupportedLocale),
  ) as SupportedLocale[];
}
</script>

<template>
  <AdminShell v-if="me" :user="me" :title="t('adminMoments.title')">
    <div class="space-y-6">
      <RinCard variant="elevated" padding="md">
        <form class="space-y-3" @submit.prevent="submit">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="text-xs font-semibold text-[var(--rin-text)]">
              {{ editingId ? t("adminMoments.editTitle", { id: editingId }) : t("adminMoments.newTitle") }}
            </div>
            <div v-if="translateTargetOptions.length > 0" class="flex items-center gap-1.5">
              <div class="w-32">
                <RinSelect
                  id="m-translate-target"
                  size="sm"
                  :model-value="translateTarget"
                  :options="translateTargetOptions"
                  @update:model-value="translateTarget = $event as SupportedLocale"
                />
              </div>
              <RinButton
                type="button"
                variant="secondary"
                size="sm"
                :disabled="aiTranslating || saving"
                @click="translateCurrentMoment"
              >
                <Languages class="w-3.5 h-3.5" />
                <span>{{ aiTranslating ? t("adminEditor.translating") : t("adminEditor.aiTranslate") }}</span>
              </RinButton>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button
              v-for="draft in drafts"
              :key="draft.locale"
              type="button"
              :class="[
                'px-2.5 py-1 rounded-[var(--rin-radius-md)] text-xs font-medium border flex items-center gap-1.5 cursor-pointer',
                draft.locale === activeLocale
                  ? 'border-[var(--rin-accent)] bg-[var(--rin-surface)] text-[var(--rin-text)]'
                  : 'border-[var(--rin-border)] bg-[var(--rin-surface-muted)] text-[var(--rin-text-muted)]',
              ]"
              @click="activeLocale = draft.locale"
            >
              <span>{{ LOCALE_LABELS[draft.locale] }}</span>
              <Trash2
                v-if="drafts.length > 1 && draft.locale !== defaultLocale"
                class="w-3 h-3 opacity-60 hover:text-[var(--rin-danger)]"
                @click.stop="removeDraftLocale(draft.locale)"
              />
            </button>

            <button
              v-for="loc in unusedLocales"
              :key="loc"
              type="button"
              class="px-2 py-1 rounded-[var(--rin-radius-md)] border border-dashed border-[var(--rin-border)] text-xs text-[var(--rin-text-muted)] hover:text-[var(--rin-text)] flex items-center gap-1 cursor-pointer"
              @click="addDraftLocale(loc)"
            >
              <Plus class="w-3 h-3" />
              <span>{{ LOCALE_LABELS[loc] }}</span>
            </button>
          </div>

          <textarea
            v-if="currentDraft"
            v-model="currentDraft.contentMd"
            rows="3"
            :placeholder="t('adminMoments.placeholder')"
            class="w-full rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-bg)] px-3 py-2 text-sm text-[var(--rin-text)] focus:outline-none focus:border-[var(--rin-accent)]"
          />

          <p
            v-if="successMsg"
            class="rounded-[var(--rin-radius-md)] border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-600 dark:text-emerald-400"
          >
            {{ successMsg }}
          </p>

          <RinInput
            v-model="mediaUrlsText"
            :label="t('adminMoments.mediaUrls')"
            placeholder="https://example.com/a.jpg"
          />
          <div class="flex items-center justify-end gap-2">
            <RinButton v-if="editingId" type="button" variant="secondary" size="sm" @click="resetForm">
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton type="submit" size="sm" :disabled="saving">
              <Send class="w-3.5 h-3.5" />
              <span>{{ editingId ? t("adminMoments.update") : t("adminMoments.publish") }}</span>
            </RinButton>
          </div>
        </form>
      </RinCard>

      <p v-if="errorMsg" class="text-xs text-[var(--rin-danger)]">{{ errorMsg }}</p>

      <div v-if="loading" class="text-xs text-[var(--rin-text-muted)]">{{ t("common.loading") }}</div>
      <RinEmptyState v-else-if="items.length === 0" :title="t('adminMoments.empty')" />

      <div v-else class="space-y-3">
        <RinCard v-for="m in items" :key="m.id" variant="elevated" padding="md">
          <div class="flex items-start justify-between gap-4">
            <div class="min-w-0 flex-1 space-y-2">
              <div class="flex flex-wrap items-center gap-2 text-xs text-[var(--rin-text-muted)]">
                <span>{{ m.authorName }} · {{ m.createdAt.slice(0, 16).replace("T", " ") }}</span>
                <RinBadge v-for="loc in getMomentLocales(m)" :key="loc" tone="muted">
                  {{ LOCALE_LABELS[loc] }}
                </RinBadge>
              </div>
              <p class="text-sm text-[var(--rin-text)] whitespace-pre-wrap">{{ m.contentMd }}</p>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <RinButton size="sm" variant="ghost" :title="t('common.edit')" @click="startEdit(m)">
                <Pencil class="w-3.5 h-3.5" />
              </RinButton>
              <RinButton size="sm" variant="ghost" :title="t('common.delete')" @click="remove(m.id)">
                <Trash2 class="w-3.5 h-3.5 text-[var(--rin-danger)]" />
              </RinButton>
            </div>
          </div>
        </RinCard>
      </div>
    </div>
  </AdminShell>
</template>
