<script setup lang="ts">
import { AdminSkeleton, coreApi, toastApiError, useAdminI18n } from "@openrin/admin-sdk";
import {
  AiTranslateDialog,
  type ExistingTargetContent,
  MarkdownEditor,
  type TranslateApplyPayload,
} from "@openrin/blog-admin";
import {
  LOCALE_LABELS,
  type MomentDTO,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openrin/contracts";
import {
  confirmDialog,
  RinButton,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinRow,
  toast,
} from "@openrin/ui";
import { ArrowLeft, Languages, Plus, Send, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { momentsApi } from "./api.ts";

interface MomentLocaleDraft {
  locale: SupportedLocale;
  contentMd: string;
}

const route = useRoute();
const router = useRouter();
const { t } = useAdminI18n();

const momentId = computed(() => {
  const raw = route.params.id;
  if (!raw) return null;
  const num = Number.parseInt(String(raw), 10);
  return Number.isFinite(num) ? num : null;
});

const loading = ref(true);
const saving = ref(false);
const translateDialogOpen = ref(false);

const defaultLocale = ref<SupportedLocale>("zh-CN");
const enabledLocales = ref<SupportedLocale[]>([...SUPPORTED_LOCALES]);
const activeLocale = ref<SupportedLocale>("zh-CN");
const drafts = ref<MomentLocaleDraft[]>([{ locale: "zh-CN", contentMd: "" }]);
const existingMedia = ref<string[]>([]);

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

function populateFromMoment(m: MomentDTO) {
  existingMedia.value = [...m.media];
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
}

async function loadMoment() {
  loading.value = true;
  try {
    const bootstrap = await coreApi.getSiteBootstrap();
    defaultLocale.value = bootstrap.site.i18n.defaultLocale;
    enabledLocales.value = bootstrap.site.i18n.enabledLocales;

    if (momentId.value) {
      const cached = momentsApi.peekMoment(momentId.value);
      const moment = cached ?? (await momentsApi.getMoment(momentId.value));
      populateFromMoment(moment);
    } else {
      existingMedia.value = [];
      activeLocale.value = defaultLocale.value;
      drafts.value = [{ locale: defaultLocale.value, contentMd: "" }];
    }
  } catch (err) {
    toastApiError(err, t("adminMoments.loadFailed"));
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void loadMoment();
});

watch(momentId, (nextId, prevId) => {
  if (nextId !== prevId) void loadMoment();
});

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

const moreMenuItems = computed<RinDropdownMenuItem[]>(() => {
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
    const translations: Record<string, { contentMd: string }> = {};
    for (const draft of drafts.value) {
      const trimmed = draft.contentMd.trim();
      if (!trimmed) continue;
      translations[draft.locale] = { contentMd: trimmed };
    }

    const payload = {
      contentMd: primaryMd,
      media: existingMedia.value,
      translations,
    };

    if (momentId.value) {
      await momentsApi.updateMoment(momentId.value, payload);
    } else {
      await momentsApi.createMoment(payload);
    }
    await router.push("/moments");
  } catch (err) {
    toastApiError(err, t("adminMoments.saveFailed"));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div>
    <AdminSkeleton v-if="loading" variant="editor" />
    <RinColumn v-else :gap="5">
      <RinRow :gap="3" align="center" justify="between" wrap>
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

        <RinRow :gap="2" align="center" wrap>
          <RinButton variant="secondary" size="sm" :disabled="saving" @click="void router.push('/moments')">
            <ArrowLeft :size="14" />
            <span>{{ t("common.cancel") }}</span>
          </RinButton>
          <RinButton
            v-if="canTranslate"
            variant="secondary"
            size="sm"
            :disabled="saving"
            @click="openTranslateDialog"
          >
            <Languages :size="14" />
            <span>{{ t("adminEditor.aiTranslate") }}</span>
          </RinButton>
          <RinButton size="sm" :disabled="saving" @click="void submit()">
            <Send :size="14" />
            <span>{{ momentId ? t("adminMoments.update") : t("adminMoments.publish") }}</span>
          </RinButton>
          <RinDropdownMenu
            v-if="moreMenuItems.length > 0"
            :items="moreMenuItems"
            :aria-label="t('common.moreActions')"
          />
        </RinRow>
      </RinRow>

      <MarkdownEditor
        v-if="currentDraft"
        :key="currentDraft.locale"
        :model-value="currentDraft.contentMd"
        :placeholder="t('adminMoments.placeholder')"
        @update:model-value="currentDraft.contentMd = $event"
      />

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
    </RinColumn>
  </div>
</template>
