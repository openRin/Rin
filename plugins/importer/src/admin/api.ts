import { apiRequest, invalidateCache, mutateJson } from "@openrin/admin-runtime";
import type {
  ImportMarkdownInput,
  ImportResultDTO,
  ImportWordPressInput,
} from "@openrin/blog-core/contracts";
import type { SupportedLocale } from "@openrin/contracts";

export const importerApi = {
  importMarkdown(input: ImportMarkdownInput): Promise<ImportResultDTO> {
    return mutateJson("POST", "/api/v1/admin/import/markdown", input, [
      "/api/v1/admin/entries",
      "/api/v1/admin/analytics/overview",
    ]);
  },

  importWordPress(input: ImportWordPressInput): Promise<ImportResultDTO> {
    return mutateJson("POST", "/api/v1/admin/import/wordpress", input, [
      "/api/v1/admin/entries",
      "/api/v1/admin/analytics/overview",
    ]);
  },

  exportBackupUrl: "/api/v1/admin/import/export",

  async importRinArchive(
    file: File,
    locale?: SupportedLocale,
    options?: {
      includeEntries?: boolean;
      includeMoments?: boolean;
      includeFriends?: boolean;
      includeComments?: boolean;
    },
  ): Promise<ImportResultDTO> {
    const form = new FormData();
    form.append("file", file);
    if (locale) {
      form.append("locale", locale);
    }
    if (options) {
      if (options.includeEntries !== undefined) {
        form.append("includeEntries", String(options.includeEntries));
      }
      if (options.includeMoments !== undefined) {
        form.append("includeMoments", String(options.includeMoments));
      }
      if (options.includeFriends !== undefined) {
        form.append("includeFriends", String(options.includeFriends));
      }
      if (options.includeComments !== undefined) {
        form.append("includeComments", String(options.includeComments));
      }
    }
    const res = await apiRequest<ImportResultDTO>("/api/v1/admin/import/rin-archive", {
      method: "POST",
      body: form,
    });
    invalidateCache("/api/v1/admin/entries");
    invalidateCache("/api/v1/moments");
    invalidateCache("/api/v1/admin/friends");
    invalidateCache("/api/v1/admin/comments");
    invalidateCache("/api/v1/admin/media");
    invalidateCache("/api/v1/admin/analytics/overview");
    return res;
  },
};
