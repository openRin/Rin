<script setup lang="ts">
import {
  AdminFloatingBar,
  AdminSectionCard,
  AdminSkeleton,
  applySettingsToForm,
  buildSettingsUpdatePayload,
  commitSettingsSecrets,
  coreApi,
  createDefaultSettingsForm,
  ensureSettingsSection,
  PluginSlot,
  snapshotSettingsForm,
  toastApiError,
  useAdminI18n,
  useMirrorSync,
} from "@openrin/admin-sdk";
import type { AdminSettingsResponse } from "@openrin/contracts";
import { RinBadge, RinButton, RinColumn, RinGrid, RinInput, toast } from "@openrin/ui";
import { computed, nextTick, onMounted, reactive, ref } from "vue";
import GeneralSettingsSection from "../components/settings/GeneralSettingsSection.vue";
import R2CacheSettingsSection from "../components/settings/R2CacheSettingsSection.vue";
import SiteMirrorCard from "../components/settings/SiteMirrorCard.vue";

const { t } = useAdminI18n();
const loading = ref(true);
const saving = ref(false);
const { mirrorStatus, syncingMirror, loadMirrorStatus, triggerMirrorSync } = useMirrorSync();
const form = reactive(createDefaultSettingsForm());
const webhook = computed(() =>
  ensureSettingsSection(form, "webhook", { url: "", secret: "", hasSecret: false }),
);
const lastSavedSettings = ref<AdminSettingsResponse | null>(null);
const savedSnapshot = ref("");

const hasChanges = computed(
  () => Boolean(savedSnapshot.value) && snapshotSettingsForm(form) !== savedSnapshot.value,
);

function applySettings(s: AdminSettingsResponse) {
  lastSavedSettings.value = s;
  applySettingsToForm(form, s);
  void nextTick(() => {
    savedSnapshot.value = snapshotSettingsForm(form);
  });
}

const cachedSettings = coreApi.peekAdminSettings();
if (cachedSettings) {
  applySettings(cachedSettings);
  loading.value = false;
}

onMounted(async () => {
  try {
    const [s] = await Promise.all([coreApi.getAdminSettings(), loadMirrorStatus()]);
    if (!hasChanges.value) {
      applySettings(s);
    }
  } finally {
    loading.value = false;
  }
});

function handleReset() {
  if (lastSavedSettings.value) {
    applySettings(lastSavedSettings.value);
  }
}

async function handleSave() {
  saving.value = true;
  try {
    await coreApi.updateSiteSettings(buildSettingsUpdatePayload(form));
    commitSettingsSecrets(form);
    lastSavedSettings.value = coreApi.peekAdminSettings() ?? lastSavedSettings.value;
    await nextTick();
    savedSnapshot.value = snapshotSettingsForm(form);
    window.dispatchEvent(new CustomEvent("rin:settings-saved"));
    toast.success(t("adminSettings.saved"));
  } catch (err) {
    toastApiError(err, t("adminSettings.saveFailed"));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div>
    <AdminSkeleton v-if="loading" variant="form" />
    <form v-else class="admin-settings-form" @submit.prevent="handleSave">
      <RinColumn :gap="6">
        <GeneralSettingsSection :form="form" />
        <SiteMirrorCard
          :status="mirrorStatus ?? null"
          :syncing="syncingMirror"
          @sync="triggerMirrorSync"
        />
        <R2CacheSettingsSection :form="form" />
        <AdminSectionCard :title="t('adminSettings.webhookSection')">
          <template #badges>
            <RinBadge v-if="webhook.hasSecret" tone="success">
              {{ t("adminSettings.secretSet") }}
            </RinBadge>
          </template>
          <RinGrid :cols="2" :gap="3">
            <RinInput id="wh-url" v-model="webhook.url" :label="t('adminSettings.webhookUrl')" />
            <RinInput
              id="wh-sec"
              v-model="webhook.secret"
              type="password"
              :label="t('adminSettings.webhookSecret')"
            />
          </RinGrid>
        </AdminSectionCard>
        <PluginSlot name="settings:sections" :slot-props="{ form }" />
      </RinColumn>

      <AdminFloatingBar :open="hasChanges || saving" :label="t('adminSettings.unsavedNotice')">
        <template #actions>
          <RinButton
            type="button"
            variant="secondary"
            size="sm"
            :disabled="saving"
            @click="handleReset"
          >
            {{ t("adminSettings.resetChanges") }}
          </RinButton>
          <RinButton type="submit" size="sm" :disabled="saving">
            {{ saving ? t("common.saving") : t("adminSettings.saveButton") }}
          </RinButton>
        </template>
      </AdminFloatingBar>
    </form>
  </div>
</template>
