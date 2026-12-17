import { coreApi as apiClient, toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import {
  type AdminSettingsResponse,
  resolveLocalizedMetadata,
  type ThemeMetadata,
  type ThemeSettingValues,
} from "@openrin/contracts";
import type { TranslationKey } from "@openrin/i18n";
import { type RinSelectOption, toast } from "@openrin/ui";
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";

export function safeHexColor(value: unknown, fallback: string): string {
  const text = String(value ?? "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(text) ? text : fallback;
}

export function buildThemeDefaults(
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

export function useThemesPage() {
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

  const getFieldLabel = (key: string, fallback: string) =>
    translateOrFallback(`adminThemes.field_${key}`, fallback);

  function getFieldOptions(
    options: readonly { label: string; value: string }[],
  ): RinSelectOption[] {
    return options.map((opt) => ({
      value: opt.value,
      label: translateOrFallback(`adminThemes.opt_${opt.value}`, opt.label),
    }));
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
    if (initial || !res.themes.some((item) => item.id === selectedThemeId.value)) {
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
  if (cachedSettings) hydrateFromSettings(cachedSettings, true);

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
    return themes.value.filter((theme) =>
      [getThemeName(theme), theme.id, theme.author ?? "", getThemeDescription(theme)]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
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
      [theme.id]: { ...currentValues.value, [key]: value },
    };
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

  return {
    t,
    router,
    themes,
    appliedThemeId,
    searchQuery,
    saving,
    loading,
    selectedTheme,
    isSelectedApplied,
    showSearch,
    filteredThemes,
    currentValues,
    getThemeName,
    getThemeDescription,
    getFieldLabel,
    getFieldOptions,
    selectTheme,
    setFieldValue,
    handleSave,
  };
}
