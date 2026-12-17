<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { PluginRuntimeInfoDTO } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinRow,
} from "@openrin/ui";
import { Palette, PowerOff, Settings2, Trash2 } from "lucide-vue-next";
import { computed } from "vue";

const props = withDefaults(
  defineProps<{
    plugin: PluginRuntimeInfoDTO;
    label: string;
    description: string;
    saving: boolean;
    canDisableTheme?: boolean;
    showManageTheme?: boolean;
  }>(),
  {
    canDisableTheme: false,
    showManageTheme: true,
  },
);

const emit = defineEmits<{
  toggle: [id: string];
  disable: [plugin: PluginRuntimeInfoDTO];
  disableTheme: [plugin: PluginRuntimeInfoDTO];
  configure: [plugin: PluginRuntimeInfoDTO];
  purge: [id: string, name: string];
  activateTheme: [plugin: PluginRuntimeInfoDTO];
  manageTheme: [];
}>();

const { t } = useAdminI18n();

const stateTone = computed(() => {
  if (props.plugin.state === "active") return "success";
  if (props.plugin.state === "pending") return "warning";
  if (props.plugin.state === "failed") return "danger";
  return "muted";
});

const stateLabel = computed(() => {
  if (props.plugin.state === "active") return t("adminModules.stateActive");
  if (props.plugin.state === "pending") return t("adminModules.statePending");
  if (props.plugin.state === "failed") return t("adminModules.stateFailed");
  return t("adminModules.stateDisabled");
});

const menuItems = computed<RinDropdownMenuItem[]>(() => {
  if (props.plugin.kind === "theme") {
    if (!props.canDisableTheme) return [];
    return [
      {
        id: "disable",
        label: t("common.disable"),
        icon: PowerOff,
        tone: "danger",
        disabled: props.saving,
        onSelect: () => emit("disableTheme", props.plugin),
      },
    ];
  }
  const items: RinDropdownMenuItem[] = [];
  if (props.plugin.configSchema.length > 0) {
    items.push({
      id: "configure",
      label: t("adminModules.configure"),
      icon: Settings2,
      disabled: props.saving,
      onSelect: () => emit("configure", props.plugin),
    });
  }
  items.push({
    id: "disable",
    label: t("common.disable"),
    icon: PowerOff,
    tone: "danger",
    disabled: props.saving,
    onSelect: () => emit("disable", props.plugin),
  });
  return items;
});
</script>

