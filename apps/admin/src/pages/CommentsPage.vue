<script setup lang="ts">
import type { AdminCommentDTO, CommentStatus } from "@rin/contracts";
import { RinAlert, RinBadge, RinButton, RinCard, RinColumn, RinEmptyState, RinRow } from "@rin/ui";
import { Check, Trash2, X } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const { t } = useAdminI18n();
const items = ref<AdminCommentDTO[]>([]);
const filter = ref<"" | CommentStatus>("");
const loading = ref(true);
const errorMsg = ref("");

function statusLabel(status: CommentStatus): string {
  switch (status) {
    case "approved":
      return t("adminComments.approved");
    case "rejected":
      return t("adminComments.rejected");
    default:
      return t("adminComments.pending");
  }
}

async function load() {
  loading.value = true;
  errorMsg.value = "";
  try {
    const res = await apiClient.listAdminComments(filter.value || undefined);
    items.value = res.items;
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminComments.loadFailed");
  } finally {
    loading.value = false;
  }
}

onMounted(load);

async function moderate(id: number, status: CommentStatus) {
  await apiClient.moderateComment(id, status);
  await load();
}

async function remove(id: number) {
  await apiClient.deleteComment(id);
  await load();
}
</script>

<template>
  <RinColumn :gap="4">
    <RinRow :gap="2" wrap>
      <RinButton
        v-for="tab in (['', 'pending', 'approved', 'rejected'] as const)"
        :key="tab"
        :variant="filter === tab ? 'primary' : 'secondary'"
        size="sm"
        @click="filter = tab; load()"
      >
        {{ tab ? statusLabel(tab) : t("common.all") }}
      </RinButton>
    </RinRow>

    <RinAlert v-if="errorMsg" tone="error">{{ errorMsg }}</RinAlert>

    <div v-if="loading" class="admin-loading">{{ t("common.loading") }}</div>
    <RinEmptyState v-else-if="items.length === 0" :title="t('adminComments.empty')" />

    <RinColumn v-else :gap="3">
      <RinCard v-for="c in items" :key="c.id" variant="elevated" padding="md">
        <RinRow :gap="3" align="start" justify="between" wrap>
          <RinColumn :gap="1" style="flex: 1 1 0%; min-width: 0;">
            <RinRow :gap="2" align="center" wrap class="rin-text" data-size="xs">
              <span class="rin-text" data-weight="semibold">{{ c.authorName }}</span>
              <span v-if="c.guestEmail" class="rin-text" data-tone="muted">({{ c.guestEmail }})</span>
              <RinBadge
                :tone="c.status === 'approved' ? 'success' : c.status === 'pending' ? 'warning' : 'muted'"
              >
                {{ statusLabel(c.status) }}
              </RinBadge>
              <span class="rin-text" data-tone="muted">{{ t("adminComments.onEntry", { title: c.entryTitle }) }}</span>
            </RinRow>
            <p class="rin-text" data-size="sm" style="white-space: pre-wrap; word-break: break-word;">{{ c.content }}</p>
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ c.createdAt.slice(0, 19).replace("T", " ") }}
            </span>
          </RinColumn>

          <RinRow :gap="1" align="center" style="flex-shrink: 0;">
            <RinButton
              v-if="c.status !== 'approved'"
              size="sm"
              variant="secondary"
              @click="moderate(c.id, 'approved')"
            >
              <Check width="14" height="14" />
              <span>{{ t("adminComments.approve") }}</span>
            </RinButton>
            <RinButton
              v-if="c.status !== 'rejected'"
              size="sm"
              variant="secondary"
              @click="moderate(c.id, 'rejected')"
            >
              <X width="14" height="14" />
              <span>{{ t("adminComments.reject") }}</span>
            </RinButton>
            <RinButton size="sm" variant="ghost" :title="t('common.delete')" @click="remove(c.id)">
              <Trash2 width="14" height="14" class="rin-text" data-tone="danger" />
            </RinButton>
          </RinRow>
        </RinRow>
      </RinCard>
    </RinColumn>
  </RinColumn>
</template>
