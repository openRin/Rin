<script setup lang="ts">
import { AdminSkeleton, coreApi, SchemaFieldList, useAdminI18n } from "@openrin/admin-sdk";
import type {
  ResourceActionSpec,
  ResourceColumnSpec,
  ResourceFilterSpec,
  ResourceUiManifest,
} from "@openrin/edge-core/resources";
import type { PluginConfigField } from "@openrin/plugin-kernel/schema";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinDialog,
  RinInput,
  RinRow,
  RinSelect,
  toast,
} from "@openrin/ui";
import { Pencil, Plus, Trash2 } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { useRoute } from "vue-router";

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

type LocalizedStringMap = Readonly<Record<string, string>>;
type ExtendedColumnSpec = ResourceColumnSpec & {
  readonly i18n?: LocalizedStringMap;
  readonly role?: "title" | "subtitle" | "badge" | "meta";
  readonly suffix?: string;
  readonly badgeLabels?: Readonly<Record<string, string | LocalizedStringMap>>;
};
type ExtendedFilterSpec = Omit<ResourceFilterSpec, "options"> & {
  readonly i18n?: LocalizedStringMap;
  readonly options: ReadonlyArray<{
    readonly label: string;
    readonly value: string;
    readonly i18n?: LocalizedStringMap;
  }>;
};
type ExtendedActionSpec = Omit<ResourceActionSpec, "handler"> & {
  readonly i18n?: LocalizedStringMap;
  readonly confirmI18n?: LocalizedStringMap;
};
type ExtendedManifest = ResourceUiManifest & {
  readonly i18n?: LocalizedStringMap;
};

type LeafField = Exclude<PluginConfigField, { type: "group" }>;

function flattenLeafFields(
  fields: readonly PluginConfigField[],
  out: LeafField[] = [],
): LeafField[] {
  for (const f of fields) {
    if (f.type === "group") flattenLeafFields(f.fields, out);
    else out.push(f);
  }
  return out;
}

const formFields = computed<PluginConfigField[]>(
  () => (manifest.value?.form?.fields ?? []) as PluginConfigField[],
);
const leafFields = computed<LeafField[]>(() => flattenLeafFields(formFields.value));

function pickText(fallback: string, i18n?: LocalizedStringMap): string {
  return i18n?.[locale.value] ?? fallback;
}

function translateOrFallback(key: string, fallback: string): string {
  const res = t(key);
  return res !== key ? res : fallback;
}

const manifestLabel = computed(() => {
  if (!manifest.value) return "";
  const ext = manifest.value as ExtendedManifest;
  const fallback = pickText(ext.label, ext.i18n);
  return translateOrFallback(`adminResource.res_${ext.pluginId}_${ext.id}`, fallback);
});

const extendedFilters = computed(() => (manifest.value?.filters ?? []) as ExtendedFilterSpec[]);

function resolveActionLabel(act: ExtendedActionSpec): string {
  const fallback = pickText(act.label, act.i18n);
  return translateOrFallback(`adminResource.action_${pluginId.value}_${act.id}`, fallback);
}

function resolveActionConfirm(act: ExtendedActionSpec): string {
  const fallback = act.confirm ? pickText(act.confirm, act.confirmI18n) : "";
  return translateOrFallback(`adminResource.confirm_${pluginId.value}_${act.id}`, fallback);
}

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

function rowKey(row: Record<string, unknown>): string {
  const pk = manifest.value?.primaryKey ?? "id";
  return String(row[pk] ?? "");
}

function inferRole(col: ExtendedColumnSpec, idx: number): "title" | "subtitle" | "badge" | "meta" {
  if (col.role) return col.role;
  if (col.type === "badge" || col.type === "boolean") return "badge";
  if (col.type === "url") return "subtitle";
  if (idx === 0) return "title";
  return "meta";
}

const structuredColumns = computed(() => {
  const cols = (manifest.value?.columns ?? []) as ExtendedColumnSpec[];
  const title: ExtendedColumnSpec[] = [];
  const subtitle: ExtendedColumnSpec[] = [];
  const badge: ExtendedColumnSpec[] = [];
  const meta: ExtendedColumnSpec[] = [];
  cols.forEach((col, idx) => {
    const role = inferRole(col, idx);
    if (role === "title") title.push(col);
    else if (role === "subtitle") subtitle.push(col);
    else if (role === "badge") badge.push(col);
    else meta.push(col);
  });
  return { title, subtitle, badge, meta };
});

function formatBadgeValue(col: ExtendedColumnSpec, raw: unknown): string {
  if (col.type === "boolean") {
    return raw ? t("adminResource.yes") : t("adminResource.no");
  }
  const key = String(raw ?? "");
  const entry = col.badgeLabels?.[key];
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object") {
    return entry[locale.value] ?? key;
  }
  return key;
}

