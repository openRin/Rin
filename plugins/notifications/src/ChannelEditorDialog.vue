<script setup lang="ts">
import { toastApiError, useAdminI18n } from "@openrin/admin-sdk";
import type { PluginConfigField } from "@openrin/plugin-kernel/server";
import {
  RinBadge,
  RinButton,
  RinCheckbox,
  RinColumn,
  RinDialog,
  RinGrid,
  RinInput,
  RinRow,
  RinSelect,
  RinTextarea,
  toast,
} from "@openrin/ui";
import { ChevronDown, ChevronRight, Plus, X } from "lucide-vue-next";
import { computed, reactive, ref, watch } from "vue";
import {
  type ChannelTemplatesDTO,
  type NotificationChannelDTO,
  type NotificationEventDTO,
  type NotificationProviderDTO,
  notificationsApi,
} from "./api.ts";

const props = defineProps<{
  open: boolean;
  channel: NotificationChannelDTO | null;
  providers: readonly NotificationProviderDTO[];
  events: readonly NotificationEventDTO[];
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  saved: [item: NotificationChannelDTO];
}>();

const { locale, t } = useAdminI18n();

const saving = ref(false);
const showTemplates = ref(false);
const selectedTemplateScope = ref<string>("default");
const newRecipientDraft = reactive<Record<string, string>>({});

const form = reactive({
  name: "",
  providerId: "webhook",
  enabled: true,
  allEvents: true,
  selectedEvents: [] as string[],
  config: {} as Record<string, unknown>,
  templates: {
    default: { subject: "", body: "" },
    byEvent: {} as Record<string, { subject: string; body: string }>,
  },
});

function localizeMeta(
  fallback: { name: string; description?: string },
  i18n?: Record<string, { name?: string; description?: string }>,
) {
  const loc = i18n?.[locale.value];
  return {
    name: loc?.name || fallback.name,
    description: loc?.description || fallback.description || "",
  };
}

function localizeField(field: PluginConfigField) {
  const loc = "i18n" in field ? field.i18n?.[locale.value] : undefined;
  const fallbackPlaceholder = "placeholder" in field ? (field.placeholder ?? "") : "";
  return {
    label: loc?.label || field.label,
    placeholder: loc?.placeholder || fallbackPlaceholder,
  };
}

const currentProvider = computed(
  () => props.providers.find((p) => p.id === form.providerId) ?? props.providers[0] ?? null,
);

const providerOptions = computed(() =>
  props.providers.map((p) => ({
    value: p.id,
    label: localizeMeta(p, p.i18n).name,
  })),
);

const templateScopeOptions = computed(() => [
  { value: "default", label: t("adminNotifications.templateDefaultScope") },
  ...props.events.map((e) => ({
    value: e.id,
    label: `${localizeMeta(e, e.i18n).name} (${e.id})`,
  })),
]);

const activeTemplateEntry = computed({
  get() {
    if (selectedTemplateScope.value === "default") {
      return form.templates.default;
    }
    if (!form.templates.byEvent[selectedTemplateScope.value]) {
      form.templates.byEvent[selectedTemplateScope.value] = { subject: "", body: "" };
    }
    return form.templates.byEvent[selectedTemplateScope.value]!;
  },
  set(val: { subject: string; body: string }) {
    if (selectedTemplateScope.value === "default") {
      form.templates.default = val;
    } else {
      form.templates.byEvent[selectedTemplateScope.value] = val;
    }
  },
});

const availableVariables = computed(() => {
  const base = [
    "siteName",
    "siteOrigin",
    "event",
    "timestamp",
    "title",
    "author",
    "content",
    "url",
    "status",
  ];
  if (selectedTemplateScope.value !== "default") {
    const ev = props.events.find((e) => e.id === selectedTemplateScope.value);
    if (ev?.variables.length) {
      return [...new Set([...base, ...ev.variables])];
    }
  }
  return base;
});

