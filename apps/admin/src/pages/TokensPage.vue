<script setup lang="ts">
import type { PatDTO } from "@openrin/contracts";
import {
  confirmDialog,
  copyToClipboard,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinDialog,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinInput,
  RinPopover,
  RinRow,
  toast,
} from "@openrin/ui";
import { Copy, KeyRound, Plug, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const { t } = useAdminI18n();
const tokens = ref<PatDTO[]>([]);
const newName = ref("");
const creating = ref(false);
const popoverOpen = ref(false);
const secretDialogOpen = ref(false);
const createdSecret = ref("");
const usageTab = ref<"mcp" | "rest">("mcp");

const origin =
  typeof window !== "undefined" ? window.location.origin : "https://your-rin-site.example";
const mcpEndpoint = `${origin}/api/mcp`;

function buildMcpConfigJson(tokenValue: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        rin: {
          url: mcpEndpoint,
          headers: {
            Authorization: `Bearer ${tokenValue}`,
          },
        },
      },
    },
    null,
    2,
  );
}

const mcpConfigSnippet = computed(() =>
  buildMcpConfigJson(t("adminTokens.tokenPlaceholderSecret")),
);

const restCurlSnippet = computed(
  () =>
    `curl -H "Authorization: Bearer ${t("adminTokens.tokenPlaceholderSecret")}" \\\n  ${origin}/api/v1/auth/me\n\ncurl -H "Authorization: Bearer ${t("adminTokens.tokenPlaceholderSecret")}" \\\n  ${origin}/api/v1/admin/entries`,
);

const cachedTokens = apiClient.peekTokens();
if (cachedTokens) {
  tokens.value = cachedTokens.items;
}

async function loadData() {
  const tokRes = await apiClient.listTokens();
  tokens.value = tokRes.items;
}

onMounted(loadData);

async function handleCreate() {
  if (creating.value) return;
  const trimmedName = newName.value.trim();
  if (!trimmedName) return;
  creating.value = true;
  createdSecret.value = "";
  try {
    const res = await apiClient.createToken({ name: trimmedName });
    createdSecret.value = res.token;
    tokens.value = [res.pat, ...tokens.value.filter((item) => item.id !== res.pat.id)];
    newName.value = "";
    popoverOpen.value = false;
    secretDialogOpen.value = true;
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminTokens.createFailed"));
  } finally {
    creating.value = false;
  }
}

async function copyText(text: string, successMessage = t("common.copied")) {
  if (!text) return;
  await copyToClipboard(text, {
    onSuccess: () => toast.success(successMessage),
    onError: () => toast.error(t("common.copyFailed")),
  });
}

async function handleDelete(id: number) {
  const idx = tokens.value.findIndex((item) => item.id === id);
  if (idx === -1) return;
  const removed = tokens.value[idx];
  if (!removed) return;
  tokens.value.splice(idx, 1);

  try {
    await apiClient.deleteToken(id);
  } catch (err) {
    if (!tokens.value.some((item) => item.id === removed.id)) {
      tokens.value.splice(Math.min(idx, tokens.value.length), 0, removed);
    }
    toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
  }
}

