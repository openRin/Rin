<script setup lang="ts">
import {
  applyPendingMigrations,
  migrationState,
  sessionState,
  useAdminI18n,
} from "@openrin/admin-runtime";
import { RinBadge, RinButton, RinCallout, RinCode, RinColumn, RinRow } from "@openrin/ui";
import { Database } from "lucide-vue-next";
import { computed } from "vue";

const { t } = useAdminI18n();

const isAdmin = computed(() => sessionState.user?.role === "admin");
const showMigrations = computed(() => isAdmin.value && migrationState.pending.length > 0);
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
  </RinColumn>
</template>
