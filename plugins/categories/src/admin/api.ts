import { cachedGet, mutateJson, peekCache } from "@openrin/admin-runtime";
import type {
  CategoryDTO,
  CreateCategoryInput,
  UpdateCategoryInput,
} from "@openrin/blog-core/contracts";

export interface CategoriesListResponse {
  items: CategoryDTO[];
  tree: CategoryDTO[];
}

const INVALIDATE_KEYS = ["/api/v1/admin/categories", "/api/v1/categories"];

export const categoriesApi = {
  peekAdminCategories(): CategoriesListResponse | undefined {
    return peekCache<CategoriesListResponse>("/api/v1/admin/categories");
  },

  listAdminCategories(force = false): Promise<CategoriesListResponse> {
    return cachedGet<CategoriesListResponse>("/api/v1/admin/categories", force);
  },

  createCategory(
    input: CreateCategoryInput,
  ): Promise<{ category: CategoryDTO; cacheEpoch: number }> {
    return mutateJson("POST", "/api/v1/admin/categories", input, INVALIDATE_KEYS);
  },

  updateCategory(
    id: number,
    input: UpdateCategoryInput,
  ): Promise<{ category: CategoryDTO; cacheEpoch: number }> {
    return mutateJson("PUT", `/api/v1/admin/categories/${id}`, input, INVALIDATE_KEYS);
  },

  deleteCategory(id: number): Promise<{ ok: boolean; cacheEpoch: number }> {
    return mutateJson("DELETE", `/api/v1/admin/categories/${id}`, undefined, [
      ...INVALIDATE_KEYS,
      "/api/v1/admin/entries",
    ]);
  },
};
