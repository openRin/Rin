import { apiRequest, mutateJson } from "@openrin/admin-runtime";
import type {
  RestoreRevisionResponseDTO,
  RevisionDetailDTO,
  RevisionListItemDTO,
} from "../server/types.ts";

export const revisionsApi = {
  listRevisions(entryId: number, locale?: string): Promise<{ items: RevisionListItemDTO[] }> {
    const qs = locale ? `?locale=${encodeURIComponent(locale)}` : "";
    return apiRequest<{ items: RevisionListItemDTO[] }>(
      `/api/v1/admin/entries/${entryId}/revisions${qs}`,
    );
  },

  getRevision(entryId: number, revId: number): Promise<RevisionDetailDTO> {
    return apiRequest<RevisionDetailDTO>(`/api/v1/admin/entries/${entryId}/revisions/${revId}`);
  },

  restoreRevision(entryId: number, revId: number): Promise<RestoreRevisionResponseDTO> {
    return mutateJson<RestoreRevisionResponseDTO>(
      "POST",
      `/api/v1/admin/entries/${entryId}/revisions/${revId}/restore`,
      undefined,
      ["/api/v1/admin/entries"],
    );
  },

  deleteRevision(entryId: number, revId: number): Promise<{ ok: boolean; id: number }> {
    return mutateJson<{ ok: boolean; id: number }>(
      "DELETE",
      `/api/v1/admin/entries/${entryId}/revisions/${revId}`,
    );
  },
};
