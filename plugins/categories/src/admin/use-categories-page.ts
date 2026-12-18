import { toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import type { CategoryDTO } from "@openrin/blog-core/contracts";
import { confirmDialog, type RinSelectOption, toast } from "@openrin/ui";
import { computed, onMounted, reactive, ref } from "vue";
import {
  flattenCategoryTreeWithDepth,
  formatCategoryIndentLabel,
  getCategoryDescendantIds,
} from "../lib/tree.ts";
import { categoriesApi } from "./api.ts";

export interface CategoryFormState {
  name: string;
  slug: string;
  parentId: string;
  description: string;
  sortOrder: string;
}

export function useCategoriesPage() {
  const { t } = useAdminI18n();
  const cached = categoriesApi.peekAdminCategories();
  const flatItems = ref<CategoryDTO[]>(cached?.items ?? []);
  const treeItems = ref<CategoryDTO[]>(cached?.tree ?? []);
  const loading = ref(!cached);
  const hasLoaded = ref(Boolean(cached));
  const saving = ref(false);
  const dialogOpen = ref(false);
  const editingId = ref<number | null>(null);

  const form = reactive<CategoryFormState>({
    name: "",
    slug: "",
    parentId: "",
    description: "",
    sortOrder: "0",
  });

  const flattenedTree = computed(() => flattenCategoryTreeWithDepth(treeItems.value));

  const parentOptions = computed<RinSelectOption[]>(() => {
    const excludeIds =
      editingId.value !== null
        ? new Set(getCategoryDescendantIds(flatItems.value, editingId.value))
        : undefined;
    const nodes = flattenCategoryTreeWithDepth(treeItems.value, excludeIds);
    return [
      { value: "", label: t("adminCategories.parentNone") },
      ...nodes.map(({ category, depth }) => ({
        value: String(category.id),
        label: formatCategoryIndentLabel(category.name, depth),
      })),
    ];
  });

  async function loadCategories(force = false) {
    if (!hasLoaded.value) loading.value = true;
    try {
      const res = await categoriesApi.listAdminCategories(force);
      flatItems.value = res.items ?? [];
      treeItems.value = res.tree ?? [];
      hasLoaded.value = true;
    } catch (err) {
      toastApiError(err, t("adminCategories.loadFailed"));
    } finally {
      loading.value = false;
    }
  }

  onMounted(() => {
    void loadCategories();
  });

  function openCreateDialog(parentId: number | null = null) {
    editingId.value = null;
    form.name = "";
    form.slug = "";
    form.parentId = parentId !== null ? String(parentId) : "";
    form.description = "";
    form.sortOrder = "0";
    dialogOpen.value = true;
  }

  function openEditDialog(cat: CategoryDTO) {
    editingId.value = cat.id;
    form.name = cat.name;
    form.slug = cat.slug;
    form.parentId = cat.parentId !== null ? String(cat.parentId) : "";
    form.description = cat.description ?? "";
    form.sortOrder = String(cat.sortOrder ?? 0);
    dialogOpen.value = true;
  }

  async function saveCategory() {
    if (saving.value) return;
    const trimmedName = form.name.trim();
    if (!trimmedName) return;
    saving.value = true;
    const parsedParentId = form.parentId ? Number.parseInt(form.parentId, 10) : null;
    const parsedSortOrder = Number.parseInt(form.sortOrder, 10);
    const sortOrder = Number.isFinite(parsedSortOrder) ? parsedSortOrder : 0;

    try {
      if (editingId.value !== null) {
        await categoriesApi.updateCategory(editingId.value, {
          name: trimmedName,
          ...(form.slug.trim() ? { slug: form.slug.trim() } : {}),
          parentId: Number.isFinite(parsedParentId) ? parsedParentId : null,
          description: form.description.trim(),
          sortOrder,
        });
        toast.success(t("adminCategories.updatedNotice"));
      } else {
        await categoriesApi.createCategory({
          name: trimmedName,
          slug: form.slug.trim(),
          parentId: Number.isFinite(parsedParentId) ? parsedParentId : null,
          description: form.description.trim(),
          sortOrder,
        });
        toast.success(t("adminCategories.createdNotice"));
      }
      dialogOpen.value = false;
      await loadCategories(true);
    } catch (err) {
      toastApiError(err, t("adminCategories.saveFailed"));
    } finally {
      saving.value = false;
    }
  }

  async function confirmDeleteCategory(cat: CategoryDTO) {
    const ok = await confirmDialog({
      title: t("adminCategories.deleteTitle"),
      description: t("adminCategories.deleteDesc", { name: cat.name }),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await categoriesApi.deleteCategory(cat.id);
      toast.success(t("adminCategories.deletedNotice"));
      await loadCategories(true);
    } catch (err) {
      toastApiError(err, t("adminCategories.deleteFailed"));
    }
  }

  return {
    t,
    flatItems,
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
  };
}
