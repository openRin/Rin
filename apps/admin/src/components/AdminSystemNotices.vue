<script setup lang="ts">
import {
  applyPendingMigrations,
  migrationState,
  PluginSlot,
  sessionState,
  useAdminI18n,
  useMirrorSync,
} from "@openrin/admin-sdk";
import {
  RinBadge,
  RinButton,
  RinCallout,
  RinCode,
  RinColumn,
  RinProgress,
  RinRow,
} from "@openrin/ui";
import { Database, Layers } from "lucide-vue-next";
import { computed } from "vue";
import { useRoute } from "vue-router";

const route = useRoute();
const { t } = useAdminI18n();
const { mirrorStatus, syncingMirror, mirrorJob, mirrorProgressPercent, triggerMirrorSync } =
  useMirrorSync();

const isAdmin = computed(() => sessionState.user?.role === "admin");

const showMigrations = computed(() => isAdmin.value && migrationState.pending.length > 0);
const showMirrorNotice = computed(() => {
  if (!isAdmin.value || !mirrorStatus.value?.bound) return false;
  if (!mirrorStatus.value.initialized) return true;
  return syncingMirror.value && route.path !== "/settings";
});
const mirrorTotal = computed(() => mirrorJob.value?.total ?? 0);
const mirrorCompleted = computed(() => mirrorJob.value?.completed ?? 0);
</script>

<template>
  <RinColumn :gap="3" class="admin-system-notices">
    <RinCallout
      v-if="showMigrations"
      tone="warning"
      :title="t('adminSettings.migrationsTitle')"
      :description="t('adminSettings.migrationsDesc')"
    >
      <template #icon>
        <Database :size="16" />
      </template>
      <template #badges>
        <RinBadge tone="warning">
          {{ t("adminSettings.migrationsPending", { count: migrationState.pending.length }) }}
        </RinBadge>
      </template>
      <template #actions>
        <RinButton
          type="button"
          size="sm"
          :disabled="migrationState.applying"
          @click="applyPendingMigrations(t)"
        >
          {{
            migrationState.applying
              ? t("adminSettings.migrationsApplying")
              : t("adminSettings.migrationsApply")
          }}
        </RinButton>
      </template>
      <RinRow :gap="2" wrap>
        <RinCode v-for="name in migrationState.pending" :key="name" :code="name" variant="chip" />
      </RinRow>
    </RinCallout>

    <RinCallout
      v-if="showMirrorNotice"
      tone="warning"
      :title="t('adminSettings.mirrorBannerTitle')"
      :description="
        t('adminSettings.mirrorBannerDesc', {
          name: mirrorStatus?.bindingName ?? 'SITE_BUCKET',
        })
      "
    >
      <template #icon>
        <Layers :size="16" />
      </template>
      <template #badges>
        <RinBadge tone="warning">
          {{ t("adminSettings.mirrorBannerBadge") }}
        </RinBadge>
        <RinCode
          v-if="mirrorStatus?.bindingName"
          :code="mirrorStatus.bindingName"
          variant="chip"
        />
      </template>
      <template #actions>
        <RinButton type="button" size="sm" :disabled="syncingMirror" @click="triggerMirrorSync">
          {{ syncingMirror ? t("adminSettings.mirrorSyncing") : t("adminSettings.mirrorSyncNow") }}
        </RinButton>
      </template>
      <RinProgress
        v-if="syncingMirror"
        spinning
        :indeterminate="mirrorTotal === 0"
        :value="mirrorProgressPercent"
        :label="
          mirrorTotal > 0
            ? t('adminSettings.mirrorProgressRunning', {
                completed: mirrorCompleted,
                total: mirrorTotal,
                percent: mirrorProgressPercent,
              })
            : t('adminSettings.mirrorProgressPreparing')
        "
        :hint="t('adminSettings.mirrorBackgroundHint')"
      />
    </RinCallout>

    <PluginSlot name="shell:notices" />
  </RinColumn>
</template>
