<script setup lang="ts">
import type { AdminSettingsResponse, MirrorStatusDTO } from "@openrin/contracts";
import { RinButton, RinColumn, RinRow, toast } from "@openrin/ui";
import { computed, onMounted, reactive, ref } from "vue";
import AdminSkeleton from "../components/AdminSkeleton.vue";
import DatabaseMigrationBanner from "../components/settings/DatabaseMigrationBanner.vue";
import GeneralSettingsSection from "../components/settings/GeneralSettingsSection.vue";
import IntegrationsSettingsSection from "../components/settings/IntegrationsSettingsSection.vue";
import SiteMirrorBanner from "../components/settings/SiteMirrorBanner.vue";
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
const applyingMigrations = ref(false);
const pendingMigrations = ref<string[]>([]);
const mirrorStatus = ref<MirrorStatusDTO | null>(null);
const syncingMirror = ref(false);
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
    const [s, migrationStatus, mirror] = await Promise.all([
      apiClient.getAdminSettings(),
      apiClient.getMigrationStatus().catch(() => null),
      apiClient.getMirrorStatus().catch(() => null),
    ]);
    if (!hasChanges.value) {
      applySettings(s);
    }
    if (migrationStatus) {
      pendingMigrations.value = migrationStatus.pending;
    }
    mirrorStatus.value = mirror;
  } finally {
    loading.value = false;
  }
});

async function handleSyncMirror() {
  syncingMirror.value = true;
  try {
    const res = await apiClient.syncMirror();
    toast.success(
      t("adminSettings.mirrorSynced", { written: res.written, durationMs: res.durationMs }),
    );
    mirrorStatus.value = await apiClient.getMirrorStatus().catch(() => mirrorStatus.value);
  } catch (err) {
    toastApiError(err, t("adminSettings.mirrorSyncFailed"));
  } finally {
    syncingMirror.value = false;
  }
}

async function handleApplyMigrations() {
  applyingMigrations.value = true;
  try {
    const res = await apiClient.applyMigrations();
    pendingMigrations.value = res.pending;
    toast.success(t("adminSettings.migrationsApplied", { count: res.applied.length }));
    const s = await apiClient.getAdminSettings(true);
    if (!hasChanges.value) {
      applySettings(s);
    }
  } catch (err) {
    toastApiError(err, t("adminSettings.migrationsApplyFailed"));
  } finally {
    applyingMigrations.value = false;
  }
}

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
        <DatabaseMigrationBanner
          :pending="pendingMigrations"
          :applying="applyingMigrations"
          @apply="handleApplyMigrations"
        />
        <SiteMirrorBanner
          :status="mirrorStatus"
          :syncing="syncingMirror"
          @sync="handleSyncMirror"
        />
        <GeneralSettingsSection :form="form" />
        <IntegrationsSettingsSection
          :form="form"
          :mirror-status="mirrorStatus"
          :syncing-mirror="syncingMirror"
          @sync-mirror="handleSyncMirror"
        />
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
