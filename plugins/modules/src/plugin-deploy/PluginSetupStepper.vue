<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import { RinBadge, RinButton, RinCallout, RinColumn, RinRow } from "@openrin/ui";
import { CheckCircle2, ExternalLink, Github, RefreshCw, Unplug } from "lucide-vue-next";

const props = defineProps<{
  status: PluginDeployStatusDTO;
  creatingApp: boolean;
  syncingInstall: boolean;
}>();

const emit = defineEmits<{
  createOneClick: [];
  openCustomCreate: [];
  install: [];
  syncInstall: [];
  disconnect: [];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <RinColumn :gap="3">
    <!-- Step 1: Create GitHub App -->
    <div
      class="setup-step-card"
      :data-state="props.status.app ? 'done' : 'current'"
    >
      <RinRow :gap="3" align="start" justify="between" wrap>
        <RinColumn :gap="1" style="flex: 1; min-width: 220px;">
          <RinRow :gap="2" align="center" wrap>
            <span class="setup-step-num" :data-done="Boolean(props.status.app)">
              <CheckCircle2 v-if="props.status.app" :size="14" />
              <template v-else>1</template>
            </span>
            <h3 class="rin-text" data-size="sm" data-weight="semibold">
              {{ t("adminPlugins.step1Title") }}
            </h3>
            <RinBadge :tone="props.status.app ? 'success' : 'accent'">
              {{
                props.status.app
                  ? t("adminPlugins.stepBadgeDone")
                  : t("adminPlugins.stepBadgeCurrent")
              }}
            </RinBadge>
          </RinRow>

          <p class="rin-text" data-size="xs" data-tone="muted" style="margin: 0;">
            {{
              props.status.app
                ? t("adminPlugins.step1DoneDesc", { name: props.status.app.name })
                : t("adminPlugins.step1Desc")
            }}
          </p>
        </RinColumn>

        <RinRow :gap="2" align="center" wrap>
          <template v-if="!props.status.app">
            <RinButton
              size="sm"
              variant="secondary"
              :disabled="props.creatingApp"
              @click="emit('openCustomCreate')"
            >
              {{ t("adminPlugins.customOptions") }}
            </RinButton>
            <RinButton
              size="sm"
              variant="primary"
              :disabled="props.creatingApp"
              @click="emit('createOneClick')"
            >
              <Github :size="14" />
              <span>{{
                props.creatingApp ? t("adminPlugins.creating") : t("adminPlugins.step1Action")
              }}</span>
            </RinButton>
          </template>
          <template v-else>
            <RinButton
              v-if="props.status.app.htmlUrl"
              size="sm"
              variant="ghost"
              as="a"
              :href="props.status.app.htmlUrl"
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalLink :size="14" />
              <span>GitHub</span>
            </RinButton>
            <RinButton size="sm" variant="ghost" @click="emit('disconnect')">
              <Unplug :size="14" />
              <span>{{ t("adminPlugins.disconnect") }}</span>
            </RinButton>
          </template>
        </RinRow>
      </RinRow>
    </div>

    <!-- Step 2: Install GitHub App to Rin Repository -->
    <div
      class="setup-step-card"
      :data-state="!props.status.app ? 'pending' : props.status.installation ? 'done' : 'current'"
    >
      <RinColumn :gap="3">
        <RinRow :gap="3" align="start" justify="between" wrap>
          <RinColumn :gap="1" style="flex: 1; min-width: 220px;">
            <RinRow :gap="2" align="center" wrap>
              <span class="setup-step-num" :data-done="Boolean(props.status.installation)">
                2
              </span>
              <h3 class="rin-text" data-size="sm" data-weight="semibold">
                {{ t("adminPlugins.step2Title") }}
              </h3>
              <RinBadge :tone="props.status.app ? 'accent' : 'muted'">
                {{
                  props.status.app
                    ? t("adminPlugins.stepBadgeCurrent")
                    : t("adminPlugins.stepBadgePending")
                }}
              </RinBadge>
            </RinRow>

            <p class="rin-text" data-size="xs" data-tone="muted" style="margin: 0;">
              {{
                props.status.app
                  ? t("adminPlugins.step2ActiveHint")
                  : t("adminPlugins.step2LockedDesc")
              }}
            </p>
          </RinColumn>

          <RinRow v-if="props.status.app && !props.status.installation" :gap="2" align="center" wrap>
            <RinButton
              size="sm"
              variant="secondary"
              :disabled="props.syncingInstall"
              @click="emit('syncInstall')"
            >
              <RefreshCw :size="14" />
              <span>{{
                props.syncingInstall ? t("adminPlugins.syncing") : t("adminPlugins.syncInstall")
              }}</span>
            </RinButton>
            <RinButton size="sm" variant="primary" @click="emit('install')">
              <ExternalLink :size="14" />
              <span>{{ t("adminPlugins.step2Action") }}</span>
            </RinButton>
          </RinRow>
        </RinRow>

        <RinCallout
          v-if="props.status.app && !props.status.installation"
          tone="info"
          :description="t('adminPlugins.appCreatedToast')"
        />
      </RinColumn>
    </div>
  </RinColumn>
</template>

<style scoped lang="less">
.setup-step-card {
  padding: var(--rin-space-4);
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface);
  transition: border-color var(--rin-motion-fast), opacity var(--rin-motion-fast);

  &[data-state="current"] {
    border-color: color-mix(in srgb, var(--rin-accent) 45%, var(--rin-border));
    background: color-mix(in srgb, var(--rin-accent) 4%, var(--rin-surface));
  }

  &[data-state="done"] {
    border-color: color-mix(in srgb, var(--rin-success) 38%, var(--rin-border));
    background: color-mix(in srgb, var(--rin-success) 4%, var(--rin-surface));
  }

  &[data-state="pending"] {
    opacity: 0.72;
  }
}

.setup-step-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.375rem;
  height: 1.375rem;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 600;
  background: var(--rin-surface-muted);
  color: var(--rin-text);

  &[data-done="true"] {
    background: color-mix(in srgb, var(--rin-success) 16%, transparent);
    color: var(--rin-success);
  }
}
</style>
