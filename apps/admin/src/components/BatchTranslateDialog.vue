<script setup lang="ts">
import {
  type AdminEntryListItemDTO,
  type BatchTranslateEntriesResponse,
  type EntryType,
  LOCALE_LABELS,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openrin/contracts";
import { RinBadge, RinButton, RinCheckbox, RinColumn, RinDialog, RinRow, toast } from "@openrin/ui";
import { Languages } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const props = defineProps<{
  open: boolean;
  entries: readonly AdminEntryListItemDTO[];
  entryType: EntryType;
  scopedEntry?: AdminEntryListItemDTO | null;
  enabledLocales: readonly SupportedLocale[];
  defaultLocale: SupportedLocale;
  queueBound: boolean;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  started: [res: BatchTranslateEntriesResponse];
}>();

const { t } = useAdminI18n();
const selectedLocales = ref<SupportedLocale[]>([]);
const overwrite = ref(false);
const submitting = ref(false);

const availableLocales = computed<readonly SupportedLocale[]>(() =>
  props.enabledLocales.length > 1 ? props.enabledLocales : SUPPORTED_LOCALES,
);

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    overwrite.value = false;
    selectedLocales.value = availableLocales.value.filter((loc) => loc !== props.defaultLocale);
    if (selectedLocales.value.length === 0) {
      selectedLocales.value = [...availableLocales.value];
    }
  },
);

function toggleLocale(loc: SupportedLocale, checked: boolean) {
  if (checked) {
    if (!selectedLocales.value.includes(loc)) {
      selectedLocales.value = [...selectedLocales.value, loc];
    }
  } else {
    selectedLocales.value = selectedLocales.value.filter((item) => item !== loc);
  }
}

const preview = computed(() => {
  const candidates = props.scopedEntry ? [props.scopedEntry] : props.entries;
  let tasks = 0;
  let entryCount = 0;
  for (const entry of candidates) {
    const existing = entry.translations.map((tr) => tr.locale);
    if (existing.length === 0) continue;
    const sourceLocale = existing.includes(props.defaultLocale)
      ? props.defaultLocale
      : existing[0]!;
    let entryTasks = 0;
    for (const target of selectedLocales.value) {
      if (target === sourceLocale) continue;
      if (!overwrite.value && existing.includes(target)) continue;
      entryTasks += 1;
    }
    if (entryTasks > 0) {
      tasks += entryTasks;
      entryCount += 1;
    }
  }
  return { tasks, entryCount };
});

async function handleSubmit() {
  if (selectedLocales.value.length === 0 || preview.value.tasks === 0) return;
  submitting.value = true;
  try {
    const res = await apiClient.startBatchTranslateEntries({
      entryIds: props.scopedEntry ? [props.scopedEntry.id] : undefined,
      type: props.scopedEntry ? undefined : props.entryType,
      targetLocales: selectedLocales.value,
      overwrite: overwrite.value,
    });
    if (res.queuedTasks === 0) {
      toast.info(t("adminEntries.batchTranslateNothingNeeded"));
    } else if (res.mode === "queue") {
      toast.success(t("adminEntries.batchTranslateStartedQueue", { count: res.queuedTasks }));
    } else {
      toast.success(t("adminEntries.batchTranslateStartedAsync", { count: res.queuedTasks }));
    }
    emit("started", res);
    emit("update:open", false);
  } catch (err) {
    toast.error(
      err instanceof ApiClientError ? err.message : t("adminEntries.batchTranslateFailed"),
    );
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <RinDialog
    :open="open"
    :title="t('adminEntries.batchTranslateTitle')"
    size="md"
    @update:open="emit('update:open', $event)"
  >
    <RinColumn :gap="4">
      <RinRow align="center" justify="between" wrap :gap="2">
        <span class="rin-text" data-size="sm" data-tone="muted">
          {{
            scopedEntry
              ? t("adminEntries.batchTranslateScopeSingle", {
                  title: scopedEntry.translations[0]?.title || scopedEntry.slug,
                })
              : t("adminEntries.batchTranslateScopeAll", {
                  type:
                    entryType === "page"
                      ? t("adminEditor.typePage")
                      : t("adminEditor.typePost"),
                })
          }}
        </span>
        <RinBadge :tone="queueBound ? 'success' : 'muted'">
          {{
            queueBound
              ? t("adminEntries.batchTranslateModeQueue")
              : t("adminEntries.batchTranslateModeAsync")
          }}
        </RinBadge>
      </RinRow>

      <RinColumn :gap="2">
        <span class="rin-field-label">{{ t("adminEntries.batchTranslateTargetLocales") }}</span>
        <RinRow :gap="4" wrap>
          <RinCheckbox
            v-for="loc in availableLocales"
            :key="loc"
            :id="`batch-loc-${loc}`"
            :model-value="selectedLocales.includes(loc)"
            :label="LOCALE_LABELS[loc]"
            @update:model-value="toggleLocale(loc, $event)"
          />
        </RinRow>
      </RinColumn>

      <RinCheckbox
        id="batch-overwrite"
        v-model="overwrite"
        :label="t('adminEntries.batchTranslateOverwrite')"
      />

      <span class="rin-text" data-size="xs" data-tone="muted">
        {{
          preview.tasks > 0
            ? t("adminEntries.batchTranslateSummary", {
                tasks: preview.tasks,
                entries: preview.entryCount,
              })
            : t("adminEntries.batchTranslateNothingNeeded")
        }}
      </span>

      <RinRow :gap="2" justify="end">
        <RinButton variant="secondary" @click="emit('update:open', false)">
          {{ t("common.cancel") }}
        </RinButton>
        <RinButton
          :disabled="submitting || selectedLocales.length === 0 || preview.tasks === 0"
          @click="handleSubmit"
        >
          <Languages :size="14" />
          <span>{{ t("adminEntries.batchTranslateStart") }}</span>
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>
