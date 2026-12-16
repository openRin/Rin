<script setup lang="ts">
import type { PatDTO } from "@openrin/contracts";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCallout,
  RinCard,
  RinCheckbox,
  RinCode,
  RinColumn,
  RinDialog,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinInput,
  RinPopover,
  RinRow,
  RinSegmented,
  toast,
} from "@openrin/ui";
import { KeyRound, Plug, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import AdminBatchBar from "../components/AdminBatchBar.vue";
import AdminBatchControls from "../components/AdminBatchControls.vue";
import AdminListState from "../components/AdminListState.vue";
import { useBatchSelection } from "../composables/useBatchSelection.ts";
import { useCachedList } from "../composables/useCachedList.ts";
import { apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { copyWithToast, formatIsoDate, toastApiError } from "../lib/ui-utils.ts";

const { t } = useAdminI18n();
const newName = ref("");
const creating = ref(false);
const popoverOpen = ref(false);
const secretDialogOpen = ref(false);
const createdSecret = ref("");
const usageTab = ref<"mcp" | "rest">("mcp");

const {
  items: tokens,
  loading,
  hasLoaded,
  load: loadData,
  optimisticRemove,
} = useCachedList<PatDTO>({
  peek: () => apiClient.peekTokens()?.items,
  fetch: async () => (await apiClient.listTokens()).items,
  errorMessage: () => t("common.error"),
});

const batch = useBatchSelection(tokens);

const mcpEndpoint = `${window.location.origin}/api/mcp`;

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

onMounted(() => loadData());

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
    toastApiError(err, t("adminTokens.createFailed"));
  } finally {
    creating.value = false;
  }
}

async function copyText(text: string, successMessage = t("common.copied")) {
  await copyWithToast(text, {
    success: successMessage,
    error: t("common.copyFailed"),
  });
}

async function handleDelete(id: number) {
  const ok = await optimisticRemove(id, () => apiClient.deleteToken(id), {
    fallbackError: t("common.error"),
  });
  if (ok) batch.removeFromSelection(id);
}

