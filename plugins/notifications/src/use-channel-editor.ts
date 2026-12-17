import { toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import type { PluginConfigField } from "@openrin/plugin-kernel/server";
import { toast } from "@openrin/ui";
import { computed, reactive, ref, watch } from "vue";
import {
  type ChannelTemplatesDTO,
  type NotificationChannelDTO,
  type NotificationEventDTO,
  type NotificationProviderDTO,
  notificationsApi,
} from "./api.ts";

export function useChannelEditor(
  props: {
    readonly open: boolean;
    readonly channel: NotificationChannelDTO | null;
    readonly providers: readonly NotificationProviderDTO[];
    readonly events: readonly NotificationEventDTO[];
  },
  emit: {
    (e: "update:open", value: boolean): void;
    (e: "saved", item: NotificationChannelDTO): void;
  },
) {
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
      if (selectedTemplateScope.value === "default") return form.templates.default;
      if (!form.templates.byEvent[selectedTemplateScope.value]) {
        form.templates.byEvent[selectedTemplateScope.value] = { subject: "", body: "" };
      }
      return form.templates.byEvent[selectedTemplateScope.value]!;
    },
    set(val: { subject: string; body: string }) {
      if (selectedTemplateScope.value === "default") form.templates.default = val;
      else form.templates.byEvent[selectedTemplateScope.value] = val;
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
      if (ev?.variables.length) return [...new Set([...base, ...ev.variables])];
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
      form.templates.byEvent[k] = { subject: v.subject ?? "", body: v.body ?? "" };
    }
    selectedTemplateScope.value = "default";
    showTemplates.value = Boolean(
      form.templates.default.subject ||
        form.templates.default.body ||
        Object.values(form.templates.byEvent).some((v) => v.subject || v.body),
    );
    for (const key of Object.keys(newRecipientDraft)) delete newRecipientDraft[key];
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
    form.config[key] = [...new Set([...getArrayValue(key), ...parts])];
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
      if (subj || body)
        byEvent[ev] = { ...(subj ? { subject: subj } : {}), ...(body ? { body } : {}) };
    }
    if (Object.keys(byEvent).length > 0) out.byEvent = byEvent;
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

  return {
    t,
    saving,
    showTemplates,
    selectedTemplateScope,
    newRecipientDraft,
    form,
    localizeMeta,
    localizeField,
    currentProvider,
    providerOptions,
    templateScopeOptions,
    activeTemplateEntry,
    availableVariables,
    toggleEvent,
    getArrayValue,
    addRecipient,
    removeRecipient,
    insertVariable,
    handleSubmit,
  };
}
