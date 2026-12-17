<script setup lang="ts">
import { formatIsoDate } from "@openrin/admin-runtime";
import { AdminBatchBar, AdminBatchControls, AdminListState } from "@openrin/admin-ui";
import {
  RinBadge,
  RinButton,
  RinCallout,
  RinCard,
  RinCheckbox,
  RinCode,
  RinColumn,
  RinDialog,
  RinDropdownMenu,
  RinInput,
  RinPopover,
  RinRow,
  RinSegmented,
} from "@openrin/ui";
import { KeyRound, Plug, Trash2 } from "lucide-vue-next";
import { useTokensPage } from "./use-tokens-page.ts";

const {
  t,
  newName,
  creating,
  popoverOpen,
  secretDialogOpen,
  createdSecret,
  usageTab,
  tokens,
  loading,
  hasLoaded,
  batch,
  mcpEndpoint,
  buildMcpConfigJson,
  mcpConfigSnippet,
  restCurlSnippet,
  handleCreate,
  copyText,
  confirmBatchRevoke,
  getTokenMenuItems,
} = useTokensPage();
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
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminTokens.mcpHint") }}</span>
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
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("adminTokens.restHint") }}</span>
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
