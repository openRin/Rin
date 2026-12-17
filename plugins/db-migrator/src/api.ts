import { apiRequest, mutateJson } from "@openrin/admin-sdk";
import type {
  DbMigrationJobDTO,
  DbMigratorStatusResponse,
  StartDbMigrationInput,
} from "./types.ts";

export const dbMigratorApi = {
  getStatus(): Promise<DbMigratorStatusResponse> {
    return apiRequest<DbMigratorStatusResponse>("/api/v1/admin/db-migrator/status", {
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
