<script setup lang="ts">
import type { PatDTO, UserDTO } from "@rin/contracts";
import { RinBadge, RinButton, RinCard, RinInput } from "@rin/ui";
import { Copy, KeyRound, Trash2 } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { ensureCurrentUser } from "../lib/session.ts";

const { t } = useAdminI18n();
const me = ref<UserDTO | null>(null);
const tokens = ref<PatDTO[]>([]);
const newName = ref("");
const createdSecret = ref("");
const errorMsg = ref("");

async function loadData() {
  const [currentUser, tokRes] = await Promise.all([ensureCurrentUser(), apiClient.listTokens()]);
  me.value = currentUser;
  tokens.value = tokRes.items;
}

onMounted(loadData);

async function handleCreate() {
  errorMsg.value = "";
  createdSecret.value = "";
  try {
    const res = await apiClient.createToken({ name: newName.value });
    createdSecret.value = res.token;
    newName.value = "";
    await loadData();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminTokens.createFailed");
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
  <AdminShell v-if="me" :user="me" :title="t('adminTokens.title')">
    <div class="space-y-6">
      <RinCard variant="elevated" padding="md">
        <h2 class="text-sm font-semibold mb-3 flex items-center gap-2">
          <KeyRound class="w-4 h-4" />
          <span>{{ t("adminTokens.generateHeading") }}</span>
        </h2>
        <form class="flex flex-wrap gap-3 items-end" @submit.prevent="handleCreate">
          <div class="flex-1 min-w-52">
            <RinInput
              id="pat-name"
              v-model="newName"
              :label="t('adminTokens.tokenName')"
              :placeholder="t('adminTokens.tokenPlaceholder')"
              required
            />
          </div>
          <RinButton type="submit">{{ t("adminTokens.generateButton") }}</RinButton>
        </form>
        <p v-if="errorMsg" class="mt-2 text-xs text-[var(--rin-danger)]">{{ errorMsg }}</p>

        <div
          v-if="createdSecret"
          class="mt-4 rounded-[var(--rin-radius-md)] border border-emerald-500/30 bg-emerald-500/10 p-3 flex items-center justify-between gap-3"
        >
          <div class="min-w-0">
            <div class="text-xs font-medium text-emerald-700 dark:text-emerald-300">
              {{ t("adminTokens.secretNotice") }}
            </div>
            <code class="text-xs break-all">{{ createdSecret }}</code>
          </div>
          <RinButton variant="secondary" size="sm" @click="copySecret">
            <Copy class="w-3.5 h-3.5" />
            <span>{{ t("common.copy") }}</span>
          </RinButton>
        </div>
      </RinCard>

      <RinCard variant="elevated" padding="none">
        <div v-if="tokens.length === 0" class="p-6 text-xs text-[var(--rin-text-muted)]">
          {{ t("adminTokens.empty") }}
        </div>
        <div v-else class="divide-y divide-[var(--rin-border)]">
          <div
            v-for="item in tokens"
            :key="item.id"
            class="flex items-center justify-between gap-4 px-5 py-3.5"
          >
            <div>
              <div class="flex items-center gap-2">
                <span class="text-sm font-medium">{{ item.name }}</span>
                <RinBadge tone="muted">{{ item.prefix }}...</RinBadge>
              </div>
              <div class="text-xs text-[var(--rin-text-muted)] mt-0.5">
                {{ t("adminTokens.createdAt", { date: item.createdAt.slice(0, 10) }) }} ·
                {{
                  t("adminTokens.lastUsed", {
                    date: item.lastUsedAt ? item.lastUsedAt.slice(0, 10) : t("adminTokens.neverUsed"),
                  })
                }}
              </div>
            </div>
            <RinButton variant="ghost" size="sm" :title="t('common.delete')" @click="handleDelete(item.id)">
              <Trash2 class="w-4 h-4 text-[var(--rin-danger)]" />
            </RinButton>
          </div>
        </div>
      </RinCard>
    </div>
  </AdminShell>
</template>
