<script setup lang="ts">
import type { AdminCommentDTO, CommentStatus } from "@openrin/contracts";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinEmptyState,
  RinRow,
  toast,
} from "@openrin/ui";
import { Check, Trash2, X } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const { t } = useAdminI18n();
const items = ref<AdminCommentDTO[]>([]);
const filter = ref<"" | CommentStatus>("");
const loading = ref(true);
const hasLoaded = ref(false);
let loadSeq = 0;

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

const cachedComments = apiClient.peekAdminComments(filter.value || undefined);
if (cachedComments) {
  items.value = cachedComments.items;
  loading.value = false;
  hasLoaded.value = true;
}

async function load() {
  const cached = apiClient.peekAdminComments(filter.value || undefined);
  if (cached) {
    items.value = cached.items;
    hasLoaded.value = true;
  }
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const res = await apiClient.listAdminComments(filter.value || undefined);
    if (seq !== loadSeq) return;
    items.value = res.items;
    hasLoaded.value = true;
  } catch (err) {
    if (seq !== loadSeq) return;
    toast.error(err instanceof ApiClientError ? err.message : t("adminComments.loadFailed"));
  } finally {
    if (seq === loadSeq) {
      loading.value = false;
    }
  }
}

onMounted(load);

async function moderate(id: number, status: CommentStatus) {
  const idx = items.value.findIndex((item) => item.id === id);
  if (idx === -1) return;
  const prev = items.value[idx];
  if (!prev) return;
  const activeFilter = filter.value;

  if (activeFilter && activeFilter !== status) {
    items.value.splice(idx, 1);
  } else {
    items.value[idx] = { ...prev, status };
  }

  try {
    await apiClient.moderateComment(id, status);
  } catch (err) {
    const currentIdx = items.value.findIndex((item) => item.id === id);
    if (currentIdx !== -1) {
      items.value[currentIdx] = prev;
    } else if (!filter.value || filter.value === prev.status) {
      items.value.splice(Math.min(idx, items.value.length), 0, prev);
    }
    toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
  }
}

async function remove(id: number) {
  const idx = items.value.findIndex((item) => item.id === id);
  if (idx === -1) return;
  const removed = items.value[idx];
  if (!removed) return;
  const detachedChildIds: number[] = [];

  items.value.splice(idx, 1);
  for (const child of items.value) {
    if (child.parentId === id) {
      detachedChildIds.push(child.id);
      child.parentId = null;
    }
  }

  try {
    await apiClient.deleteComment(id);
  } catch (err) {
    if (!items.value.some((item) => item.id === removed.id)) {
      items.value.splice(Math.min(idx, items.value.length), 0, removed);
    }
    for (const child of items.value) {
      if (detachedChildIds.includes(child.id)) {
        child.parentId = id;
      }
    }
    toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
  }
}

async function confirmReject(c: AdminCommentDTO) {
  const ok = await confirmDialog({
    title: t("adminConfirm.rejectCommentTitle"),
    description: t("adminConfirm.rejectCommentDesc", { author: c.authorName }),
    confirmLabel: t("adminComments.reject"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    await moderate(c.id, "rejected");
  }
}

async function confirmRemove(c: AdminCommentDTO) {
  const ok = await confirmDialog({
    title: t("adminConfirm.deleteCommentTitle"),
    description: t("adminConfirm.deleteCommentDesc", { author: c.authorName }),
    confirmLabel: t("common.delete"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (ok) {
    await remove(c.id);
  }
}

function getCommentMenuItems(c: AdminCommentDTO): RinDropdownMenuItem[] {
  const menu: RinDropdownMenuItem[] = [];
  if (c.status !== "rejected") {
    menu.push({
      id: "reject",
      label: t("adminComments.reject"),
      icon: X,
      tone: "danger",
      onSelect: () => {
        void confirmReject(c);
      },
    });
  }
  menu.push({
    id: "delete",
    label: t("common.delete"),
    icon: Trash2,
    tone: "danger",
    onSelect: () => {
      void confirmRemove(c);
    },
  });
  return menu;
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

    <div v-if="loading && !hasLoaded" class="admin-loading">{{ t("common.loading") }}</div>
    <RinEmptyState v-else-if="items.length === 0" :title="t('adminComments.empty')" />

    <RinColumn v-else :gap="3" :class="{ 'admin-list-refreshing': loading }">
      <TransitionGroup name="admin-list">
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
                <Check :size="14" />
                <span>{{ t("adminComments.approve") }}</span>
              </RinButton>
              <RinDropdownMenu :items="getCommentMenuItems(c)" :aria-label="t('common.moreActions')" />
            </RinRow>
          </RinRow>
        </RinCard>
      </TransitionGroup>
    </RinColumn>
  </RinColumn>
</template>
