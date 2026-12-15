<script setup lang="ts">
import {
  BUILTIN_FEATURE_MANIFESTS,
  type FeatureId,
  type ModuleStateMap,
  type UserDTO,
} from "@rin/contracts";
import { RinBadge, RinButton, RinCard } from "@rin/ui";
import { onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { apiClient } from "../lib/api-client.ts";

const me = ref<UserDTO | null>(null);
const modules = ref<ModuleStateMap | null>(null);
const saving = ref(false);
const message = ref("");

onMounted(async () => {
  const [meRes, settingsRes] = await Promise.all([apiClient.getMe(), apiClient.getAdminSettings()]);
  me.value = meRes.user;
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
    message.value = "Module state saved and Edge Cache epoch bumped.";
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <AdminShell v-if="me" :user="me" title="Feature Modules">
    <div class="space-y-4">
      <p v-if="message" class="rounded-[var(--rin-radius-md)] border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-600 dark:text-emerald-400">
        {{ message }}
      </p>

      <div class="grid gap-4 sm:grid-cols-2">
        <RinCard v-for="feature in BUILTIN_FEATURE_MANIFESTS" :key="feature.id" variant="elevated" padding="md">
          <div class="flex items-start justify-between gap-4">
            <div>
              <div class="flex items-center gap-2">
                <h3 class="text-sm font-semibold">{{ feature.name }}</h3>
                <RinBadge :tone="modules?.[feature.id] ? 'success' : 'muted'">
                  {{ modules?.[feature.id] ? "Enabled" : "Disabled" }}
                </RinBadge>
              </div>
              <p class="mt-1.5 text-xs text-[var(--rin-text-muted)]">{{ feature.description }}</p>
              <div class="mt-2 flex flex-wrap gap-1">
                <RinBadge v-for="slot in feature.slots" :key="slot" tone="muted">{{ slot }}</RinBadge>
              </div>
            </div>

            <RinButton
              :variant="modules?.[feature.id] ? 'secondary' : 'primary'"
              size="sm"
              :disabled="saving"
              @click="toggleModule(feature.id)"
            >
              {{ modules?.[feature.id] ? "Disable" : "Enable" }}
            </RinButton>
          </div>
        </RinCard>
      </div>
    </div>
  </AdminShell>
</template>