function formatMetaValue(col: ExtendedColumnSpec, raw: unknown): string {
  if (raw === null || raw === undefined || raw === "") return "—";
  if (col.type === "date") {
    const d = new Date(String(raw));
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleString(locale.value);
    }
  }
  const str = String(raw);
  return col.suffix ? `${str}${col.suffix}` : str;
}

function rowDisplayName(row: Record<string, unknown>): string {
  const titleCol = structuredColumns.value.title[0] ?? manifest.value?.columns[0];
  if (titleCol) {
    const val = row[titleCol.key];
    if (val !== null && val !== undefined && String(val).trim()) {
      return String(val);
    }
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
    if (seq === loadSeq) {
      toast.error(err instanceof Error ? err.message : t("common.error"));
    }
  } finally {
    if (seq === loadSeq) {
      loading.value = false;
    }
  }
}

function resetPageAndLoad() {
  if (page.value !== 1) {
    page.value = 1;
  } else {
    void loadAll();
  }
}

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

watch(page, () => {
  void loadAll();
});

function toggleSelection(id: string, checked: boolean) {
  selectedIds.value = checked
    ? [...new Set([...selectedIds.value, id])]
    : selectedIds.value.filter((x) => x !== id);
}

function openCreate() {
  editingRowId.value = null;
  const draft: Record<string, unknown> = {};
  for (const f of leafFields.value) {
    draft[f.key] = f.defaultValue ?? (f.type === "boolean" ? false : "");
  }
  formDraft.value = draft;
  formOpen.value = true;
}

