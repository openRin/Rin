<script setup lang="ts">
import { RinBadge, RinButton, RinCard, RinColumn, RinRow } from "@openrin/ui";
import { Database } from "lucide-vue-next";
import { useAdminI18n } from "../../lib/i18n.ts";

defineProps<{
  pending: string[];
  applying: boolean;
}>();

const emit = defineEmits<{
  apply: [];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <RinCard v-if="pending.length > 0" class="admin-migration-banner">
    <RinColumn :gap="3">
      <RinRow align="center" justify="between" :gap="3" wrap>
        <RinRow align="center" :gap="2">
          <Database :size="16" aria-hidden="true" />
          <span class="rin-text" data-size="sm" data-weight="semibold">
            {{ t("adminSettings.migrationsTitle") }}
          </span>
          <RinBadge tone="warning">
            {{ t("adminSettings.migrationsPending", { count: pending.length }) }}
          </RinBadge>
        </RinRow>
        <RinButton type="button" size="sm" :disabled="applying" @click="emit('apply')">
          {{
            applying
              ? t("adminSettings.migrationsApplying")
              : t("adminSettings.migrationsApply")
          }}
        </RinButton>
      </RinRow>
      <p class="rin-text" data-size="xs" data-tone="muted">
        {{ t("adminSettings.migrationsDesc") }}
      </p>
      <RinRow :gap="2" wrap>
        <code v-for="name in pending" :key="name" class="admin-migration-code">{{ name }}</code>
      </RinRow>
    </RinColumn>
  </RinCard>
</template>
