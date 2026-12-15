<script setup lang="ts">
import { BUILTIN_FEATURE_MANIFESTS, type FeatureId, type ModuleStateMap } from "@rin/contracts";
import type { TranslationKey } from "@rin/i18n";
import { RinBadge, RinButton, RinCard } from "@rin/ui";
import { onMounted, ref } from "vue";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const { t } = useAdminI18n();
const modules = ref<ModuleStateMap | null>(null);
const saving = ref(false);
const message = ref("");

function getModuleLabel(id: string, fallback: string): string {
  const key = `adminModules.mod_${id.replaceAll("-", "_")}` as TranslationKey;
  const translated = t(key);
  return translated !== key ? translated : fallback;
}

onMounted(async () => {
  const settingsRes = await apiClient.getAdminSettings();
  modules.value = { ...settingsRes.modules };
});

async function toggleModule(id: FeatureId) {
  if (!modules.value) return;
  saving.value = true;
  message.value = "";
  const next = { ...modules.value, [id]: !modules.value[id] };
  try {
    await apiClient.updateModules({ modules: next });
    modules.value = next;
    message.value = t("adminModules.saved");
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="space-y-4">
      <p v-if="message" class="rounded-[var(--rin-radius-md)] border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-600 dark:text-emerald-400">
        {{ message }}
      </p>

      <div class="grid gap-4 sm:grid-cols-2">
        <RinCard v-for="feature in BUILTIN_FEATURE_MANIFESTS" :key="feature.id" variant="elevated" padding="md">
          <div class="flex items-center justify-between gap-4">
            <div class="flex items-center gap-2">
              <h3 class="text-sm font-semibold">{{ getModuleLabel(feature.id, feature.name) }}</h3>
              <RinBadge :tone="modules?.[feature.id] ? 'success' : 'muted'">
                {{ modules?.[feature.id] ? t("common.enabled") : t("common.disabled") }}
              </RinBadge>
            </div>

            <RinButton
              :variant="modules?.[feature.id] ? 'secondary' : 'primary'"
              size="sm"
              :disabled="saving"
              @click="toggleModule(feature.id)"
            >
              {{ modules?.[feature.id] ? t("common.disable") : t("common.enable") }}
            </RinButton>
          </div>
        </RinCard>
      </div>
    </div>
</template>
