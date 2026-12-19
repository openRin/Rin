<script setup lang="ts">
import { useTopbarPublicLink } from "@openrin/admin-runtime";
import { AdminListState } from "@openrin/admin-ui";
import { RinButton, RinColumn, RinRow } from "@openrin/ui";
import { Plus } from "lucide-vue-next";
import CategoryEditorDialog from "./CategoryEditorDialog.vue";
import CategoryTreeRow from "./CategoryTreeRow.vue";
import { useCategoriesPage } from "./use-categories-page.ts";

const {
  t,
  flattenedTree,
  parentOptions,
  loading,
  hasLoaded,
  saving,
  dialogOpen,
  editingId,
  form,
  openCreateDialog,
  openEditDialog,
  saveCategory,
  confirmDeleteCategory,
} = useCategoriesPage();

useTopbarPublicLink(() => ({
  href: "/categories",
  label: t("adminCategories.visitPage"),
  title: t("adminCategories.visitPage"),
  icon: "external-link",
}));
</script>

<template>
  <RinColumn :gap="5">
    <RinRow :gap="3" align="center" justify="end" wrap>
      <RinButton size="sm" @click="openCreateDialog(null)">
        <Plus :size="14" />
        <span>{{ t("adminCategories.addButton") }}</span>
      </RinButton>
    </RinRow>

    <CategoryEditorDialog
      v-model:open="dialogOpen"
      :editing-id="editingId"
      :saving="saving"
      :form="form"
      :parent-options="parentOptions"
      @submit="saveCategory"
    />

    <AdminListState
      layout="column"
      :loading="loading"
      :has-loaded="hasLoaded"
      :empty="flattenedTree.length === 0"
      :loading-text="t('common.loading')"
      :empty-title="t('adminCategories.empty')"
      :empty-description="t('adminCategories.emptyHint')"
    >
      <template #emptyAction>
        <RinButton size="sm" @click="openCreateDialog(null)">
          <Plus :size="14" />
          <span>{{ t("adminCategories.addButton") }}</span>
        </RinButton>
      </template>

      <RinColumn :gap="2">
        <CategoryTreeRow
          v-for="node in flattenedTree"
          :key="node.category.id"
          :category="node.category"
          :depth="node.depth"
          @edit="openEditDialog"
          @add-child="openCreateDialog"
          @delete="confirmDeleteCategory"
        />
      </RinColumn>
    </AdminListState>
  </RinColumn>
</template>