async function confirmDelete(item: PatDTO) {
  const ok = await confirmDialog({
    title: t("adminConfirm.deleteTokenTitle"),
    description: t("adminConfirm.deleteTokenDesc", { name: item.name }),
    confirmLabel: t("adminConfirm.revokeToken"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    await handleDelete(item.id);
  }
}

function getTokenMenuItems(item: PatDTO): RinDropdownMenuItem[] {
  return [
    {
      id: "revoke",
      label: t("adminConfirm.revokeToken"),
      icon: Trash2,
      tone: "danger",
      onSelect: () => {
        void confirmDelete(item);
      },
    },
  ];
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
              <RinButton
                type="button"
                variant="secondary"
                size="sm"
                :disabled="creating"
                @click="popoverOpen = false"
              >
                {{ t("common.cancel") }}
              </RinButton>
              <RinButton type="submit" size="sm" :disabled="creating">
                {{ creating ? t("common.loading") : t("adminTokens.generateButton") }}
              </RinButton>
            </RinRow>
          </RinColumn>
        </form>
      </RinPopover>
    </RinRow>

    <RinDialog v-model:open="secretDialogOpen" :title="t('adminTokens.generateHeading')" size="md">
      <RinColumn :gap="3">
        <div class="admin-token-banner">
          <RinColumn :gap="3">
            <span class="rin-text" data-size="xs" data-weight="medium" data-tone="success">
              {{ t("adminTokens.secretNotice") }}
            </span>
            <RinRow :gap="2" align="center" justify="between" class="admin-token-secret-row">
              <code class="admin-code-inline admin-token-secret">{{ createdSecret }}</code>
              <RinButton variant="secondary" size="sm" @click="copyText(createdSecret)">
                <Copy :size="14" />
                <span>{{ t("common.copy") }}</span>
              </RinButton>
            </RinRow>
          </RinColumn>
        </div>
        <RinRow justify="end">
          <RinButton
            variant="secondary"
            size="sm"
            @click="copyText(buildMcpConfigJson(createdSecret), t('adminTokens.mcpConfigCopied'))"
          >
            <Plug :size="14" />
            <span>{{ t("adminTokens.copyMcpConfig") }}</span>
          </RinButton>
        </RinRow>
      </RinColumn>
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
          <RinColumn :gap="1" style="min-width: 0;">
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
          <RinDropdownMenu :items="getTokenMenuItems(item)" :aria-label="t('common.moreActions')" />
        </div>
      </div>
    </RinCard>

    <RinCard variant="elevated" padding="md">
      <RinColumn :gap="4">
        <RinRow align="center" justify="between" wrap :gap="3">
          <span class="rin-text" data-size="sm" data-weight="semibold">
            {{ t("adminTokens.usageHeading") }}
          </span>
          <div class="admin-segmented-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              class="admin-segmented-tab"
              :data-active="usageTab === 'mcp'"
              @click="usageTab = 'mcp'"
            >
              {{ t("adminTokens.usageMcpTab") }}
            </button>
            <button
              type="button"
              role="tab"
              class="admin-segmented-tab"
              :data-active="usageTab === 'rest'"
              @click="usageTab = 'rest'"
            >
              {{ t("adminTokens.usageRestTab") }}
            </button>
          </div>
        </RinRow>

        <template v-if="usageTab === 'mcp'">
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ t("adminTokens.mcpHint") }}
          </span>
          <RinColumn :gap="2">
            <span class="rin-text" data-size="xs" data-weight="medium">
              {{ t("adminTokens.mcpEndpointLabel") }}
            </span>
            <RinRow :gap="2" align="center" justify="between" class="admin-code-inline-row">
              <code class="admin-code-inline admin-token-secret">{{ mcpEndpoint }}</code>
              <RinButton variant="secondary" size="sm" @click="copyText(mcpEndpoint)">
                <Copy :size="14" />
                <span>{{ t("common.copy") }}</span>
              </RinButton>
            </RinRow>
          </RinColumn>
          <RinColumn :gap="2">
            <RinRow align="center" justify="between" :gap="2">
              <span class="rin-text" data-size="xs" data-weight="medium">
                {{ t("adminTokens.mcpConfigLabel") }}
              </span>
              <RinButton
                variant="secondary"
                size="sm"
                @click="copyText(mcpConfigSnippet, t('adminTokens.mcpConfigCopied'))"
              >
                <Copy :size="14" />
                <span>{{ t("common.copy") }}</span>
              </RinButton>
            </RinRow>
            <pre class="admin-code-block"><code>{{ mcpConfigSnippet }}</code></pre>
          </RinColumn>
        </template>

        <template v-else>
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ t("adminTokens.restHint") }}
          </span>
          <RinColumn :gap="2">
            <RinRow align="center" justify="end">
              <RinButton variant="secondary" size="sm" @click="copyText(restCurlSnippet)">
                <Copy :size="14" />
                <span>{{ t("common.copy") }}</span>
              </RinButton>
            </RinRow>
            <pre class="admin-code-block"><code>{{ restCurlSnippet }}</code></pre>
          </RinColumn>
        </template>
      </RinColumn>
    </RinCard>
  </RinColumn>
</template>
