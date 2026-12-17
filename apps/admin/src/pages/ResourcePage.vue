<script setup lang="ts">
import { AdminSkeleton, coreApi, SchemaFieldList, useAdminI18n } from "@openrin/admin-sdk";
import type { ResourceUiManifest } from "@openrin/edge-core/resources";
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
const { t } = useAdminI18n();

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

type LeafField = Exclude<PluginConfigField, { type: "group" }>;
const formFields = computed<LeafField[]>(() => {
  const raw = (manifest.value?.form?.fields ?? []) as PluginConfigField[];
  return raw.filter((f): f is LeafField => f.type !== "group");
});

const batchActions = computed(() =>
  (manifest.value?.actions ?? []).filter((a) => a.scope === "batch" || a.scope === "both"),
);
const rowActions = computed(() =>
  (manifest.value?.actions ?? []).filter((a) => a.scope === "row" || a.scope === "both"),
);

function rowKey(row: Record<string, unknown>): string {
  const pk = manifest.value?.primaryKey ?? "id";
  return String(row[pk] ?? "");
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
  for (const f of formFields.value) {
    draft[f.key] = f.defaultValue ?? (f.type === "boolean" ? false : "");
  }
  formDraft.value = draft;
  formOpen.value = true;
}

function openEdit(row: Record<string, unknown>) {
  editingRowId.value = rowKey(row);
  const draft: Record<string, unknown> = {};
  for (const f of formFields.value) {
    draft[f.key] = row[f.key] ?? f.defaultValue ?? "";
  }
  formDraft.value = draft;
  formOpen.value = true;
}

async function saveForm() {
  if (!manifest.value) return;
  saving.value = true;
  try {
    const payload: Record<string, unknown> = {};
    for (const f of formFields.value) {
      const val = formDraft.value[f.key];
      payload[f.key] = f.type === "number" ? Number(val) : val;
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
    title: t("common.delete"),
    description: `#${id}`,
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

async function runAction(actionId: string, ids: string[], confirmMsg?: string) {
  if (ids.length === 0) return;
  if (confirmMsg) {
    const ok = await confirmDialog({
      title: confirmMsg,
      description: `${ids.length}`,
      confirmLabel: t("common.confirm"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;
  }
  try {
    const res = await coreApi.runAdminResourceAction(
      pluginId.value,
      resourceId.value,
      actionId,
      ids,
    );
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
            <h2 class="rin-text" data-size="md" data-weight="semibold">{{ manifest.label }}</h2>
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
              v-for="f in manifest.filters"
              :key="f.key"
              :model-value="filterValues[f.key] ?? ''"
              :options="[{ label: f.label, value: '' }, ...f.options]"
              @update:model-value="filterValues[f.key] = $event; resetPageAndLoad()"
            />
            <RinButton
              v-for="act in batchActions"
              v-show="selectedIds.length > 0"
              :key="act.id"
              :variant="act.tone === 'danger' ? 'danger' : 'secondary'"
              size="sm"
              @click="runAction(act.id, selectedIds, act.confirm)"
            >
              {{ act.label }} ({{ selectedIds.length }})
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
        <RinCard v-for="row in items" :key="rowKey(row)" variant="elevated" padding="sm">
          <RinRow :gap="3" align="center" justify="between" wrap>
            <RinRow :gap="3" align="center" style="min-width: 0; flex: 1;">
              <RinCheckbox
                :model-value="selectedIds.includes(rowKey(row))"
                @update:model-value="toggleSelection(rowKey(row), $event)"
              />
              <RinRow :gap="3" align="center" wrap>
                <template v-for="col in manifest.columns" :key="col.key">
                  <RinBadge
                    v-if="col.type === 'badge'"
                    :tone="col.badgeTones?.[String(row[col.key] ?? '')] ?? 'muted'"
                  >
                    {{ String(row[col.key] ?? "") }}
                  </RinBadge>
                  <RinBadge
                    v-else-if="col.type === 'boolean'"
                    :tone="row[col.key] ? 'success' : 'muted'"
                  >
                    {{ row[col.key] ? "Yes" : "No" }}
                  </RinBadge>
                  <span v-else class="rin-text" data-size="sm">
                    {{ String(row[col.key] ?? "") }}
                  </span>
                </template>
              </RinRow>
            </RinRow>
            <RinRow :gap="1" align="center">
              <RinButton
                v-for="act in rowActions"
                :key="act.id"
                :variant="act.tone === 'danger' ? 'danger' : 'secondary'"
                size="sm"
                @click="runAction(act.id, [rowKey(row)], act.confirm)"
              >
                {{ act.label }}
              </RinButton>
              <RinButton v-if="manifest.form?.edit" variant="ghost" size="sm" @click="openEdit(row)">
                <Pencil :size="14" />
              </RinButton>
              <RinButton
                v-if="manifest.form?.delete"
                variant="ghost"
                size="sm"
                @click="deleteRow(row)"
              >
                <Trash2 :size="14" />
              </RinButton>
            </RinRow>
          </RinRow>
        </RinCard>
      </RinColumn>
      <RinCard v-else variant="elevated" padding="lg">
        <span class="rin-text" data-size="sm" data-tone="muted">No items yet.</span>
      </RinCard>
    </template>

    <RinDialog v-model:open="formOpen" :title="manifest?.label ?? ''" size="md">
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
