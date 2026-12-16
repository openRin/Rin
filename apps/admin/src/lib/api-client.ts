import { authApi } from "./api/auth.ts";
import { contentApi } from "./api/content.ts";
import { settingsApi } from "./api/settings.ts";
import { systemApi } from "./api/system.ts";

export { ApiClientError, apiRequest } from "./api/http.ts";

export const apiClient = {
  ...authApi,
  ...settingsApi,
  ...contentApi,
  ...systemApi,
};