function initFromProps() {
  const ch = props.channel;
  const fallbackProvider = props.providers[0]?.id ?? "webhook";
  form.name = ch?.name ?? "";
  form.providerId = ch?.providerId ?? fallbackProvider;
  form.enabled = ch ? ch.enabled : true;
  const events = ch?.events ?? ["*"];
  form.allEvents = events.includes("*");
  form.selectedEvents = form.allEvents ? [] : [...events];
  form.config = ch ? { ...ch.config } : {};

  const tpl = ch?.templates ?? {};
  form.templates.default = {
    subject: tpl.default?.subject ?? "",
    body: tpl.default?.body ?? "",
  };
  form.templates.byEvent = {};
  for (const [k, v] of Object.entries(tpl.byEvent ?? {})) {
    form.templates.byEvent[k] = {
      subject: v.subject ?? "",
      body: v.body ?? "",
    };
  }
  selectedTemplateScope.value = "default";
  showTemplates.value = Boolean(
    form.templates.default.subject ||
      form.templates.default.body ||
      Object.values(form.templates.byEvent).some((v) => v.subject || v.body),
  );
  for (const key of Object.keys(newRecipientDraft)) {
    delete newRecipientDraft[key];
  }
}

watch(
  () => [props.open, props.channel] as const,
  ([isOpen]) => {
    if (isOpen) initFromProps();
  },
  { immediate: true },
);

function toggleEvent(eventId: string, checked: boolean) {
  if (checked) {
    if (!form.selectedEvents.includes(eventId)) {
      form.selectedEvents = [...form.selectedEvents, eventId];
    }
  } else {
    form.selectedEvents = form.selectedEvents.filter((id) => id !== eventId);
  }
}

function getArrayValue(key: string): string[] {
  const val = form.config[key];
  return Array.isArray(val) ? val.map((item) => String(item)) : [];
}

function addRecipient(key: string) {
  const raw = (newRecipientDraft[key] ?? "").trim();
  if (!raw) return;
  const parts = raw
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const current = getArrayValue(key);
  form.config[key] = [...new Set([...current, ...parts])];
  newRecipientDraft[key] = "";
}

function removeRecipient(key: string, value: string) {
  form.config[key] = getArrayValue(key).filter((item) => item !== value);
}

function insertVariable(varName: string) {
  const token = `{{${varName}}}`;
  activeTemplateEntry.value.body = activeTemplateEntry.value.body
    ? `${activeTemplateEntry.value.body}${activeTemplateEntry.value.body.endsWith(" ") ? "" : " "}${token}`
    : token;
}

function buildTemplatesPayload(): ChannelTemplatesDTO {
  const out: ChannelTemplatesDTO = {};
  const defSubj = form.templates.default.subject.trim();
  const defBody = form.templates.default.body.trim();
  if (defSubj || defBody) {
    out.default = {
      ...(defSubj ? { subject: defSubj } : {}),
      ...(defBody ? { body: defBody } : {}),
    };
  }
  const byEvent: Record<string, { subject?: string; body?: string }> = {};
  for (const [ev, entry] of Object.entries(form.templates.byEvent)) {
    const subj = entry.subject.trim();
    const body = entry.body.trim();
    if (subj || body) {
      byEvent[ev] = { ...(subj ? { subject: subj } : {}), ...(body ? { body } : {}) };
    }
  }
  if (Object.keys(byEvent).length > 0) {
    out.byEvent = byEvent;
  }
  return out;
}

