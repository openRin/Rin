<script setup lang="ts">
import type { ThemeMetadata, ThemeSettingValues, UserDTO } from "@rin/contracts";
import { RinBadge, RinButton, RinCard } from "@rin/ui";
import { computed, onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";

const me = ref<UserDTO | null>(null);
const themes = ref<ThemeMetadata[]>([]);
const activeThemeId = ref("next");
const formValues = ref<ThemeSettingValues>({});
const saving = ref(false);
const message = ref("");
const errorMsg = ref("");

const selectedTheme = computed(
  () => themes.value.find((t) => t.id === activeThemeId.value) ?? themes.value[0],
);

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
  const [meRes, settingsRes] = await Promise.all([apiClient.getMe(), apiClient.getAdminSettings()]);
  me.value = meRes.user;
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
    message.value = `Theme "${activeThemeId.value}" and settings saved.`;
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Failed to save theme";
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <AdminShell v-if="me" :user="me" title="Themes & Appearance">
    <div class="space-y-6">
      <p v-if="message" class="rounded-[var(--rin-radius-md)] border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-600 dark:text-emerald-400">
        {{ message }}
      </p>
      <p v-if="errorMsg" class="rounded-[var(--rin-radius-md)] border border-[var(--rin-danger)]/30 bg-[var(--rin-danger)]/10 px-4 py-2 text-xs text-[var(--rin-danger)]">
        {{ errorMsg }}
      </p>

      <div class="grid gap-4 sm:grid-cols-2">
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
            <h3 class="text-sm font-semibold">{{ theme.name }}</h3>
            <RinBadge :tone="theme.id === activeThemeId ? 'accent' : 'muted'">
              {{ theme.id === activeThemeId ? "Selected" : `v${theme.version}` }}
            </RinBadge>
          </div>
          <p class="mt-1.5 text-xs text-[var(--rin-text-muted)]">{{ theme.description }}</p>
        </RinCard>
      </div>

      <RinCard v-if="selectedTheme" variant="elevated" padding="md">
        <div class="flex items-center justify-between mb-4">
          <h2 class="text-sm font-semibold">{{ selectedTheme.name }} — Settings</h2>
          <RinButton size="sm" :disabled="saving" @click="handleSave">
            {{ saving ? "Saving..." : "Apply Theme & Settings" }}
          </RinButton>
        </div>

        <div class="space-y-4">
          <div
            v-for="field in selectedTheme.settingsSchema"
            :key="field.key"
            class="flex flex-col gap-1.5"
          >
            <label :for="`field-${field.key}`" class="text-xs font-medium">{{ field.label }}</label>
            <p v-if="field.description" class="text-[11px] text-[var(--rin-text-muted)]">
              {{ field.description }}
            </p>

            <input
              v-if="field.type === 'color'"
              :id="`field-${field.key}`"
              type="color"
              :value="String(formValues[field.key] ?? field.defaultValue)"
              class="h-9 w-24 rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] p-1 cursor-pointer"
              @input="formValues[field.key] = ($event.target as HTMLInputElement).value"
            />

            <select
              v-else-if="field.type === 'select'"
              :id="`field-${field.key}`"
              :value="String(formValues[field.key] ?? field.defaultValue)"
              class="h-9 rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] px-3 text-sm"
              @change="formValues[field.key] = ($event.target as HTMLSelectElement).value"
            >
              <option v-for="opt in field.options" :key="opt.value" :value="opt.value">
                {{ opt.label }}
              </option>
            </select>

            <label v-else-if="field.type === 'boolean'" class="inline-flex items-center gap-2 text-sm cursor-pointer">
              <input
                :id="`field-${field.key}`"
                type="checkbox"
                :checked="Boolean(formValues[field.key] ?? field.defaultValue)"
                @change="formValues[field.key] = ($event.target as HTMLInputElement).checked"
              />
              <span>Enabled</span>
            </label>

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
