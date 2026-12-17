<script setup lang="ts">
import { AdminSkeleton } from "@openrin/admin-sdk";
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
  RinTextarea,
} from "@openrin/ui";
import { Puzzle } from "lucide-vue-next";
import { safeHexColor, useThemesPage } from "./use-themes-page.ts";

const {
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
} = useThemesPage();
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
              <p v-if="getThemeDescription(selectedTheme)" class="rin-text" data-size="sm" data-tone="muted">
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
