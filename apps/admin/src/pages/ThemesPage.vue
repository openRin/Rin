<script setup lang="ts">
import type { ThemeMetadata, ThemeSettingValues, UserDTO } from "@rin/contracts";
import type { TranslationKey } from "@rin/i18n";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinSelect,
  type RinSelectOption,
} from "@rin/ui";
import { computed, onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { ensureCurrentUser } from "../lib/session.ts";

const { t } = useAdminI18n();
const me = ref<UserDTO | null>(null);
const themes = ref<ThemeMetadata[]>([]);
const activeThemeId = ref("next");
const formValues = ref<ThemeSettingValues>({});
const saving = ref(false);
const message = ref("");
const errorMsg = ref("");

const selectedTheme = computed(
  () => themes.value.find((item) => item.id === activeThemeId.value) ?? themes.value[0],
);

function translateOrFallback(key: string, fallback: string): string {
  const translated = t(key as TranslationKey);
  return translated !== key ? translated : fallback;
}

function getThemeName(theme: ThemeMetadata): string {
  return translateOrFallback(`adminThemes.name_${theme.id}`, theme.name);
}

function getFieldLabel(key: string, fallback: string): string {
  return translateOrFallback(`adminThemes.field_${key}`, fallback);
}

function getFieldOptions(options: readonly { label: string; value: string }[]): RinSelectOption[] {
  return options.map((opt) => ({
    value: opt.value,
    label: translateOrFallback(`adminThemes.opt_${opt.value}`, opt.label),
  }));
}

function syncSchemaDefaults(theme: ThemeMetadata | undefined, existing: ThemeSettingValues) {
  if (!theme) return;
  const next: ThemeSettingValues = {};
  for (const field of theme.settingsSchema) {
    const val = existing[field.key];
    next[field.key] = val !== undefined ? val : field.defaultValue;
  }
  formValues.value = next;
}

onMounted(async () => {
  const [currentUser, settingsRes] = await Promise.all([
    ensureCurrentUser(),
    apiClient.getAdminSettings(),
  ]);
  me.value = currentUser;
  themes.value = settingsRes.themes;
  activeThemeId.value = settingsRes.activeThemeId;
  syncSchemaDefaults(selectedTheme.value, settingsRes.themeSettings);
});

function selectTheme(theme: ThemeMetadata) {
  activeThemeId.value = theme.id;
  syncSchemaDefaults(theme, {});
}

async function handleSave() {
  saving.value = true;
  message.value = "";
  errorMsg.value = "";
  try {
    await apiClient.updateTheme({
      activeThemeId: activeThemeId.value,
      themeSettings: formValues.value,
    });
    const name = selectedTheme.value ? getThemeName(selectedTheme.value) : activeThemeId.value;
    message.value = t("adminThemes.saved", { name });
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminThemes.saveFailed");
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <AdminShell v-if="me" :user="me" :title="t('adminThemes.title')">
    <div class="space-y-6">
      <p v-if="message" class="rounded-[var(--rin-radius-md)] border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-600 dark:text-emerald-400">
        {{ message }}
      </p>
      <p v-if="errorMsg" class="rounded-[var(--rin-radius-md)] border border-[var(--rin-danger)]/30 bg-[var(--rin-danger)]/10 px-4 py-2 text-xs text-[var(--rin-danger)]">
        {{ errorMsg }}
      </p>

      <div class="grid gap-4 sm:grid-cols-3">
        <RinCard
          v-for="theme in themes"
          :key="theme.id"
          variant="elevated"
          padding="md"
          :class="[
            'cursor-pointer transition-all',
            theme.id === activeThemeId ? 'ring-2 ring-[var(--rin-accent)]' : 'opacity-85 hover:opacity-100',
          ]"
          @click="selectTheme(theme)"
        >
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-sm font-semibold">{{ getThemeName(theme) }}</h3>
            <RinBadge :tone="theme.id === activeThemeId ? 'accent' : 'muted'">
              {{ theme.id === activeThemeId ? t("adminThemes.selected") : `v${theme.version}` }}
            </RinBadge>
          </div>
        </RinCard>
      </div>

      <RinCard v-if="selectedTheme" variant="elevated" padding="md">
        <div class="flex items-center justify-between mb-4">
          <h2 class="text-sm font-semibold">
            {{ t("adminThemes.settingsTitle", { name: getThemeName(selectedTheme) }) }}
          </h2>
          <RinButton size="sm" :disabled="saving" @click="handleSave">
            {{ saving ? t("adminThemes.saving") : t("adminThemes.apply") }}
          </RinButton>
        </div>

        <div class="space-y-4">
          <div
            v-for="field in selectedTheme.settingsSchema"
            :key="field.key"
            class="flex flex-col gap-1.5"
          >
            <label :for="`field-${field.key}`" class="text-xs font-medium">
              {{ getFieldLabel(field.key, field.label) }}
            </label>

            <input
              v-if="field.type === 'color'"
              :id="`field-${field.key}`"
              type="color"
              :value="String(formValues[field.key] ?? field.defaultValue)"
              class="h-9 w-24 rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] p-1 cursor-pointer"
              @input="formValues[field.key] = ($event.target as HTMLInputElement).value"
            />

            <RinSelect
              v-else-if="field.type === 'select'"
              :id="`field-${field.key}`"
              :model-value="String(formValues[field.key] ?? field.defaultValue)"
              :options="getFieldOptions(field.options)"
              @update:model-value="formValues[field.key] = $event"
            />

            <RinCheckbox
              v-else-if="field.type === 'boolean'"
              :id="`field-${field.key}`"
              :model-value="Boolean(formValues[field.key] ?? field.defaultValue)"
              :label="t('common.enabled')"
              @update:model-value="formValues[field.key] = $event"
            />

            <textarea
              v-else-if="field.type === 'textarea'"
              :id="`field-${field.key}`"
              rows="3"
              :value="String(formValues[field.key] ?? field.defaultValue)"
              class="rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] p-2.5 text-sm"
              @input="formValues[field.key] = ($event.target as HTMLTextAreaElement).value"
            />

            <input
              v-else-if="field.type === 'number'"
              :id="`field-${field.key}`"
              type="number"
              :min="field.min"
              :max="field.max"
              :step="field.step"
              :value="Number(formValues[field.key] ?? field.defaultValue)"
              class="h-9 w-40 rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] px-3 text-sm"
              @input="formValues[field.key] = Number(($event.target as HTMLInputElement).value)"
            />

            <input
              v-else
              :id="`field-${field.key}`"
              type="text"
              :value="String(formValues[field.key] ?? field.defaultValue)"
              class="h-9 rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] px-3 text-sm"
              @input="formValues[field.key] = ($event.target as HTMLInputElement).value"
            />
          </div>
        </div>
      </RinCard>
    </div>
  </AdminShell>
</template>
