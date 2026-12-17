import { coreApi, useAdminI18n } from "@openrin/admin-runtime";
import type { ResourceUiManifest } from "@openrin/edge-core/resources";
import type { PluginConfigField } from "@openrin/plugin-kernel/schema";
import { confirmDialog, toast } from "@openrin/ui";
import { computed, ref, watch } from "vue";
import { useRoute } from "vue-router";
import {
  type ExtendedActionSpec,
  type ExtendedColumnSpec,
  type ExtendedFilterSpec,
  type ExtendedManifest,
  flattenLeafFields,
  formatResourceBadgeValue,
  formatResourceMetaValue,
  inferColumnRole,
  type LocalizedStringMap,
} from "./resource-helpers.ts";

export function useResourcePage() {
  const route = useRoute();
  const { t, locale } = useAdminI18n();

  const pluginId = computed(() => String(route.params.pluginId ?? ""));
  const resourceId = computed(() => String(route.params.resourceId ?? ""));

  const manifest = ref<ResourceUiManifest | null>(null);
  const items = ref<Record<string, unknown>[]>([]);
  const total = ref(0);
  const page = ref(1);
  const pageSize = 20;
  const search = ref("");
  const filterValues = ref<Record<string, string>>({});
  const selectedIds = ref<string[]>([]);
  const loading = ref(true);

  const formOpen = ref(false);
  const editingRowId = ref<string | null>(null);
  const formDraft = ref<Record<string, unknown>>({});
  const saving = ref(false);

  const formFields = computed<PluginConfigField[]>(
    () => (manifest.value?.form?.fields ?? []) as PluginConfigField[],
  );
  const leafFields = computed(() => flattenLeafFields(formFields.value));

  const pickText = (fallback: string, i18n?: LocalizedStringMap) =>
    i18n?.[locale.value] ?? fallback;
  const translateOrFallback = (key: string, fallback: string) => {
    const res = t(key);
    return res !== key ? res : fallback;
  };

  const manifestLabel = computed(() => {
    if (!manifest.value) return "";
    const ext = manifest.value as ExtendedManifest;
    return translateOrFallback(
      `adminResource.res_${ext.pluginId}_${ext.id}`,
      pickText(ext.label, ext.i18n),
    );
  });

  const extendedFilters = computed(() => (manifest.value?.filters ?? []) as ExtendedFilterSpec[]);
  const resolveActionLabel = (act: ExtendedActionSpec) =>
    translateOrFallback(
      `adminResource.action_${pluginId.value}_${act.id}`,
      pickText(act.label, act.i18n),
    );
  const resolveActionConfirm = (act: ExtendedActionSpec) =>
    translateOrFallback(
      `adminResource.confirm_${pluginId.value}_${act.id}`,
      act.confirm ? pickText(act.confirm, act.confirmI18n) : "",
    );

  const batchActions = computed(() =>
    ((manifest.value?.actions ?? []) as ExtendedActionSpec[]).filter(
      (a) => a.scope === "batch" || a.scope === "both",
    ),
  );
  const rowActions = computed(() =>
    ((manifest.value?.actions ?? []) as ExtendedActionSpec[]).filter(
      (a) => a.scope === "row" || a.scope === "both",
    ),
  );
  const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));

  const rowKey = (row: Record<string, unknown>) =>
    String(row[manifest.value?.primaryKey ?? "id"] ?? "");

  const structuredColumns = computed(() => {
    const cols = (manifest.value?.columns ?? []) as ExtendedColumnSpec[];
    const title: ExtendedColumnSpec[] = [];
    const subtitle: ExtendedColumnSpec[] = [];
    const badge: ExtendedColumnSpec[] = [];
    const meta: ExtendedColumnSpec[] = [];
    cols.forEach((col, idx) => {
      const role = inferColumnRole(col, idx);
      if (role === "title") title.push(col);
      else if (role === "subtitle") subtitle.push(col);
      else if (role === "badge") badge.push(col);
      else meta.push(col);
    });
    return { title, subtitle, badge, meta };
  });

  const formatBadgeValue = (col: ExtendedColumnSpec, raw: unknown) =>
    formatResourceBadgeValue(col, raw, locale.value, t);
  const formatMetaValue = (col: ExtendedColumnSpec, raw: unknown) =>
    formatResourceMetaValue(col, raw, locale.value);

  function rowDisplayName(row: Record<string, unknown>): string {
    const titleCol = structuredColumns.value.title[0] ?? manifest.value?.columns[0];
    if (titleCol) {
      const val = row[titleCol.key];
      if (val !== null && val !== undefined && String(val).trim()) return String(val);
    }
    return `#${rowKey(row)}`;
  }

  let loadSeq = 0;

  async function loadAll() {
    const seq = ++loadSeq;
    loading.value = true;
    try {
      const { resources } = await coreApi.getAdminResourcesManifest();
      if (seq !== loadSeq) return;
      const found =
        resources.find((r) => r.pluginId === pluginId.value && r.id === resourceId.value) ?? null;
      manifest.value = found;
      if (!found) {
        items.value = [];
        total.value = 0;
        return;
      }
      const listRes = await coreApi.listAdminResource(pluginId.value, resourceId.value, {
        page: page.value,
        pageSize,
        q: search.value || undefined,
        filters: filterValues.value,
      });
      if (seq !== loadSeq) return;
      items.value = listRes.items;
      total.value = listRes.total;
      selectedIds.value = [];
    } catch (err) {
      if (seq === loadSeq) toast.error(err instanceof Error ? err.message : t("common.error"));
    } finally {
      if (seq === loadSeq) loading.value = false;
    }
  }

  const resetPageAndLoad = () => {
    if (page.value !== 1) page.value = 1;
    else void loadAll();
  };

  watch(
    () => [pluginId.value, resourceId.value] as const,
    () => {
      search.value = "";
      filterValues.value = {};
      selectedIds.value = [];
      formOpen.value = false;
      editingRowId.value = null;
      resetPageAndLoad();
    },
    { immediate: true },
  );
  watch(page, () => void loadAll());

  const toggleSelection = (id: string, checked: boolean) => {
    selectedIds.value = checked
      ? [...new Set([...selectedIds.value, id])]
      : selectedIds.value.filter((x) => x !== id);
  };

  function openCreate() {
    editingRowId.value = null;
    const draft: Record<string, unknown> = {};
    for (const f of leafFields.value)
      draft[f.key] = f.defaultValue ?? (f.type === "boolean" ? false : "");
    formDraft.value = draft;
    formOpen.value = true;
  }

  function openEdit(row: Record<string, unknown>) {
    editingRowId.value = rowKey(row);
    const draft: Record<string, unknown> = {};
    for (const f of leafFields.value) {
      const raw = row[f.key];
      draft[f.key] =
        f.type === "boolean"
          ? raw === undefined
            ? Boolean(f.defaultValue)
            : Boolean(raw)
          : (raw ?? f.defaultValue ?? "");
    }
    formDraft.value = draft;
    formOpen.value = true;
  }

  async function saveForm() {
    if (!manifest.value) return;
    saving.value = true;
    try {
      const payload: Record<string, unknown> = {};
      for (const f of leafFields.value) {
        const val = formDraft.value[f.key];
        payload[f.key] =
          f.type === "number" ? Number(val) : f.type === "boolean" ? Boolean(val) : val;
      }
      if (editingRowId.value) {
        await coreApi.updateAdminResource(
          pluginId.value,
          resourceId.value,
          editingRowId.value,
          payload,
        );
      } else {
        await coreApi.createAdminResource(pluginId.value, resourceId.value, payload);
      }
      formOpen.value = false;
      await loadAll();
      toast.success(t("common.save"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.error"));
    } finally {
      saving.value = false;
    }
  }

  async function deleteRow(row: Record<string, unknown>) {
    const id = rowKey(row);
    const ok = await confirmDialog({
      title: t("adminResource.deleteButton"),
      description: t("adminResource.deleteConfirm", { name: rowDisplayName(row) }),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await coreApi.deleteAdminResource(pluginId.value, resourceId.value, id);
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.error"));
    }
  }

  async function runAction(act: ExtendedActionSpec, ids: string[]) {
    if (ids.length === 0) return;
    const actionLabel = resolveActionLabel(act);
    const confirmMsg = resolveActionConfirm(act);
    if (confirmMsg || act.tone === "danger") {
      const ok = await confirmDialog({
        title: actionLabel,
        description: confirmMsg || `${actionLabel} (${ids.length})`,
        confirmLabel: t("common.confirm"),
        cancelLabel: t("common.cancel"),
        tone: act.tone === "danger" ? "danger" : "default",
      });
      if (!ok) return;
    }
    try {
      const res = await coreApi.runAdminResourceAction(
        pluginId.value,
        resourceId.value,
        act.id,
        ids,
      );
      await loadAll();
      if (res?.message) toast.success(res.message);
      else if (typeof res?.updated === "number") toast.success(t("common.save"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.error"));
    }
  }

  return {
    t,
    manifest,
    items,
    total,
    page,
    search,
    filterValues,
    selectedIds,
    loading,
    formOpen,
    editingRowId,
    formDraft,
    saving,
    formFields,
    manifestLabel,
    extendedFilters,
    batchActions,
    rowActions,
    totalPages,
    structuredColumns,
    pickText,
    resolveActionLabel,
    rowKey,
    formatBadgeValue,
    formatMetaValue,
    resetPageAndLoad,
    toggleSelection,
    openCreate,
    openEdit,
    saveForm,
    deleteRow,
    runAction,
  };
}
