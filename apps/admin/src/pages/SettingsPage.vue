<script setup lang="ts">
import type { AdminSettingsResponse } from "@openrin/contracts";
import { RinButton, RinColumn, RinRow, toast } from "@openrin/ui";
import { computed, onMounted, reactive, ref } from "vue";
import AdminSkeleton from "../components/AdminSkeleton.vue";
import GeneralSettingsSection from "../components/settings/GeneralSettingsSection.vue";
import IntegrationsSettingsSection from "../components/settings/IntegrationsSettingsSection.vue";
import {
  applySettingsToForm,
  buildSettingsUpdatePayload,
  commitSettingsSecrets,
  createDefaultSettingsForm,
  snapshotSettingsForm,
} from "../components/settings/settings-form.ts";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { toastApiError } from "../lib/ui-utils.ts";

const { t } = useAdminI18n();
const loading = ref(true);
const saving = ref(false);
const form = reactive(createDefaultSettingsForm());
const lastSavedSettings = ref<AdminSettingsResponse | null>(null);
const savedSnapshot = ref("");

const hasChanges = computed(
  () => Boolean(savedSnapshot.value) && snapshotSettingsForm(form) !== savedSnapshot.value,
);

function applySettings(s: AdminSettingsResponse) {
  lastSavedSettings.value = s;
  applySettingsToForm(form, s);
  savedSnapshot.value = snapshotSettingsForm(form);
}

const cachedSettings = apiClient.peekAdminSettings();
if (cachedSettings) {
  applySettings(cachedSettings);
  loading.value = false;
}

onMounted(async () => {
  try {
    const s = await apiClient.getAdminSettings();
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
    await apiClient.updateSiteSettings(buildSettingsUpdatePayload(form));
    commitSettingsSecrets(form);
    lastSavedSettings.value = apiClient.peekAdminSettings() ?? lastSavedSettings.value;
    savedSnapshot.value = snapshotSettingsForm(form);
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
        <IntegrationsSettingsSection :form="form" />
      </RinColumn>

      <Transition name="admin-save-bar">
        <div
          v-if="hasChanges || saving"
          class="admin-save-bar"
          role="region"
          :aria-label="t('adminSettings.unsavedNotice')"
        >
          <RinRow align="center" justify="between" :gap="3" wrap>
            <RinRow align="center" :gap="2">
              <span class="admin-save-bar-dot" aria-hidden="true" />
              <span class="rin-text" data-size="xs" data-weight="medium">
                {{ t("adminSettings.unsavedNotice") }}
              </span>
            </RinRow>
            <RinRow align="center" :gap="2">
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
            </RinRow>
          </RinRow>
        </div>
      </Transition>
    </form>
  </div>
</template>