async function handleSubmit() {
  if (!form.name.trim()) {
    toast.error(t("adminNotifications.nameRequired"));
    return;
  }
  const events = form.allEvents ? ["*"] : form.selectedEvents;
  if (events.length === 0) {
    toast.error(t("adminNotifications.eventsRequired"));
    return;
  }

  // Flush any unsubmitted recipient text draft automatically
  for (const field of currentProvider.value?.configSchema ?? []) {
    if (field.type === "stringArray" && newRecipientDraft[field.key]?.trim()) {
      addRecipient(field.key);
    }
  }

  saving.value = true;
  try {
    const payload = {
      name: form.name.trim(),
      providerId: form.providerId,
      enabled: form.enabled,
      events,
      config: { ...form.config },
      templates: buildTemplatesPayload(),
    };
    const res = props.channel
      ? await notificationsApi.updateChannel(props.channel.id, payload)
      : await notificationsApi.createChannel(payload);
    toast.success(t("adminNotifications.saved"));
    emit("saved", res.item);
    emit("update:open", false);
  } catch (err) {
    toastApiError(err, t("adminNotifications.saveFailed"));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <RinDialog
    :open="props.open"
    size="lg"
    :title="props.channel ? t('adminNotifications.editChannel') : t('adminNotifications.addChannel')"
    @update:open="emit('update:open', $event)"
  >
    <form id="notifications-channel-form" @submit.prevent="handleSubmit">
      <RinColumn :gap="4">
        <RinGrid :cols="2" :gap="3">
          <RinInput
            id="notif-name"
            v-model="form.name"
            :label="t('adminNotifications.channelName')"
            :placeholder="t('adminNotifications.channelNamePlaceholder')"
            required
          />
          <RinSelect
            id="notif-provider"
            v-model="form.providerId"
            :label="t('adminNotifications.providerLabel')"
            :options="providerOptions"
            :disabled="Boolean(props.channel)"
          />
        </RinGrid>

        <RinRow v-if="currentProvider" :gap="2" align="center" wrap>
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ localizeMeta(currentProvider, currentProvider.i18n).description }}
          </span>
          <RinBadge v-if="currentProvider.runtimeStatus.detail" tone="muted">
            {{ currentProvider.runtimeStatus.detail }}
          </RinBadge>
        </RinRow>

        <RinCheckbox
          id="notif-enabled"
          v-model="form.enabled"
          :label="t('adminNotifications.enabledLabel')"
        />

        <!-- Dynamic Provider Configuration -->
        <RinColumn v-if="currentProvider" :gap="3">
          <template v-for="field in currentProvider.configSchema" :key="field.key">
            <RinInput
              v-if="field.type === 'string' || field.type === 'url'"
              :id="`notif-cfg-${field.key}`"
              :model-value="String(form.config[field.key] ?? '')"
              :label="localizeField(field).label"
              :placeholder="localizeField(field).placeholder"
              :required="field.required"
              @update:model-value="form.config[field.key] = $event"
            />
            <RinInput
              v-else-if="field.type === 'secret'"
              :id="`notif-cfg-${field.key}`"
              type="password"
              :model-value="String(form.config[field.key] ?? '')"
              :label="localizeField(field).label"
              :placeholder="
                props.channel?.setSecrets.includes(field.key)
                  ? t('adminNotifications.secretKeepPlaceholder')
                  : localizeField(field).placeholder
              "
              @update:model-value="form.config[field.key] = $event"
            />
            <RinTextarea
              v-else-if="field.type === 'textarea'"
              :id="`notif-cfg-${field.key}`"
              :rows="3"
              :model-value="String(form.config[field.key] ?? '')"
              :label="localizeField(field).label"
              :placeholder="localizeField(field).placeholder"
              @update:model-value="form.config[field.key] = $event"
            />
            <RinCheckbox
              v-else-if="field.type === 'boolean'"
              :id="`notif-cfg-${field.key}`"
              :model-value="Boolean(form.config[field.key])"
              :label="localizeField(field).label"
              @update:model-value="form.config[field.key] = $event"
            />
            <RinSelect
              v-else-if="field.type === 'select' && field.options"
              :id="`notif-cfg-${field.key}`"
              :model-value="String(form.config[field.key] ?? field.options[0]?.value ?? '')"
              :label="localizeField(field).label"
              :options="field.options.map((o) => ({ value: o.value, label: o.label }))"
              @update:model-value="form.config[field.key] = $event"
            />
            <RinColumn v-else-if="field.type === 'stringArray'" :gap="2">
              <RinRow :gap="2" align="end">
                <div style="flex: 1 1 0; min-width: 0;">
                  <RinInput
                    :id="`notif-cfg-${field.key}`"
                    :model-value="newRecipientDraft[field.key] ?? ''"
                    :label="localizeField(field).label"
                    :placeholder="localizeField(field).placeholder"
                    @update:model-value="newRecipientDraft[field.key] = $event"
                    @keydown.enter.prevent="addRecipient(field.key)"
                  />
                </div>
                <RinButton type="button" variant="secondary" size="sm" @click="addRecipient(field.key)">
                  <Plus :size="14" />
                  <span>{{ t("common.add") }}</span>
                </RinButton>
              </RinRow>
              <div v-if="getArrayValue(field.key).length > 0" class="notifications-recipients-list">
                <span
                  v-for="item in getArrayValue(field.key)"
                  :key="item"
                  class="notifications-recipient-tag"
                >
                  <span>{{ item }}</span>
                  <button
                    type="button"
                    class="notifications-recipient-remove"
                    :aria-label="t('common.delete')"
                    @click="removeRecipient(field.key, item)"
                  >
                    <X :size="12" />
                  </button>
                </span>
              </div>
            </RinColumn>
          </template>
        </RinColumn>

        <!-- Subscribed Events -->
        <RinColumn :gap="2">
          <span class="rin-text" data-size="sm" data-weight="medium">
            {{ t("adminNotifications.eventsLabel") }}
          </span>
          <RinCheckbox
            id="notif-events-all"
            v-model="form.allEvents"
            :label="t('adminNotifications.allEvents')"
          />
          <RinGrid v-if="!form.allEvents" :cols="2" :gap="2">
            <RinCheckbox
              v-for="ev in props.events"
              :key="ev.id"
              :id="`notif-ev-${ev.id}`"
              :model-value="form.selectedEvents.includes(ev.id)"
              :label="localizeMeta(ev, ev.i18n).name"
              @update:model-value="toggleEvent(ev.id, $event)"
            />
          </RinGrid>
        </RinColumn>

        <!-- Progressive Disclosure Templates -->
        <RinColumn :gap="2">
          <RinButton
            type="button"
            variant="ghost"
            size="sm"
            style="width: fit-content;"
            @click="showTemplates = !showTemplates"
          >
            <ChevronDown v-if="showTemplates" :size="15" />
            <ChevronRight v-else :size="15" />
            <span>{{ t("adminNotifications.templatesToggle") }}</span>
          </RinButton>

          <div v-if="showTemplates" class="notifications-template-box">
            <RinColumn :gap="3">
              <RinSelect
                id="notif-tpl-scope"
                v-model="selectedTemplateScope"
                :label="t('adminNotifications.templateScope')"
                :options="templateScopeOptions"
              />
              <RinInput
                v-if="currentProvider?.supportsSubject"
                id="notif-tpl-subject"
                v-model="activeTemplateEntry.subject"
                :label="t('adminNotifications.templateSubject')"
                :placeholder="t('adminNotifications.templateSubjectPlaceholder')"
              />
              <RinTextarea
                id="notif-tpl-body"
                v-model="activeTemplateEntry.body"
                :rows="4"
                :label="
                  currentProvider?.category === 'webhook'
                    ? t('adminNotifications.templateWebhookBody')
                    : t('adminNotifications.templateBody')
                "
                :placeholder="
                  currentProvider?.category === 'webhook'
                    ? t('adminNotifications.templateWebhookBodyPlaceholder')
                    : t('adminNotifications.templateBodyPlaceholder')
                "
              />
              <RinColumn :gap="1">
                <span class="rin-text" data-size="xs" data-tone="muted">
                  {{ t("adminNotifications.templateVariablesHint") }}
                </span>
                <div class="notifications-var-chips">
                  <button
                    v-for="vName in availableVariables"
                    :key="vName"
                    type="button"
                    class="notifications-var-chip"
                    @click="insertVariable(vName)"
                  >
                    {{ `\{\{${vName}\}\}` }}
                  </button>
                </div>
              </RinColumn>
            </RinColumn>
          </div>
        </RinColumn>
        <RinRow :gap="2" justify="end">
          <RinButton type="button" variant="secondary" @click="emit('update:open', false)">
            {{ t("common.cancel") }}
          </RinButton>
          <RinButton type="submit" :disabled="saving">
            {{ saving ? t("common.saving") : t("common.save") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </form>
  </RinDialog>
</template>
