<script setup lang="ts">
import { useTopbarPublicLink } from "@openrin/admin-runtime";
import { AdminListState, AdminPagination } from "@openrin/admin-ui";
import { RinButton, RinColumn, RinRow } from "@openrin/ui";
import { Plus } from "lucide-vue-next";
import { computed, defineAsyncComponent, ref, watch } from "vue";
import CategoryTreeRow from "./CategoryTreeRow.vue";
import { useCategoriesPage } from "./use-categories-page.ts";

const CategoryEditorDialog = defineAsyncComponent(() => import("./CategoryEditorDialog.vue"));

const CATEGORIES_PAGE_SIZE = 20;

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

const page = ref(1);
const totalPages = computed(() =>
  Math.max(1, Math.ceil(flattenedTree.value.length / CATEGORIES_PAGE_SIZE)),
);
const pagedTree = computed(() => {
  const start = (page.value - 1) * CATEGORIES_PAGE_SIZE;
  return flattenedTree.value.slice(start, start + CATEGORIES_PAGE_SIZE);
});

watch(
  () => flattenedTree.value.length,
  () => {
    if (page.value > totalPages.value) page.value = totalPages.value;
  },
);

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
      v-if="dialogOpen"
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
          v-for="node in pagedTree"
          :key="node.category.id"
          :category="node.category"
          :depth="node.depth"
          @edit="openEditDialog"
          @add-child="openCreateDialog"
          @delete="confirmDeleteCategory"
        />
      </RinColumn>
    </AdminListState>

    <AdminPagination
      :page="page"
      :page-size="CATEGORIES_PAGE_SIZE"
      :total="flattenedTree.length"
      :loading="loading"
      @change="page = $event"
    />
  </RinColumn>
</template>
