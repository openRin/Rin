<script setup lang="ts">
import type { PatDTO } from "@rin/contracts";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinDialog,
  RinInput,
  RinPopover,
  RinRow,
  toast,
} from "@rin/ui";
import { Copy, KeyRound, Trash2 } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const { t } = useAdminI18n();
const tokens = ref<PatDTO[]>([]);
const newName = ref("");
const popoverOpen = ref(false);
const secretDialogOpen = ref(false);
const createdSecret = ref("");

async function loadData() {
  const tokRes = await apiClient.listTokens();
  tokens.value = tokRes.items;
}

onMounted(loadData);

async function handleCreate() {
  createdSecret.value = "";
  try {
    const res = await apiClient.createToken({ name: newName.value });
    createdSecret.value = res.token;
    newName.value = "";
    popoverOpen.value = false;
    secretDialogOpen.value = true;
    await loadData();
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminTokens.createFailed"));
  }
}

async function copySecret() {
  if (createdSecret.value) {
    await navigator.clipboard.writeText(createdSecret.value);
  }
}

async function handleDelete(id: number) {
  await apiClient.deleteToken(id);
  await loadData();
}
</script>

<template>
  <RinColumn :gap="6">
    <RinRow justify="end">
      <RinPopover v-model:open="popoverOpen" align="end">
        <template #trigger>
          <RinButton size="sm">
            <KeyRound :size="14" />
            <span>{{ t("adminTokens.generateHeading") }}</span>
          </RinButton>
        </template>
        <form @submit.prevent="handleCreate">
          <RinColumn :gap="3">
            <RinInput
              id="pat-name"
              v-model="newName"
              :label="t('adminTokens.tokenName')"
              :placeholder="t('adminTokens.tokenPlaceholder')"
              required
            />
            <RinRow :gap="2" justify="end">
              <RinButton type="button" variant="secondary" size="sm" @click="popoverOpen = false">
                {{ t("common.cancel") }}
              </RinButton>
              <RinButton type="submit" size="sm">{{ t("adminTokens.generateButton") }}</RinButton>
            </RinRow>
          </RinColumn>
        </form>
      </RinPopover>
    </RinRow>

    <RinDialog v-model:open="secretDialogOpen" :title="t('adminTokens.generateHeading')" size="sm">
      <div class="admin-token-banner">
        <RinRow :gap="3" align="center" justify="between">
          <RinColumn :gap="1" style="min-width: 0;">
            <span class="rin-text" data-size="xs" data-weight="medium" data-tone="success">
              {{ t("adminTokens.secretNotice") }}
            </span>
            <code class="admin-code-inline">{{ createdSecret }}</code>
          </RinColumn>
          <RinButton variant="secondary" size="sm" @click="copySecret">
            <Copy :size="14" />
            <span>{{ t("common.copy") }}</span>
          </RinButton>
        </RinRow>
      </div>
    </RinDialog>

    <RinCard variant="elevated" padding="none">
      <div v-if="tokens.length === 0" style="padding: 1.5rem;" class="rin-text" data-size="xs" data-tone="muted">
        {{ t("adminTokens.empty") }}
      </div>
      <div v-else class="admin-divider-list">
        <div
          v-for="item in tokens"
          :key="item.id"
          class="admin-list-row"
          style="padding: 0.875rem 1.25rem;"
        >
          <RinColumn :gap="1">
            <RinRow :gap="2" align="center">
              <span class="rin-text" data-size="sm" data-weight="medium">{{ item.name }}</span>
              <RinBadge tone="muted">{{ item.prefix }}...</RinBadge>
            </RinRow>
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ t("adminTokens.createdAt", { date: item.createdAt.slice(0, 10) }) }} ·
              {{
                t("adminTokens.lastUsed", {
                  date: item.lastUsedAt ? item.lastUsedAt.slice(0, 10) : t("adminTokens.neverUsed"),
                })
              }}
            </span>
          </RinColumn>
          <RinButton variant="ghost" size="sm" :title="t('common.delete')" @click="handleDelete(item.id)">
            <Trash2 :size="15" class="rin-text" data-tone="danger" />
          </RinButton>
        </div>
      </div>
    </RinCard>
  </RinColumn>
</template>