<template>
  <div class="plugin-row">
    <div class="plugin-main">
      <RinRow :gap="2" align="center" wrap>
        <h3 class="rin-text" data-size="sm" data-weight="semibold">
          {{ props.label }}
        </h3>
        <span v-if="props.plugin.version" class="plugin-version">v{{ props.plugin.version }}</span>
        <RinBadge :tone="stateTone">{{ stateLabel }}</RinBadge>
        <RinBadge v-if="props.plugin.kind === 'theme'" tone="accent">
          {{ t("adminModules.themeBadge") }}
        </RinBadge>
        <RinBadge v-if="props.plugin.locked && !props.plugin.community" tone="default">
          {{ t("adminModules.builtinBadge") }}
        </RinBadge>
        <RinBadge v-else-if="props.plugin.community" tone="accent">
          {{ t("adminModules.communityBadge") }}
        </RinBadge>
      </RinRow>

      <p v-if="props.description" class="plugin-desc" :title="props.description">
        {{ props.description }}
      </p>

      <RinRow
        v-if="
          props.plugin.providedServices.length > 0 ||
          props.plugin.requiredServices.length > 0 ||
          props.plugin.optionalServices.length > 0 ||
          props.plugin.ownedTables.length > 0
        "
        :gap="2"
        wrap
        class="plugin-meta-row"
      >
        <RinBadge v-for="svc in props.plugin.providedServices" :key="`p:${svc}`" tone="accent">
          {{ t("adminModules.providesLabel") }}: {{ svc }}
        </RinBadge>
        <RinBadge v-for="svc in props.plugin.requiredServices" :key="`r:${svc}`" tone="default">
          {{ t("adminModules.requiresLabel") }}: {{ svc }}
        </RinBadge>
        <RinBadge v-for="svc in props.plugin.optionalServices" :key="`o:${svc}`" tone="muted">
          {{ t("adminModules.optionalLabel") }}: {{ svc }}
        </RinBadge>
        <RinBadge v-if="props.plugin.ownedTables.length > 0" tone="muted">
          {{ t("adminModules.tablesLabel") }}: {{ props.plugin.ownedTables.length }}
        </RinBadge>
      </RinRow>

      <p v-if="props.plugin.error" class="plugin-error-text">
        {{ props.plugin.error }}
      </p>
    </div>

    <RinRow :gap="2" align="center" class="plugin-actions">
      <template v-if="props.plugin.kind === 'theme'">
        <RinButton
          v-if="!props.plugin.enabled"
          variant="primary"
          size="sm"
          :disabled="props.saving"
          @click="emit('activateTheme', props.plugin)"
        >
          {{ t("common.enable") }}
        </RinButton>
        <RinButton
          v-if="props.showManageTheme"
          variant="secondary"
          size="sm"
          :disabled="props.saving"
          @click="emit('manageTheme')"
        >
          <Palette :size="14" />
          <span>{{ t("adminModules.manageTheme") }}</span>
        </RinButton>
        <RinDropdownMenu
          v-if="props.plugin.enabled && menuItems.length > 0"
          :items="menuItems"
          :aria-label="t('common.moreActions')"
        />
      </template>
      <template v-else>
        <RinButton
          v-if="!props.plugin.enabled && props.plugin.configSchema.length > 0"
          variant="secondary"
          size="sm"
          :disabled="props.saving"
          @click="emit('configure', props.plugin)"
        >
          <Settings2 :size="14" />
          <span>{{ t("adminModules.configure") }}</span>
        </RinButton>
        <RinButton
          v-if="!props.plugin.enabled"
          variant="primary"
          size="sm"
          :disabled="props.saving"
          @click="emit('toggle', props.plugin.id)"
        >
          {{ t("common.enable") }}
        </RinButton>
        <RinButton
          v-if="!props.plugin.enabled && !props.plugin.locked"
          variant="ghost"
          size="sm"
          :disabled="props.saving"
          :title="t('adminModules.purgeAction')"
          :aria-label="t('adminModules.purgeAction')"
          @click="emit('purge', props.plugin.id, props.label)"
        >
          <Trash2 :size="14" />
        </RinButton>
        <RinDropdownMenu
          v-if="props.plugin.enabled && !props.plugin.locked"
          :items="menuItems"
          :aria-label="t('common.moreActions')"
        />
        <RinButton
          v-else-if="props.plugin.enabled && props.plugin.locked && props.plugin.configSchema.length > 0"
          variant="secondary"
          size="sm"
          :disabled="props.saving"
          @click="emit('configure', props.plugin)"
        >
          <Settings2 :size="14" />
          <span>{{ t("adminModules.configure") }}</span>
        </RinButton>
      </template>
    </RinRow>
  </div>
</template>

<style scoped lang="less">
.plugin-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--rin-space-4);
  padding: var(--rin-space-4) var(--rin-space-5);
  border-bottom: 1px solid var(--rin-border);

  &:last-child {
    border-bottom: none;
  }

  @media (max-width: 640px) {
    flex-direction: column;
    align-items: stretch;
  }
}

.plugin-main {
  display: flex;
  flex-direction: column;
  gap: var(--rin-space-1);
  min-width: 0;
  flex: 1;
}

.plugin-version {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.75rem;
  color: var(--rin-text-muted);
}

.plugin-desc {
  margin: 0;
  font-size: 0.8125rem;
  line-height: 1.45;
  color: var(--rin-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.plugin-meta-row {
  margin-top: var(--rin-space-1);
}

.plugin-actions {
  flex-shrink: 0;
}

.plugin-error-text {
  margin: 0;
  font-size: 0.75rem;
  color: var(--rin-danger);
}
</style>