function openEdit(row: Record<string, unknown>) {
  editingRowId.value = rowKey(row);
  const draft: Record<string, unknown> = {};
  for (const f of leafFields.value) {
    const raw = row[f.key];
    if (f.type === "boolean") {
      draft[f.key] = raw === undefined ? Boolean(f.defaultValue) : Boolean(raw);
    } else {
      draft[f.key] = raw ?? f.defaultValue ?? "";
    }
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
      if (f.type === "number") payload[f.key] = Number(val);
      else if (f.type === "boolean") payload[f.key] = Boolean(val);
      else payload[f.key] = val;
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
  const name = rowDisplayName(row);
  const ok = await confirmDialog({
    title: t("adminResource.deleteButton"),
    description: t("adminResource.deleteConfirm", { name }),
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
    const res = await coreApi.runAdminResourceAction(pluginId.value, resourceId.value, act.id, ids);
    await loadAll();
    if (res?.message) {
      toast.success(res.message);
    } else if (typeof res?.updated === "number") {
      toast.success(t("common.save"));
    }
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t("common.error"));
  }
}
</script>

<template>
  <RinColumn :gap="4">
    <AdminSkeleton v-if="loading" variant="list" />

    <template v-else-if="manifest">
      <RinCard variant="elevated" padding="md">
        <RinRow :gap="3" align="center" justify="between" wrap>
          <RinRow :gap="2" align="center" wrap>
            <h2 class="rin-text" data-size="md" data-weight="semibold">{{ manifestLabel }}</h2>
            <RinBadge tone="muted">{{ total }}</RinBadge>
          </RinRow>
          <RinRow :gap="2" align="center" wrap>
            <RinInput
              v-model="search"
              type="search"
              :placeholder="t('nav.search')"
              @keyup.enter="resetPageAndLoad()"
            />
            <RinSelect
              v-for="f in extendedFilters"
              :key="f.key"
              :model-value="filterValues[f.key] ?? ''"
              :options="[
                { label: t('adminResource.allFilter', { label: pickText(f.label, f.i18n) }), value: '' },
                ...f.options.map((o) => ({ label: pickText(o.label, o.i18n), value: o.value })),
              ]"
              @update:model-value="filterValues[f.key] = $event; resetPageAndLoad()"
            />
            <RinButton
              v-for="act in batchActions"
              v-show="selectedIds.length > 0"
              :key="act.id"
              :variant="act.tone === 'danger' ? 'danger' : 'secondary'"
              size="sm"
              @click="runAction(act, selectedIds)"
            >
              {{ resolveActionLabel(act) }} ({{ selectedIds.length }})
            </RinButton>
            <RinButton
              v-if="manifest.form?.create"
              variant="primary"
              size="sm"
              @click="openCreate"
            >
              <Plus :size="14" />
              <span>{{ t("common.create") }}</span>
            </RinButton>
          </RinRow>
        </RinRow>
      </RinCard>

      <RinColumn v-if="items.length > 0" :gap="2">
        <RinCard v-for="row in items" :key="rowKey(row)" variant="elevated" padding="md">
          <RinRow :gap="3" align="start" justify="between" wrap>
            <RinRow :gap="3" align="start" style="min-width: 0; flex: 1;">
              <RinCheckbox
                style="margin-top: 0.125rem;"
                :model-value="selectedIds.includes(rowKey(row))"
                @update:model-value="toggleSelection(rowKey(row), $event)"
              />
              <RinColumn :gap="1" style="min-width: 0; flex: 1;">
                <RinRow :gap="2" align="center" wrap>
                  <span
                    v-for="col in structuredColumns.title"
                    :key="col.key"
                    class="rin-text"
                    data-size="sm"
                    data-weight="semibold"
                  >
                    {{ String(row[col.key] ?? "") }}
                  </span>
                  <template v-for="col in structuredColumns.badge" :key="col.key">
                    <RinBadge
                      v-if="col.type === 'boolean'"
                      :tone="row[col.key] ? 'success' : 'muted'"
                    >
                      {{ pickText(col.label, col.i18n) }}: {{ formatBadgeValue(col, row[col.key]) }}
                    </RinBadge>
                    <RinBadge
                      v-else-if="row[col.key] !== null && row[col.key] !== undefined && row[col.key] !== ''"
                      :tone="col.badgeTones?.[String(row[col.key] ?? '')] ?? 'muted'"
                    >
                      {{ formatBadgeValue(col, row[col.key]) }}
                    </RinBadge>
                  </template>
                </RinRow>

                <RinRow
                  v-if="structuredColumns.subtitle.length > 0 || structuredColumns.meta.length > 0"
                  :gap="3"
                  align="center"
                  wrap
                >
                  <span
                    v-for="col in structuredColumns.subtitle"
                    :key="col.key"
                    class="rin-text res-subtitle"
                    data-size="xs"
                    data-tone="muted"
                  >
                    {{ formatMetaValue(col, row[col.key]) }}
                  </span>
                  <span
                    v-for="col in structuredColumns.meta"
                    :key="col.key"
                    class="rin-text"
                    data-size="xs"
                    data-tone="muted"
                  >
                    {{ pickText(col.label, col.i18n) }}: {{ formatMetaValue(col, row[col.key]) }}
                  </span>
                </RinRow>
              </RinColumn>
            </RinRow>

            <RinRow :gap="1" align="center" style="flex-shrink: 0;">
              <RinButton
                v-for="act in rowActions"
                :key="act.id"
                :variant="act.tone === 'danger' ? 'danger' : 'secondary'"
                size="sm"
                @click="runAction(act, [rowKey(row)])"
              >
                {{ resolveActionLabel(act) }}
              </RinButton>
              <RinButton
                v-if="manifest.form?.edit"
                variant="ghost"
                size="sm"
                :title="t('common.edit')"
                :aria-label="t('common.edit')"
                @click="openEdit(row)"
              >
                <Pencil :size="14" />
              </RinButton>
              <RinButton
                v-if="manifest.form?.delete"
                variant="ghost"
                size="sm"
                :title="t('adminResource.deleteButton')"
                :aria-label="t('adminResource.deleteButton')"
                @click="deleteRow(row)"
              >
                <Trash2 :size="14" />
              </RinButton>
            </RinRow>
          </RinRow>
        </RinCard>

        <RinRow v-if="totalPages > 1" justify="between" align="center" :gap="2">
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ t("adminResource.pageInfo", { page, total: totalPages }) }}
          </span>
          <RinRow :gap="2">
            <RinButton
              variant="secondary"
              size="sm"
              :disabled="page <= 1"
              @click="page = Math.max(1, page - 1)"
            >
              {{ t("adminResource.prevPage") }}
            </RinButton>
            <RinButton
              variant="secondary"
              size="sm"
              :disabled="page >= totalPages"
              @click="page = Math.min(totalPages, page + 1)"
            >
              {{ t("adminResource.nextPage") }}
            </RinButton>
          </RinRow>
        </RinRow>
      </RinColumn>

      <RinCard v-else variant="elevated" padding="lg">
        <span class="rin-text" data-size="sm" data-tone="muted">
          {{ t("adminResource.emptyState") }}
        </span>
      </RinCard>
    </template>

    <RinDialog
      v-model:open="formOpen"
      :title="
        editingRowId
          ? t('adminResource.editTitle', { label: manifestLabel })
          : t('adminResource.createTitle', { label: manifestLabel })
      "
      size="md"
    >
      <RinColumn :gap="3">
        <SchemaFieldList :fields="formFields" :draft="formDraft" id-prefix="res" />
        <RinRow justify="end" :gap="2">
          <RinButton variant="secondary" @click="formOpen = false">{{ t("common.cancel") }}</RinButton>
          <RinButton variant="primary" :loading="saving" @click="saveForm">{{ t("common.save") }}</RinButton>
        </RinRow>
      </RinColumn>
    </RinDialog>
  </RinColumn>
</template>

<style scoped lang="less">
.res-subtitle {
  word-break: break-all;
}
</style>
