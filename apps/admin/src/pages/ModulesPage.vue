<script setup lang="ts">
import {
  BUILTIN_FEATURE_MANIFESTS,
  type FeatureManifest,
  type ModuleStateMap,
} from "@openrin/contracts";
import type { TranslationKey } from "@openrin/i18n";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinGrid,
  RinRow,
  toast,
} from "@openrin/ui";
import { Lock, PowerOff } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import AdminSkeleton from "../components/AdminSkeleton.vue";
import PluginDeploySection from "../components/PluginDeploySection.vue";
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

const cachedSettings = apiClient.peekAdminSettings();
if (cachedSettings) {
  if (cachedSettings.moduleManifests && cachedSettings.moduleManifests.length > 0) {
    manifests.value = cachedSettings.moduleManifests;
  }
  modules.value = { ...cachedSettings.modules };
}

async function refreshModules(force = false) {
  const settingsRes = await apiClient.getAdminSettings(force);
  if (settingsRes.moduleManifests && settingsRes.moduleManifests.length > 0) {
    manifests.value = settingsRes.moduleManifests;
  }
  modules.value = { ...settingsRes.modules };
}

onMounted(async () => {
  await refreshModules(false);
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

async function confirmDisableModule(feature: FeatureManifest) {
  const ok = await confirmDialog({
    title: t("adminConfirm.disableModuleTitle"),
    description: t("adminConfirm.disableModuleDesc", { name: getModuleLabel(feature) }),
    confirmLabel: t("common.disable"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    await toggleModule(feature.id);
  }
}

function getModuleMenuItems(feature: FeatureManifest): RinDropdownMenuItem[] {
  return [
    {
      id: "disable",
      label: t("common.disable"),
      icon: PowerOff,
      tone: "danger",
      disabled: saving.value,
      onSelect: () => {
        void confirmDisableModule(feature);
      },
    },
  ];
}
</script>

<template>
  <RinColumn :gap="4">
    <AdminSkeleton v-if="!modules" variant="grid" :cols="2" />
    <RinGrid v-else :cols="2" :gap="4">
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
              <RinBadge v-if="feature.locked" tone="warning">
                <Lock :size="12" />
                {{ t("adminModules.lockedBadge") }}
              </RinBadge>
            </RinRow>
            <span v-if="feature.community && feature.description" class="rin-text" data-size="xs" data-tone="muted" data-truncate="true">
              {{ feature.description }}
            </span>
          </RinColumn>

          <RinButton
            v-if="!modules?.[feature.id]"
            variant="primary"
            size="sm"
            :disabled="saving"
            @click="toggleModule(feature.id)"
          >
            {{ t("common.enable") }}
          </RinButton>
          <RinDropdownMenu
            v-else-if="!feature.locked"
            :items="getModuleMenuItems(feature)"
            :aria-label="t('common.moreActions')"
          />
        </RinRow>
      </RinCard>
    </RinGrid>

    <PluginDeploySection @deployed="refreshModules(true)" />
  </RinColumn>
</template>
