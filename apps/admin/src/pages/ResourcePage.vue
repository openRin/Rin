<script setup lang="ts">
import { AdminSkeleton } from "@openrin/admin-sdk";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinInput,
  RinRow,
  RinSelect,
} from "@openrin/ui";
import { Pencil, Plus, Trash2 } from "lucide-vue-next";
import ResourceFormDialog from "./ResourceFormDialog.vue";
import { useResourcePage } from "./use-resource-page.ts";

const {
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
} = useResourcePage();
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
            <RinInput v-model="search" type="search" :placeholder="t('nav.search')" @keyup.enter="resetPageAndLoad()" />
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
            <RinButton v-if="manifest.form?.create" variant="primary" size="sm" @click="openCreate">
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
                    <RinBadge v-if="col.type === 'boolean'" :tone="row[col.key] ? 'success' : 'muted'">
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
            <RinButton variant="secondary" size="sm" :disabled="page <= 1" @click="page = Math.max(1, page - 1)">
              {{ t("adminResource.prevPage") }}
            </RinButton>
            <RinButton variant="secondary" size="sm" :disabled="page >= totalPages" @click="page = Math.min(totalPages, page + 1)">
              {{ t("adminResource.nextPage") }}
            </RinButton>
          </RinRow>
        </RinRow>
      </RinColumn>

      <RinCard v-else variant="elevated" padding="lg">
        <span class="rin-text" data-size="sm" data-tone="muted">{{ t("adminResource.emptyState") }}</span>
      </RinCard>
    </template>

    <ResourceFormDialog
      v-model:open="formOpen"
      :editing-row-id="editingRowId"
      :manifest-label="manifestLabel"
      :form-fields="formFields"
      :form-draft="formDraft"
      :saving="saving"
      @save="saveForm"
    />
  </RinColumn>
</template>

<style scoped lang="less">
.res-subtitle {
  word-break: break-all;
}
</style>
