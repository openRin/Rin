import type { ResourceUiManifest } from "@openrin/edge-core/resources";
import { apiRequest, mutateJson } from "./http.ts";

export const adminResourceApi = {
  getAdminResourcesManifest(): Promise<{ resources: ResourceUiManifest[] }> {
    return apiRequest<{ resources: ResourceUiManifest[] }>("/api/v1/admin/resources/manifest");
  },

  listAdminResource(
    pluginId: string,
    resourceId: string,
    params: {
      page?: number;
      pageSize?: number;
      q?: string;
      sort?: string;
      dir?: "asc" | "desc";
      filters?: Record<string, string>;
    } = {},
  ): Promise<{ items: Record<string, unknown>[]; total: number; page: number; pageSize: number }> {
    const qs = new URLSearchParams();
    if (params.page) qs.set("page", String(params.page));
    if (params.pageSize) qs.set("pageSize", String(params.pageSize));
    if (params.q) qs.set("q", params.q);
    if (params.sort) qs.set("sort", params.sort);
    if (params.dir) qs.set("dir", params.dir);
    for (const [k, v] of Object.entries(params.filters ?? {})) {
      if (v !== "") qs.set(`filter[${k}]`, v);
    }
    const query = qs.toString();
    return apiRequest(
      `/api/v1/admin/resources/${encodeURIComponent(pluginId)}/${encodeURIComponent(resourceId)}${query ? `?${query}` : ""}`,
    );
  },

  createAdminResource(
    pluginId: string,
    resourceId: string,
    body: Record<string, unknown>,
  ): Promise<{ item: Record<string, unknown> }> {
    return mutateJson(
      "POST",
      `/api/v1/admin/resources/${encodeURIComponent(pluginId)}/${encodeURIComponent(resourceId)}`,
      body,
    );
  },

  updateAdminResource(
    pluginId: string,
    resourceId: string,
    rowId: string,
    body: Record<string, unknown>,
  ): Promise<{ item: Record<string, unknown> }> {
    return mutateJson(
      "PATCH",
      `/api/v1/admin/resources/${encodeURIComponent(pluginId)}/${encodeURIComponent(resourceId)}/${encodeURIComponent(rowId)}`,
      body,
    );
  },

  deleteAdminResource(
    pluginId: string,
    resourceId: string,
    rowId: string,
  ): Promise<{ ok: boolean }> {
    return mutateJson(
      "DELETE",
      `/api/v1/admin/resources/${encodeURIComponent(pluginId)}/${encodeURIComponent(resourceId)}/${encodeURIComponent(rowId)}`,
    );
  },

  runAdminResourceAction(
    pluginId: string,
    resourceId: string,
    actionId: string,
    ids: string[],
  ): Promise<{ ok: boolean; updated?: number; message?: string }> {
    return mutateJson(
      "POST",
      `/api/v1/admin/resources/${encodeURIComponent(pluginId)}/${encodeURIComponent(resourceId)}/actions/${encodeURIComponent(actionId)}`,
      { ids },
    );
  },
};
