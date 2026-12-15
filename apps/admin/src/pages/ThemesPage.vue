<script setup lang="ts">
import type { ThemeMetadata, ThemeSettingValues } from "@openrin/contracts";
import type { TranslationKey } from "@openrin/i18n";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinGrid,
  RinRow,
  RinSelect,
  type RinSelectOption,
  toast,
} from "@openrin/ui";
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const { t } = useAdminI18n();
const router = useRouter();
const themes = ref<ThemeMetadata[]>([]);
const activeThemeId = ref("classic");
const formValues = ref<ThemeSettingValues>({});
const saving = ref(false);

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

const cachedSettings = apiClient.peekAdminSettings();
if (cachedSettings) {
  themes.value = cachedSettings.themes;
  activeThemeId.value = cachedSettings.activeThemeId;
  syncSchemaDefaults(selectedTheme.value, cachedSettings.themeSettings);
}

onMounted(async () => {
  const settingsRes = await apiClient.getAdminSettings();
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
  try {
    await apiClient.updateTheme({
      activeThemeId: activeThemeId.value,
      themeSettings: formValues.value,
    });
    const name = selectedTheme.value ? getThemeName(selectedTheme.value) : activeThemeId.value;
    toast.success(t("adminThemes.saved", { name }));
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminThemes.saveFailed"));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <RinColumn :gap="6">
    <RinRow justify="end">
      <RinButton size="sm" variant="secondary" @click="router.push('/modules')">
        {{ t("adminThemes.manageCommunity") }}
      </RinButton>
    </RinRow>
    <RinGrid :cols="2" :gap="4">
      <RinCard
        v-for="theme in themes"
        :key="theme.id"
        variant="elevated"
        padding="md"
        class="admin-theme-card"
        :data-active="theme.id === activeThemeId ? 'true' : undefined"
        @click="selectTheme(theme)"
      >
        <RinRow :gap="2" align="center" justify="between">
          <h3 class="rin-text" data-size="sm" data-weight="semibold">{{ getThemeName(theme) }}</h3>
          <RinBadge v-if="theme.id === activeThemeId" tone="accent">
            {{ t("adminThemes.selected") }}
          </RinBadge>
        </RinRow>
      </RinCard>
    </RinGrid>

    <RinCard v-if="selectedTheme" variant="elevated" padding="md">
      <RinColumn :gap="4">
        <RinRow align="center" justify="between">
          <h2 class="rin-text" data-size="sm" data-weight="semibold">
            {{ t("adminThemes.settingsTitle", { name: getThemeName(selectedTheme) }) }}
          </h2>
          <RinButton size="sm" :disabled="saving" @click="handleSave">
            {{ saving ? t("adminThemes.saving") : t("adminThemes.apply") }}
          </RinButton>
        </RinRow>

        <RinColumn :gap="4">
          <div
            v-for="field in selectedTheme.settingsSchema"
            :key="field.key"
            class="rin-field"
          >
            <label :for="`field-${field.key}`" class="rin-field-label">
              {{ getFieldLabel(field.key, field.label) }}
            </label>

            <input
              v-if="field.type === 'color'"
              :id="`field-${field.key}`"
              type="color"
              :value="String(formValues[field.key] ?? field.defaultValue)"
              class="rin-input"
              style="width: 6rem; padding: 0.25rem; cursor: pointer;"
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
              class="rin-textarea"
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
              class="rin-input"
              style="width: 10rem;"
              @input="formValues[field.key] = Number(($event.target as HTMLInputElement).value)"
            />

            <input
              v-else
              :id="`field-${field.key}`"
              type="text"
              :value="String(formValues[field.key] ?? field.defaultValue)"
              class="rin-input"
              @input="formValues[field.key] = ($event.target as HTMLInputElement).value"
            />
          </div>
        </RinColumn>
      </RinColumn>
    </RinCard>
  </RinColumn>
</template>
