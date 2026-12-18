import { apiRequest, mutateJson } from "@openrin/admin-runtime";
import type {
  DbMigrationJobDTO,
  DbMigratorStatusResponse,
  StartDbMigrationInput,
} from "../server/types.ts";

export const dbMigratorApi = {
  getStatus(options?: { light?: boolean }): Promise<DbMigratorStatusResponse> {
    const query = options?.light ? "?light=1" : "";
    return apiRequest<DbMigratorStatusResponse>(`/api/v1/admin/db-migrator/status${query}`, {
      method: "GET",
    });
  },

  start(input: StartDbMigrationInput): Promise<{ ok: boolean; job: DbMigrationJobDTO }> {
    return mutateJson("POST", "/api/v1/admin/db-migrator/start", input);
  },

  cancel(): Promise<{ ok: boolean; job: DbMigrationJobDTO | null }> {
    return mutateJson("POST", "/api/v1/admin/db-migrator/cancel");
  },

  clearJob(): Promise<{ ok: boolean }> {
    return mutateJson("DELETE", "/api/v1/admin/db-migrator/job");
  },
};
