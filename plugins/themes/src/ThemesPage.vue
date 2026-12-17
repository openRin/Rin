<script setup lang="ts">
import {
  AdminSkeleton,
  coreApi as apiClient,
  toastApiError,
  useAdminI18n,
} from "@openrin/admin-sdk";
import {
  type AdminSettingsResponse,
  resolveLocalizedMetadata,
  type ThemeMetadata,
  type ThemeSettingValues,
} from "@openrin/contracts";
import type { TranslationKey } from "@openrin/i18n";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinEmptyState,
  RinGrid,
  RinInput,
  RinRow,
  RinSelect,
  type RinSelectOption,
  RinTextarea,
  toast,
} from "@openrin/ui";
import { Puzzle } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";

const { t, locale } = useAdminI18n();
const router = useRouter();

const themes = ref<ThemeMetadata[]>([]);
const appliedThemeId = ref("classic");
const selectedThemeId = ref("classic");
const draftSettingsByTheme = ref<Record<string, ThemeSettingValues>>({});
const searchQuery = ref("");
const saving = ref(false);

function translateOrFallback(key: string, fallback: string): string {
  const translated = t(key as TranslationKey);
  return translated !== key ? translated : fallback;
}

function getThemeName(theme: ThemeMetadata): string {
  const resolved = resolveLocalizedMetadata(theme, locale.value);
  if (resolved.name !== theme.name) return resolved.name;
  return translateOrFallback(`adminThemes.name_${theme.id}`, theme.name);
}

