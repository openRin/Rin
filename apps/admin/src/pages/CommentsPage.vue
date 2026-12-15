<script setup lang="ts">
import type { AdminCommentDTO, CommentStatus, UserDTO } from "@rin/contracts";
import { RinBadge, RinButton, RinCard, RinEmptyState } from "@rin/ui";
import { Check, Trash2, X } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { ensureCurrentUser } from "../lib/session.ts";

const { t } = useAdminI18n();
const me = ref<UserDTO | null>(null);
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

onMounted(async () => {
  try {
    me.value = await ensureCurrentUser();
    await load();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : t("adminComments.authFailed");
    loading.value = false;
  }
});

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
  <AdminShell v-if="me" :user="me" :title="t('adminComments.title')">
    <div class="space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <RinButton
            v-for="tab in (['', 'pending', 'approved', 'rejected'] as const)"
            :key="tab"
            :variant="filter === tab ? 'primary' : 'secondary'"
            size="sm"
            @click="filter = tab; load()"
          >
            {{ tab ? statusLabel(tab) : t("common.all") }}
          </RinButton>
        </div>
      </div>

      <p v-if="errorMsg" class="text-xs text-[var(--rin-danger)]">{{ errorMsg }}</p>

      <div v-if="loading" class="text-xs text-[var(--rin-text-muted)]">{{ t("common.loading") }}</div>
      <RinEmptyState v-else-if="items.length === 0" :title="t('adminComments.empty')" />

      <div v-else class="space-y-3">
        <RinCard v-for="c in items" :key="c.id" variant="elevated" padding="md">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="space-y-1 min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2 text-xs">
                <span class="font-semibold text-[var(--rin-text)]">{{ c.authorName }}</span>
                <span v-if="c.guestEmail" class="text-[var(--rin-text-muted)]">({{ c.guestEmail }})</span>
                <RinBadge
                  :tone="c.status === 'approved' ? 'success' : c.status === 'pending' ? 'warning' : 'muted'"
                >
                  {{ statusLabel(c.status) }}
                </RinBadge>
                <span class="text-[var(--rin-text-muted)]">{{ t("adminComments.onEntry", { title: c.entryTitle }) }}</span>
              </div>
              <p class="text-sm text-[var(--rin-text)] whitespace-pre-wrap break-words">{{ c.content }}</p>
              <div class="text-[11px] text-[var(--rin-text-muted)]">
                {{ c.createdAt.slice(0, 19).replace("T", " ") }}
              </div>
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
              <RinButton
                v-if="c.status !== 'approved'"
                size="sm"
                variant="secondary"
                @click="moderate(c.id, 'approved')"
              >
                <Check class="w-3.5 h-3.5" />
                <span>{{ t("adminComments.approve") }}</span>
              </RinButton>
              <RinButton
                v-if="c.status !== 'rejected'"
                size="sm"
                variant="secondary"
                @click="moderate(c.id, 'rejected')"
              >
                <X class="w-3.5 h-3.5" />
                <span>{{ t("adminComments.reject") }}</span>
              </RinButton>
              <RinButton size="sm" variant="ghost" :title="t('common.delete')" @click="remove(c.id)">
                <Trash2 class="w-3.5 h-3.5 text-[var(--rin-danger)]" />
              </RinButton>
            </div>
          </div>
        </RinCard>
      </div>
    </div>
  </AdminShell>
</template>
