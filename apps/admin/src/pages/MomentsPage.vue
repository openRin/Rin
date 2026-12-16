<script setup lang="ts">
import {
  LOCALE_LABELS,
  type MomentDTO,
  type MomentTranslationsMap,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openrin/contracts";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinDialog,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinInput,
  RinRow,
  RinTextarea,
  toast,
} from "@openrin/ui";
import { Languages, Pencil, Plus, Send, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import AdminListState from "../components/AdminListState.vue";
import AiTranslateDialog, {
  type ExistingTargetContent,
  type TranslateApplyPayload,
} from "../components/AiTranslateDialog.vue";
import { useCachedList } from "../composables/useCachedList.ts";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { compileMarkdownInBrowser } from "../lib/markdown-renderer.ts";
import { toastApiError } from "../lib/ui-utils.ts";

interface MomentLocaleDraft {
  locale: SupportedLocale;
  contentMd: string;
}

const { t } = useAdminI18n();
const saving = ref(false);
const translateDialogOpen = ref(false);

const { items, loading, hasLoaded, load, optimisticRemove } = useCachedList<MomentDTO>({
  peek: () => apiClient.peekMoments(50, 0)?.items,
  fetch: async () => (await apiClient.listMoments(50, 0)).items,
  errorMessage: () => t("adminMoments.loadFailed"),
});

const defaultLocale = ref<SupportedLocale>("zh-CN");
const enabledLocales = ref<SupportedLocale[]>([...SUPPORTED_LOCALES]);
const activeLocale = ref<SupportedLocale>("zh-CN");

const editingId = ref<number | null>(null);
const dialogOpen = ref(false);
const drafts = ref<MomentLocaleDraft[]>([{ locale: "zh-CN", contentMd: "" }]);
const mediaUrlsText = ref("");

const currentDraft = computed(() => drafts.value.find((d) => d.locale === activeLocale.value));

const unusedLocales = computed(() =>
  enabledLocales.value.filter((loc) => !drafts.value.some((d) => d.locale === loc)),
);

const canTranslate = computed(() => enabledLocales.value.some((loc) => loc !== activeLocale.value));

const existingTranslateTargets = computed<Partial<Record<SupportedLocale, ExistingTargetContent>>>(
  () => {
    const map: Partial<Record<SupportedLocale, ExistingTargetContent>> = {};
    for (const draft of drafts.value) {
      map[draft.locale] = { contentMd: draft.contentMd };
    }
    return map;
  },
);

const cachedBootstrap = apiClient.peekSiteBootstrap();
if (cachedBootstrap) {
  defaultLocale.value = cachedBootstrap.site.i18n.defaultLocale;
  enabledLocales.value = cachedBootstrap.site.i18n.enabledLocales;
  resetForm();
  dialogOpen.value = false;
}

function addDraftLocale(loc: SupportedLocale, activate = true) {
  if (!drafts.value.some((d) => d.locale === loc)) {
    drafts.value.push({ locale: loc, contentMd: "" });
  }
  if (activate) {
    activeLocale.value = loc;
  }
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
    toastApiError(err, t("adminMoments.authFailed"));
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
  dialogOpen.value = true;
}

function openTranslateDialog() {
  const src = currentDraft.value;
  if (!src?.contentMd.trim()) {
    toast.error(t("adminEditor.translateEmpty"));
    return;
  }
  translateDialogOpen.value = true;
}

function applyTranslatedMoment(payload: TranslateApplyPayload) {
  addDraftLocale(payload.locale, false);
  const dest = drafts.value.find((d) => d.locale === payload.locale);
  if (dest) {
    dest.contentMd = payload.contentMd;
  }
}

async function submit() {
  if (saving.value) return;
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
    toastApiError(err, t("adminMoments.saveFailed"));
  } finally {
    saving.value = false;
  }
}

async function remove(id: number) {
  await optimisticRemove(id, () => apiClient.deleteMoment(id), {
    fallbackError: t("common.error"),
  });
}

async function confirmRemove(m: MomentDTO) {
  const ok = await confirmDialog({
    title: t("adminConfirm.deleteMomentTitle"),
    description: t("adminConfirm.deleteMomentDesc"),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    await remove(m.id);
  }
}

function getMomentMenuItems(m: MomentDTO): RinDropdownMenuItem[] {
  return [
    {
      id: "edit",
      label: t("common.edit"),
      icon: Pencil,
      onSelect: () => {
        startEdit(m);
      },
    },
    {
      id: "delete",
      label: t("common.delete"),
      icon: Trash2,
      tone: "danger",
      onSelect: () => {
        void confirmRemove(m);
      },
    },
  ];
}

async function confirmRemoveActiveDraftLocale() {
  const loc = activeLocale.value;
  const ok = await confirmDialog({
    title: t("adminConfirm.removeLocaleTitle"),
    description: t("adminConfirm.removeLocaleDesc", { locale: LOCALE_LABELS[loc] }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    removeDraftLocale(loc);
  }
}

const dialogMoreMenuItems = computed<RinDropdownMenuItem[]>(() => {
  if (drafts.value.length <= 1 || activeLocale.value === defaultLocale.value) {
    return [];
  }
  return [
    {
      id: "remove-locale",
      label: t("adminConfirm.removeCurrentLocale", { locale: LOCALE_LABELS[activeLocale.value] }),
      icon: Trash2,
      tone: "danger",
      onSelect: () => {
        void confirmRemoveActiveDraftLocale();
      },
    },
  ];
});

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
          <RinRow v-if="canTranslate || dialogMoreMenuItems.length > 0" :gap="2" align="center" justify="end">
            <RinButton
              v-if="canTranslate"
              type="button"
              variant="secondary"
              size="sm"
              :disabled="saving"
              @click="openTranslateDialog"
            >
              <Languages :size="14" />
              <span>{{ t("adminEditor.aiTranslate") }}</span>
            </RinButton>
            <RinDropdownMenu
              v-if="dialogMoreMenuItems.length > 0"
              :items="dialogMoreMenuItems"
              :aria-label="t('common.moreActions')"
            />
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

    <AiTranslateDialog
      v-if="currentDraft"
      v-model:open="translateDialogOpen"
      kind="moment"
      :source-locale="currentDraft.locale"
      :source-content-md="currentDraft.contentMd"
      :enabled-locales="enabledLocales"
      :existing-targets="existingTranslateTargets"
      @apply="applyTranslatedMoment"
    />

    <AdminListState
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="items.length === 0"
      :loading-text="t('common.loading')"
      :empty-title="t('adminMoments.empty')"
    >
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
            <RinDropdownMenu :items="getMomentMenuItems(m)" :aria-label="t('common.moreActions')" />
          </RinRow>
        </RinRow>
      </RinCard>
    </AdminListState>
  </RinColumn>
</template>
