<script setup lang="ts">
import {
  LOCALE_LABELS,
  type MomentDTO,
  type MomentTranslationsMap,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@rin/contracts";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinDialog,
  RinEmptyState,
  RinInput,
  RinRow,
  RinSelect,
  type RinSelectOption,
  RinTextarea,
  toast,
} from "@rin/ui";
import { Languages, Pencil, Plus, Send, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { compileMarkdownInBrowser } from "../lib/markdown-renderer.ts";

interface MomentLocaleDraft {
  locale: SupportedLocale;
  contentMd: string;
}

const { t } = useAdminI18n();
const items = ref<MomentDTO[]>([]);
const loading = ref(true);
const saving = ref(false);
const aiTranslating = ref(false);

const defaultLocale = ref<SupportedLocale>("zh-CN");
const enabledLocales = ref<SupportedLocale[]>([...SUPPORTED_LOCALES]);
const activeLocale = ref<SupportedLocale>("zh-CN");
const translateTarget = ref<SupportedLocale>("en");

const editingId = ref<number | null>(null);
const dialogOpen = ref(false);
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
  try {
    const res = await apiClient.listMoments(50, 0);
    items.value = res.items;
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminMoments.loadFailed"));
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

function openCreateDialog() {
  resetForm();
  dialogOpen.value = true;
}

onMounted(async () => {
  try {
    const bootstrap = await apiClient.getSiteBootstrap();
    defaultLocale.value = bootstrap.site.i18n.defaultLocale;
    enabledLocales.value = bootstrap.site.i18n.enabledLocales;
    resetForm();
    dialogOpen.value = false;
    await load();
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminMoments.authFailed"));
    loading.value = false;
  }
});

function startEdit(m: MomentDTO) {
  editingId.value = m.id;
  mediaUrlsText.value = m.media.join(", ");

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
  dialogOpen.value = true;
}

async function translateCurrentMoment() {
  const src = currentDraft.value;
  if (!src || !src.contentMd.trim()) {
    toast.error(t("adminEditor.translateEmpty"));
    return;
  }
  const targetLoc = translateTarget.value;
  if (!targetLoc || targetLoc === src.locale) return;

  aiTranslating.value = true;
  try {
    const res = await apiClient.aiTranslate({
      kind: "moment",
      sourceLocale: src.locale,
      targetLocale: targetLoc,
      contentMd: src.contentMd,
    });
    if (!res.ok) {
      toast.error(res.reason ?? t("adminEditor.translateFailed"));
      return;
    }
    addDraftLocale(targetLoc);
    const dest = drafts.value.find((d) => d.locale === targetLoc);
    if (dest) {
      dest.contentMd = res.contentMd ?? "";
    }
    toast.success(t("adminEditor.translatedNotice"));
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminEditor.translateFailed"));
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
    toast.error(t("adminEditor.translateEmpty"));
    return;
  }

  saving.value = true;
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
    dialogOpen.value = false;
    await load();
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminMoments.saveFailed"));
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
  <RinColumn :gap="6">
    <RinRow justify="end">
      <RinButton size="sm" @click="openCreateDialog">
        <Plus :size="14" />
        <span>{{ t("adminMoments.newTitle") }}</span>
      </RinButton>
    </RinRow>

    <RinDialog
      v-model:open="dialogOpen"
      :title="editingId ? t('adminMoments.editTitle', { id: editingId }) : t('adminMoments.newTitle')"
      size="lg"
    >
      <form @submit.prevent="submit">
        <RinColumn :gap="3">
          <RinRow v-if="translateTargetOptions.length > 0" :gap="2" align="center" justify="end">
            <div class="admin-select-target">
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
              <Languages :size="14" />
              <span>{{ aiTranslating ? t("adminEditor.translating") : t("adminEditor.aiTranslate") }}</span>
            </RinButton>
          </RinRow>

          <RinRow :gap="2" align="center" wrap>
            <button
              v-for="draft in drafts"
              :key="draft.locale"
              type="button"
              class="admin-locale-tab"
              :data-active="draft.locale === activeLocale ? 'true' : undefined"
              @click="activeLocale = draft.locale"
            >
              <span>{{ LOCALE_LABELS[draft.locale] }}</span>
              <Trash2
                v-if="drafts.length > 1 && draft.locale !== defaultLocale"
                :size="12"
                style="opacity: 0.6;"
                @click.stop="removeDraftLocale(draft.locale)"
              />
            </button>

            <button
              v-for="loc in unusedLocales"
              :key="loc"
              type="button"
              class="admin-locale-tab"
              style="border-style: dashed;"
              @click="addDraftLocale(loc)"
            >
              <Plus :size="12" />
              <span>{{ LOCALE_LABELS[loc] }}</span>
            </button>
          </RinRow>

          <RinTextarea
            v-if="currentDraft"
            v-model="currentDraft.contentMd"
            :rows="4"
            :placeholder="t('adminMoments.placeholder')"
          />

          <RinInput
            v-model="mediaUrlsText"
            :label="t('adminMoments.mediaUrls')"
            placeholder="https://example.com/a.jpg"
          />
          <RinRow :gap="2" align="center" justify="end">
            <RinButton type="button" variant="secondary" size="sm" @click="dialogOpen = false">
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton type="submit" size="sm" :disabled="saving">
              <Send :size="14" />
              <span>{{ editingId ? t("adminMoments.update") : t("adminMoments.publish") }}</span>
            </RinButton>
          </RinRow>
        </RinColumn>
      </form>
    </RinDialog>

    <div v-if="loading" class="admin-loading">{{ t("common.loading") }}</div>
    <RinEmptyState v-else-if="items.length === 0" :title="t('adminMoments.empty')" />

    <RinColumn v-else :gap="3">
      <RinCard v-for="m in items" :key="m.id" variant="elevated" padding="md">
        <RinRow :gap="4" align="start" justify="between">
          <RinColumn :gap="2" style="min-width: 0; flex: 1 1 0%;">
            <RinRow :gap="2" align="center" wrap class="rin-text" data-size="xs" data-tone="muted">
              <span>{{ m.authorName }} · {{ m.createdAt.slice(0, 16).replace("T", " ") }}</span>
              <RinBadge v-for="loc in getMomentLocales(m)" :key="loc" tone="muted">
                {{ LOCALE_LABELS[loc] }}
              </RinBadge>
            </RinRow>
            <p class="rin-text" data-size="sm" style="white-space: pre-wrap;">{{ m.contentMd }}</p>
          </RinColumn>
          <RinRow :gap="1" align="center" style="flex-shrink: 0;">
            <RinButton size="sm" variant="ghost" :title="t('common.edit')" @click="startEdit(m)">
              <Pencil :size="14" />
            </RinButton>
            <RinButton size="sm" variant="ghost" :title="t('common.delete')" @click="remove(m.id)">
              <Trash2 :size="14" class="rin-text" data-tone="danger" />
            </RinButton>
          </RinRow>
        </RinRow>
      </RinCard>
    </RinColumn>
  </RinColumn>
</template>
