<script setup lang="ts">
import { toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import { AdminSectionCard, AdminSkeleton } from "@openrin/admin-ui";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinColumn,
  RinEmptyState,
  RinRow,
  toast,
} from "@openrin/ui";
import { Pencil, Plus, Send, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import {
  type NotificationChannelDTO,
  type NotificationEventDTO,
  type NotificationProviderDTO,
  notificationsApi,
} from "./api.ts";
import ChannelEditorDialog from "./ChannelEditorDialog.vue";

const { locale, t } = useAdminI18n();

const loading = ref(true);
const providers = ref<NotificationProviderDTO[]>([]);
const events = ref<NotificationEventDTO[]>([]);
const channels = ref<NotificationChannelDTO[]>([]);

const editorOpen = ref(false);
const editingChannel = ref<NotificationChannelDTO | null>(null);
const testingId = ref<number | null>(null);
const togglingId = ref<number | null>(null);

const providerById = computed(() => new Map(providers.value.map((p) => [p.id, p])));
const eventById = computed(() => new Map(events.value.map((e) => [e.id, e])));

function localizeName(fallback: string, i18n?: Record<string, { name?: string }>): string {
  return i18n?.[locale.value]?.name || fallback;
}

function formatChannelTarget(ch: NotificationChannelDTO): string {
  const cfg = ch.config;
  if (Array.isArray(cfg.to) && cfg.to.length > 0) {
    return cfg.to.join(", ");
  }
  if (typeof cfg.url === "string" && cfg.url) {
    return cfg.url;
  }
  return "";
}

function formatEventLabel(eventId: string): string {
  if (eventId === "*") return t("adminNotifications.allEvents");
  const ev = eventById.value.get(eventId);
  return ev ? localizeName(ev.name, ev.i18n) : eventId;
}

async function loadAll() {
  loading.value = true;
  try {
    const [metaRes, channelsRes] = await Promise.all([
      notificationsApi.getMeta(),
      notificationsApi.listChannels(),
    ]);
    providers.value = metaRes.providers;
    events.value = metaRes.events;
    channels.value = channelsRes.items;
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void loadAll();
});

function openCreate() {
  editingChannel.value = null;
  editorOpen.value = true;
}

function openEdit(ch: NotificationChannelDTO) {
  editingChannel.value = ch;
  editorOpen.value = true;
}

function handleSaved(item: NotificationChannelDTO) {
  const idx = channels.value.findIndex((c) => c.id === item.id);
  if (idx >= 0) {
    channels.value[idx] = item;
  } else {
    channels.value.push(item);
  }
}

async function handleToggle(ch: NotificationChannelDTO) {
  if (togglingId.value !== null) return;
  togglingId.value = ch.id;
  try {
    const res = await notificationsApi.toggleChannel(ch.id);
    handleSaved(res.item);
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    togglingId.value = null;
  }
}

async function handleTest(ch: NotificationChannelDTO) {
  if (testingId.value !== null) return;
  testingId.value = ch.id;
  try {
    const res = await notificationsApi.testChannel(ch.id, "test.ping");
    if (res.result.ok) {
      toast.success(t("adminNotifications.testSuccess"));
    } else {
      toast.error(
        t("adminNotifications.testFailed", { error: res.result.error ?? "Unknown error" }),
      );
    }
    const listRes = await notificationsApi.listChannels();
    channels.value = listRes.items;
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    testingId.value = null;
  }
}

async function handleDelete(ch: NotificationChannelDTO) {
  const confirmed = await confirmDialog({
    title: t("adminNotifications.deleteTitle"),
    description: t("adminNotifications.deleteConfirm", { name: ch.name }),
    confirmLabel: t("common.delete"),
    tone: "danger",
  });
  if (!confirmed) return;
  try {
    await notificationsApi.deleteChannel(ch.id);
    channels.value = channels.value.filter((item) => item.id !== ch.id);
    toast.success(t("adminNotifications.deleted"));
  } catch (err) {
    toastApiError(err, t("common.error"));
  }
}
</script>

<template>
  <div>
    <AdminSkeleton v-if="loading" variant="list" />
    <RinColumn v-else :gap="5">
      <AdminSectionCard
        :title="t('adminNotifications.providersTitle')"
        :description="t('adminNotifications.providersDesc')"
        :gap="3"
      >
        <div class="notifications-provider-strip">
          <div v-for="p in providers" :key="p.id" class="notifications-provider-pill">
            <span class="rin-text" data-size="xs" data-weight="semibold">
              {{ localizeName(p.name, p.i18n) }}
            </span>
            <RinBadge :tone="p.runtimeStatus.available ? 'success' : 'muted'">
              {{ p.runtimeStatus.detail || (p.runtimeStatus.available ? t("common.enabled") : t("common.disabled")) }}
            </RinBadge>
          </div>
        </div>
      </AdminSectionCard>

      <AdminSectionCard
        :title="t('adminNotifications.channelsTitle')"
        :description="t('adminNotifications.channelsDesc')"
        :gap="4"
      >
        <template #actions>
          <RinButton type="button" size="sm" @click="openCreate">
            <Plus :size="15" />
            <span>{{ t("adminNotifications.addChannel") }}</span>
          </RinButton>
        </template>

        <RinEmptyState
          v-if="channels.length === 0"
          :title="t('adminNotifications.emptyTitle')"
          :description="t('adminNotifications.emptyDesc')"
        >
          <template #action>
            <RinButton type="button" size="sm" @click="openCreate">
              <Plus :size="15" />
              <span>{{ t("adminNotifications.addChannel") }}</span>
            </RinButton>
          </template>
        </RinEmptyState>

        <RinColumn v-else :gap="3">
          <div v-for="ch in channels" :key="ch.id" class="notifications-channel-card">
            <RinColumn :gap="3">
              <RinRow :gap="3" align="center" justify="between" wrap>
                <RinColumn :gap="1" style="min-width: 0; flex: 1 1 16rem;">
                  <div class="notifications-channel-meta">
                    <span class="rin-text" data-size="sm" data-weight="semibold">{{ ch.name }}</span>
                    <RinBadge tone="muted">
                      {{
                        providerById.get(ch.providerId)
                          ? localizeName(
                              providerById.get(ch.providerId)!.name,
                              providerById.get(ch.providerId)!.i18n,
                            )
                          : ch.providerId
                      }}
                    </RinBadge>
                    <RinBadge :tone="ch.enabled ? 'success' : 'muted'">
                      {{ ch.enabled ? t("common.enabled") : t("common.disabled") }}
                    </RinBadge>
                    <RinBadge
                      v-if="ch.lastStatus"
                      :tone="ch.lastStatus === 'ok' ? 'success' : 'danger'"
                    >
                      {{ ch.lastStatus === "ok" ? t("adminNotifications.lastOk") : t("adminNotifications.lastError") }}
                    </RinBadge>
                  </div>
                  <span v-if="formatChannelTarget(ch)" class="rin-text" data-size="xs" data-tone="muted">
                    {{ formatChannelTarget(ch) }}
                  </span>
                  <span v-if="ch.lastError" class="rin-text" data-size="xs" data-tone="danger">
                    {{ ch.lastError }}
                  </span>
                </RinColumn>

                <RinRow :gap="2" align="center" wrap>
                  <RinButton
                    type="button"
                    size="sm"
                    variant="secondary"
                    :disabled="testingId === ch.id"
                    @click="handleTest(ch)"
                  >
                    <Send :size="14" />
                    <span>{{ testingId === ch.id ? t("adminNotifications.testing") : t("adminNotifications.test") }}</span>
                  </RinButton>
                  <RinButton
                    type="button"
                    size="sm"
                    variant="secondary"
                    :disabled="togglingId === ch.id"
                    @click="handleToggle(ch)"
                  >
                    {{ ch.enabled ? t("common.disable") : t("common.enable") }}
                  </RinButton>
                  <RinButton type="button" size="sm" variant="secondary" @click="openEdit(ch)">
                    <Pencil :size="14" />
                    <span>{{ t("common.edit") }}</span>
                  </RinButton>
                  <RinButton type="button" size="sm" variant="ghost" @click="handleDelete(ch)">
                    <Trash2 :size="14" />
                  </RinButton>
                </RinRow>
              </RinRow>

              <div class="notifications-channel-meta">
                <RinBadge v-for="ev in ch.events" :key="ev" tone="muted">
                  {{ formatEventLabel(ev) }}
                </RinBadge>
              </div>
            </RinColumn>
          </div>
        </RinColumn>
      </AdminSectionCard>
    </RinColumn>

    <ChannelEditorDialog
      v-model:open="editorOpen"
      :channel="editingChannel"
      :providers="providers"
      :events="events"
      @saved="handleSaved"
    />
  </div>
</template>
