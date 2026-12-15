<script setup lang="ts">
import {
  BUILTIN_FEATURE_MANIFESTS,
  type FeatureManifest,
  type ModuleStateMap,
} from "@rin/contracts";
import type { TranslationKey } from "@rin/i18n";
import { RinBadge, RinButton, RinCard, RinColumn, RinGrid, RinRow, toast } from "@rin/ui";
import { onMounted, ref } from "vue";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const { t } = useAdminI18n();
const manifests = ref<FeatureManifest[]>([...BUILTIN_FEATURE_MANIFESTS]);
const modules = ref<ModuleStateMap | null>(null);
const saving = ref(false);

function getModuleLabel(feature: FeatureManifest): string {
  if (feature.community) return feature.name;
  const key = `adminModules.mod_${feature.id.replaceAll("-", "_")}` as TranslationKey;
  const translated = t(key);
  return translated !== key ? translated : feature.name;
}

onMounted(async () => {
  const settingsRes = await apiClient.getAdminSettings();
  if (settingsRes.moduleManifests && settingsRes.moduleManifests.length > 0) {
    manifests.value = settingsRes.moduleManifests;
  }
  modules.value = { ...settingsRes.modules };
});

async function toggleModule(id: string) {
  if (!modules.value) return;
  saving.value = true;
  const next = { ...modules.value, [id]: !modules.value[id] };
  try {
    await apiClient.updateModules({ modules: next });
    modules.value = next;
    toast.success(t("adminModules.saved"));
  } catch {
    toast.error(t("common.error"));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <RinColumn :gap="4">
    <RinGrid :cols="2" :gap="4">
      <RinCard v-for="feature in manifests" :key="feature.id" variant="elevated" padding="md">
        <RinRow :gap="4" align="center" justify="between">
          <RinColumn :gap="1" style="min-width: 0;">
            <RinRow :gap="2" align="center" wrap>
              <h3 class="rin-text" data-size="sm" data-weight="semibold">{{ getModuleLabel(feature) }}</h3>
              <RinBadge :tone="modules?.[feature.id] ? 'success' : 'muted'">
                {{ modules?.[feature.id] ? t("common.enabled") : t("common.disabled") }}
              </RinBadge>
              <RinBadge v-if="feature.community" tone="accent">
                {{ t("adminModules.communityBadge") }}
              </RinBadge>
            </RinRow>
            <span v-if="feature.community && feature.description" class="rin-text" data-size="xs" data-tone="muted" data-truncate="true">
              {{ feature.description }}
            </span>
          </RinColumn>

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