async function confirmBatchRevoke() {
  const ids = batch.selectedItems.value.map((item) => item.id);
  if (ids.length === 0 || batch.effectiveBusy.value) return;
  const ok = await confirmDialog({
    title: t("adminConfirm.batchRevokeTokensTitle"),
    description: t("adminConfirm.batchRevokeTokensDesc", { count: ids.length }),
    confirmLabel: t("adminTokens.batchRevoke"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (!ok) return;

  batch.busy.value = true;
  try {
    const res = await apiClient.batchTokens({ ids, action: "delete" });
    const removed = new Set(res.affectedIds.length > 0 ? res.affectedIds : ids);
    tokens.value = tokens.value.filter((item) => !removed.has(item.id));
    batch.clearSelection();
    toast.success(t("adminTokens.batchRevoked", { count: res.affectedCount }));
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    batch.busy.value = false;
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
  <RinColumn :gap="6" :class="{ 'admin-has-batch-bar': batch.hasSelection.value }">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <RinRow :gap="2" align="center" wrap>
        <AdminBatchControls
          :selecting="batch.selecting.value"
          :total="tokens.length"
          :selected-count="batch.selectedCount.value"
          :all-selected="batch.allSelected.value"
          :some-selected="batch.someSelected.value"
          :disabled="batch.effectiveBusy.value"
          @enter="batch.enterSelection"
          @exit="batch.exitSelection"
          @toggle-all="batch.toggleAll"
        />
      </RinRow>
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
        <RinCallout tone="success" :description="t('adminTokens.secretNotice')" compact>
          <RinCode
            :code="createdSecret"
            variant="row"
            copyable
            :copy-label="t('common.copy')"
            :copied-label="t('common.copied')"
          />
        </RinCallout>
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

    <AdminListState
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="tokens.length === 0"
      :empty-title="t('adminTokens.empty')"
      layout="list-card"
      :rows="3"
    >
      <div
        v-for="item in tokens"
        :key="item.id"
        class="admin-list-row admin-selectable-row"
        :data-selecting="batch.selecting.value ? 'true' : 'false'"
        :data-selected="batch.isSelected(item.id) ? 'true' : 'false'"
        style="padding: 0.875rem 1.25rem;"
        @click="batch.handleItemClick(item.id, $event)"
      >
        <RinRow :gap="3" align="start" style="min-width: 0; flex: 1 1 0%;">
          <RinCheckbox
            v-if="batch.selecting.value"
            class="admin-select-checkbox"
            :model-value="batch.isSelected(item.id)"
            :disabled="batch.effectiveBusy.value"
            :aria-label="t('adminBatch.selectItem', { label: item.name })"
            @select="(checked, ev) => batch.toggleItem(item.id, checked, ev)"
          />
          <RinColumn :gap="1" style="min-width: 0; flex: 1 1 0%;">
            <RinRow :gap="2" align="center">
              <span class="rin-text" data-size="sm" data-weight="medium">{{ item.name }}</span>
              <RinBadge tone="muted">{{ item.prefix }}...</RinBadge>
            </RinRow>
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ t("adminTokens.createdAt", { date: formatIsoDate(item.createdAt) }) }} ·
              {{
                t("adminTokens.lastUsed", {
                  date: item.lastUsedAt ? formatIsoDate(item.lastUsedAt) : t("adminTokens.neverUsed"),
                })
              }}
            </span>
          </RinColumn>
        </RinRow>
        <RinDropdownMenu :items="getTokenMenuItems(item)" :aria-label="t('common.moreActions')" />
      </div>
    </AdminListState>

    <RinCard variant="elevated" padding="md">
      <RinColumn :gap="4">
        <RinRow align="center" justify="between" wrap :gap="3">
          <span class="rin-text" data-size="sm" data-weight="semibold">
            {{ t("adminTokens.usageHeading") }}
          </span>
          <RinSegmented
            :model-value="usageTab"
            :options="[
              { value: 'mcp', label: t('adminTokens.usageMcpTab') },
              { value: 'rest', label: t('adminTokens.usageRestTab') },
            ]"
            @update:model-value="usageTab = $event as 'mcp' | 'rest'"
          />
        </RinRow>

        <template v-if="usageTab === 'mcp'">
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ t("adminTokens.mcpHint") }}
          </span>
          <RinColumn :gap="2">
            <span class="rin-text" data-size="xs" data-weight="medium">
              {{ t("adminTokens.mcpEndpointLabel") }}
            </span>
            <RinCode
              :code="mcpEndpoint"
              variant="row"
              copyable
              :copy-label="t('common.copy')"
              :copied-label="t('common.copied')"
            />
          </RinColumn>
          <RinColumn :gap="2">
            <span class="rin-text" data-size="xs" data-weight="medium">
              {{ t("adminTokens.mcpConfigLabel") }}
            </span>
            <RinCode
              :code="mcpConfigSnippet"
              variant="block"
              copyable
              :copy-label="t('common.copy')"
              :copied-label="t('common.copied')"
              @copied="copyText(mcpConfigSnippet, t('adminTokens.mcpConfigCopied'))"
            />
          </RinColumn>
        </template>

        <template v-else>
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ t("adminTokens.restHint") }}
          </span>
          <RinCode
            :code="restCurlSnippet"
            variant="block"
            copyable
            :copy-label="t('common.copy')"
            :copied-label="t('common.copied')"
          />
        </template>
      </RinColumn>
    </RinCard>

    <AdminBatchBar
      :open="batch.hasSelection.value"
      :selected-count="batch.selectedCount.value"
      :busy="batch.effectiveBusy.value"
      @clear="batch.clearSelection"
    >
      <template #actions>
        <RinButton
          type="button"
          variant="danger"
          size="sm"
          :disabled="batch.effectiveBusy.value"
          @click="void confirmBatchRevoke()"
        >
          <Trash2 :size="14" />
          <span>{{ t("adminTokens.batchRevoke") }}</span>
        </RinButton>
      </template>
    </AdminBatchBar>
  </RinColumn>
</template>
