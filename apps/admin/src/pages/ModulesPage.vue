<script setup lang="ts">
import { BUILTIN_FEATURE_MANIFESTS, type FeatureId, type ModuleStateMap } from "@rin/contracts";
import type { TranslationKey } from "@rin/i18n";
import { RinAlert, RinBadge, RinButton, RinCard, RinColumn, RinGrid, RinRow } from "@rin/ui";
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
  <RinColumn :gap="4">
    <RinAlert v-if="message" tone="success">{{ message }}</RinAlert>

    <RinGrid :cols="2" :gap="4">
      <RinCard v-for="feature in BUILTIN_FEATURE_MANIFESTS" :key="feature.id" variant="elevated" padding="md">
        <RinRow :gap="4" align="center" justify="between">
          <RinRow :gap="2" align="center">
            <h3 class="rin-text" data-size="sm" data-weight="semibold">{{ getModuleLabel(feature.id, feature.name) }}</h3>
            <RinBadge :tone="modules?.[feature.id] ? 'success' : 'muted'">
              {{ modules?.[feature.id] ? t("common.enabled") : t("common.disabled") }}
            </RinBadge>
          </RinRow>

          <RinButton
            :variant="modules?.[feature.id] ? 'secondary' : 'primary'"
            size="sm"
            :disabled="saving"
            @click="toggleModule(feature.id)"
          >
            {{ modules?.[feature.id] ? t("common.disable") : t("common.enable") }}
          </RinButton>
        </RinRow>
      </RinCard>
    </RinGrid>
  </RinColumn>
</template>