function getThemeDescription(theme: ThemeMetadata): string {
  return resolveLocalizedMetadata(theme, locale.value).description;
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

function buildThemeDefaults(
  theme: ThemeMetadata,
  existing?: ThemeSettingValues,
): ThemeSettingValues {
  const next: ThemeSettingValues = {};
  for (const field of theme.settingsSchema) {
    const val = existing?.[field.key];
    next[field.key] = val !== undefined ? val : field.defaultValue;
  }
  return next;
}

function hydrateFromSettings(res: AdminSettingsResponse, initial: boolean) {
  const sameThemeSet =
    themes.value.length === res.themes.length &&
    themes.value.every((item) => res.themes.some((next) => next.id === item.id));

  const resolvedActiveId = res.themes.some((item) => item.id === res.activeThemeId)
    ? res.activeThemeId
    : (res.themes[0]?.id ?? res.activeThemeId);

  if (initial || !sameThemeSet) {
    themes.value = [...res.themes].sort((a, b) => {
      if (a.id === resolvedActiveId) return -1;
      if (b.id === resolvedActiveId) return 1;
      return 0;
    });
  } else {
    const byId = new Map(res.themes.map((item) => [item.id, item]));
    themes.value = themes.value.map((item) => byId.get(item.id) ?? item);
  }

  appliedThemeId.value = resolvedActiveId;

  const hasSelected = res.themes.some((item) => item.id === selectedThemeId.value);
  if (initial || !hasSelected) {
    selectedThemeId.value = resolvedActiveId;
  }

  const nextDrafts = { ...draftSettingsByTheme.value };
  for (const theme of res.themes) {
    if (theme.id === resolvedActiveId && !nextDrafts[theme.id]) {
      nextDrafts[theme.id] = buildThemeDefaults(theme, res.themeSettings);
    } else if (!nextDrafts[theme.id]) {
      nextDrafts[theme.id] = buildThemeDefaults(theme);
    }
  }
  draftSettingsByTheme.value = nextDrafts;
}

const cachedSettings = apiClient.peekAdminSettings();
const loading = ref(!cachedSettings);
if (cachedSettings) {
  hydrateFromSettings(cachedSettings, true);
}

onMounted(async () => {
  try {
    const settingsRes = await apiClient.getAdminSettings();
    hydrateFromSettings(settingsRes, themes.value.length === 0);
  } finally {
    loading.value = false;
  }
});

const selectedTheme = computed(
  () => themes.value.find((item) => item.id === selectedThemeId.value) ?? themes.value[0],
);

const isSelectedApplied = computed(() => selectedTheme.value?.id === appliedThemeId.value);

const showSearch = computed(() => themes.value.length >= 6);

const filteredThemes = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return themes.value;
  return themes.value.filter((theme) => {
    const haystack = [getThemeName(theme), theme.id, theme.author ?? "", getThemeDescription(theme)]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
});

const currentValues = computed<ThemeSettingValues>(() => {
  const theme = selectedTheme.value;
  if (!theme) return {};
  return draftSettingsByTheme.value[theme.id] ?? buildThemeDefaults(theme);
});

function selectTheme(theme: ThemeMetadata) {
  selectedThemeId.value = theme.id;
  if (!draftSettingsByTheme.value[theme.id]) {
    draftSettingsByTheme.value = {
      ...draftSettingsByTheme.value,
      [theme.id]: buildThemeDefaults(theme),
    };
  }
}

function setFieldValue(key: string, value: string | number | boolean) {
  const theme = selectedTheme.value;
  if (!theme) return;
  draftSettingsByTheme.value = {
    ...draftSettingsByTheme.value,
    [theme.id]: {
      ...currentValues.value,
      [key]: value,
    },
  };
}

function safeHexColor(value: unknown, fallback: string): string {
  const text = String(value ?? "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(text) ? text : fallback;
}

async function handleSave() {
  const theme = selectedTheme.value;
  if (!theme) return;
  saving.value = true;
  try {
    await apiClient.updateTheme({
      activeThemeId: theme.id,
      themeSettings: { ...currentValues.value },
    });
    appliedThemeId.value = theme.id;
    toast.success(t("adminThemes.saved", { name: getThemeName(theme) }));
  } catch (err) {
    toastApiError(err, t("adminThemes.saveFailed"));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <AdminSkeleton v-if="loading && themes.length === 0" variant="form" />
  <div v-else class="admin-themes-layout">
    <RinCard variant="elevated" padding="none" class="admin-theme-rail">
      <div class="admin-theme-rail-header">
        <RinColumn :gap="3">
          <h2 class="rin-text" data-size="xs" data-weight="semibold" data-tone="muted">
            {{ t("adminThemes.installedCount", { count: themes.length }) }}
          </h2>
          <RinInput
            v-if="showSearch"
            v-model="searchQuery"
            type="search"
            :placeholder="t('adminThemes.searchPlaceholder')"
          />
        </RinColumn>
      </div>

      <div class="admin-theme-list" role="listbox" :aria-label="t('adminThemes.title')">
        <button
          v-for="theme in filteredThemes"
          :key="theme.id"
          type="button"
          role="option"
          class="admin-theme-item"
          :aria-selected="theme.id === selectedTheme?.id"
          :data-selected="theme.id === selectedTheme?.id ? 'true' : undefined"
          @click="selectTheme(theme)"
        >
          <RinColumn :gap="1">
            <RinRow :gap="2" align="center" justify="between">
              <span class="admin-theme-item-name rin-text" data-truncate="true">
                {{ getThemeName(theme) }}
              </span>
              <RinBadge v-if="theme.id === appliedThemeId" tone="success">
                {{ t("adminThemes.selected") }}
              </RinBadge>
            </RinRow>
            <span class="rin-text" data-size="xs" data-tone="muted" data-truncate="true">
              v{{ theme.version }}<template v-if="theme.author"> · {{ theme.author }}</template>
            </span>
          </RinColumn>
        </button>

        <p
          v-if="filteredThemes.length === 0"
          class="admin-theme-empty rin-text"
          data-size="xs"
          data-tone="muted"
        >
          {{ t("adminThemes.noMatches") }}
        </p>
      </div>

      <div class="admin-theme-rail-footer">
        <RinButton
          size="sm"
          variant="secondary"
          class="admin-theme-manage-btn"
          @click="router.push('/modules?tab=community&manage=1')"
        >
          <Puzzle :size="14" />
          {{ t("adminThemes.manageCommunity") }}
        </RinButton>
      </div>
    </RinCard>

    <RinCard v-if="selectedTheme" variant="elevated" padding="md">
      <RinColumn :gap="5">
        <div class="admin-theme-detail-header">
          <RinRow align="start" justify="between" :gap="4" wrap>
            <RinColumn :gap="1" class="admin-theme-detail-meta">
              <RinRow :gap="2" align="center" wrap>
                <h2 class="rin-text" data-size="lg" data-weight="semibold">
                  {{ getThemeName(selectedTheme) }}
                </h2>
                <RinBadge :tone="isSelectedApplied ? 'success' : 'muted'">
                  {{ isSelectedApplied ? t("adminThemes.selected") : t("adminThemes.notApplied") }}
                </RinBadge>
              </RinRow>
              <span class="rin-text" data-size="xs" data-tone="muted">
                v{{ selectedTheme.version }}
                <template v-if="selectedTheme.author"> · {{ selectedTheme.author }}</template>
              </span>
              <p
                v-if="getThemeDescription(selectedTheme)"
                class="rin-text"
                data-size="sm"
                data-tone="muted"
              >
                {{ getThemeDescription(selectedTheme) }}
              </p>
            </RinColumn>

            <RinButton size="sm" :disabled="saving" @click="handleSave">
              {{
                saving
                  ? t("adminThemes.saving")
                  : isSelectedApplied
                    ? t("adminThemes.saveSettings")
                    : t("adminThemes.activateAndSave")
              }}
            </RinButton>
          </RinRow>
        </div>

        <RinEmptyState
          v-if="selectedTheme.settingsSchema.length === 0"
          :title="t('adminThemes.noSettings')"
        />

        <RinGrid v-else :cols="2" :gap="4">
          <div
            v-for="field in selectedTheme.settingsSchema"
            :key="field.key"
            class="rin-field"
            :class="{ 'admin-theme-field-wide': field.type === 'textarea' }"
          >
            <label :for="`field-${field.key}`" class="rin-field-label">
              {{ getFieldLabel(field.key, field.label) }}
            </label>

            <div v-if="field.type === 'color'" class="admin-theme-color-row">
              <input
                :id="`field-${field.key}`"
                type="color"
                :value="safeHexColor(currentValues[field.key], String(field.defaultValue))"
                class="admin-theme-color-swatch"
                @input="setFieldValue(field.key, ($event.target as HTMLInputElement).value)"
              />
              <RinInput
                :model-value="String(currentValues[field.key] ?? field.defaultValue)"
                class="admin-theme-color-input"
                @update:model-value="setFieldValue(field.key, $event)"
              />
            </div>

            <RinSelect
              v-else-if="field.type === 'select'"
              :id="`field-${field.key}`"
              :model-value="String(currentValues[field.key] ?? field.defaultValue)"
              :options="getFieldOptions(field.options)"
              @update:model-value="setFieldValue(field.key, $event)"
            />

            <div v-else-if="field.type === 'boolean'" class="admin-theme-checkbox-wrap">
              <RinCheckbox
                :id="`field-${field.key}`"
                :model-value="Boolean(currentValues[field.key] ?? field.defaultValue)"
                :label="t('common.enabled')"
                @update:model-value="setFieldValue(field.key, $event)"
              />
            </div>

            <RinTextarea
              v-else-if="field.type === 'textarea'"
              :id="`field-${field.key}`"
              :rows="3"
              :model-value="String(currentValues[field.key] ?? field.defaultValue)"
              @update:model-value="setFieldValue(field.key, $event)"
            />

            <input
              v-else-if="field.type === 'number'"
              :id="`field-${field.key}`"
              type="number"
              :min="field.min"
              :max="field.max"
              :step="field.step"
              :value="Number(currentValues[field.key] ?? field.defaultValue)"
              class="rin-input"
              @input="setFieldValue(field.key, Number(($event.target as HTMLInputElement).value))"
            />

            <RinInput
              v-else
              :id="`field-${field.key}`"
              :model-value="String(currentValues[field.key] ?? field.defaultValue)"
              @update:model-value="setFieldValue(field.key, $event)"
            />

            <p v-if="field.description" class="rin-text" data-size="xs" data-tone="muted">
              {{ field.description }}
            </p>
          </div>
        </RinGrid>
      </RinColumn>
    </RinCard>
  </div>
</template>
