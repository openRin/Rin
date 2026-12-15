import type {
  AdminCommentDTO,
  AdminEntryDetailDTO,
  AdminEntryListItemDTO,
  AdminFriendInput,
  AdminSettingsResponse,
  AiTranslateInput,
  AiTranslateResponse,
  AnalyticsOverviewDTO,
  ApiErrorResponse,
  AuthMeResponse,
  AuthTokenResponse,
  CleanupUnusedMediaResponse,
  CommentStatus,
  CreatePatInput,
  CreatePatResponse,
  CreateUserInput,
  EntryType,
  FriendDTO,
  HealthResponse,
  ImportMarkdownInput,
  ImportResultDTO,
  ImportWordPressInput,
  LoginInput,
  MediaAssetDTO,
  MomentDTO,
  PatchTranslationRenderInput,
  PatDTO,
  SetupInitialAdminInput,
  SetupStatusResponse,
  SiteBootstrapResponse,
  StaleRenderItemDTO,
  SupportedLocale,
  UpdateFriendInput,
  UpdateModulesInput,
  UpdateProfileInput,
  UpdateSiteSettingsInput,
  UpdateThemeInput,
  UpdateUserInput,
  UpsertEntryInput,
  UpsertMomentInput,
  UserDTO,
  UsersListResponse,
} from "@rin/contracts";

import { translateServerError } from "@rin/i18n/errors";
import {
  type CacheFetchResult,
  cachedFetch,
  clearCache,
  invalidateCache,
  patchCache,
  patchCacheByPrefix,
  peekCache,
} from "./cache.ts";
import { getAdminLocale } from "./i18n.ts";
import { hasLoadedModuleStates, moduleStates, setModuleStates } from "./modules.ts";

const CONFIG_TTL_MS = 5 * 60_000;
const LIST_TTL_MS = 60_000;

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly messageKey?: string;

  constructor(status: number, code: string, message: string, messageKey?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.messageKey = messageKey;
  }
}

export function clearTokens() {
  // Cookie-only unified deployment; kept as no-op for session cleanup callers.
}

async function apiRequestWithMeta<T>(
  path: string,
  init: RequestInit = {},
  etag?: string | null,
): Promise<CacheFetchResult<T>> {
  const locale = getAdminLocale();
  const headers = new Headers(init.headers);
  if (!headers.has("Accept-Language")) {
    headers.set("Accept-Language", locale);
  }
  if (!headers.has("X-Rin-Locale")) {
    headers.set("X-Rin-Locale", locale);
  }
  const isFormData = typeof FormData !== "undefined" && init.body instanceof FormData;
  if (init.body && !isFormData && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (etag) {
    headers.set("If-None-Match", etag);
  }

  const response = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
  });

  if (response.status === 304) {
    return {
      notModified: true,
      etag: response.headers.get("ETag") ?? etag ?? null,
    };
  }

  if (!response.ok) {
    let payload: ApiErrorResponse | null = null;
    try {
      payload = (await response.json()) as ApiErrorResponse;
    } catch {
      payload = null;
    }
    throw new ApiClientError(
      response.status,
      payload?.error?.code ?? "INTERNAL_ERROR",
      payload?.error?.message ??
        translateServerError(locale, "common.requestFailed", { status: response.status }),
      payload?.error?.messageKey,
    );
  }

  return {
    data: (await response.json()) as T,
    etag: response.headers.get("ETag"),
  };
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await apiRequestWithMeta<T>(path, init);
  return res.data as T;
}

function patchSettingsAndSiteAfterUpdate(input: UpdateSiteSettingsInput): void {
  patchCache<AdminSettingsResponse>("/api/v1/admin/settings", (prev) => ({
    ...prev,
    ...(input.siteName !== undefined ? { siteName: input.siteName } : {}),
    ...(input.siteDescription !== undefined ? { siteDescription: input.siteDescription } : {}),
    ...(input.siteAvatar !== undefined ? { siteAvatar: input.siteAvatar } : {}),
    ...(input.siteFavicon !== undefined ? { siteFavicon: input.siteFavicon } : {}),
    ...(input.siteFooter !== undefined ? { siteFooter: input.siteFooter } : {}),
    ...(input.pageSize !== undefined ? { pageSize: input.pageSize } : {}),
    ...(input.i18n !== undefined ? { i18n: input.i18n } : {}),
    ...(input.corsOrigins !== undefined ? { corsOrigins: input.corsOrigins } : {}),
    ...(input.oauth?.github
      ? {
          oauth: {
            github: {
              enabled: input.oauth.github.enabled,
              clientId: input.oauth.github.clientId,
              hasClientSecret:
                Boolean(input.oauth.github.clientSecret) || prev.oauth.github.hasClientSecret,
            },
          },
        }
      : {}),
    ...(input.storage
      ? {
          storage: {
            ...prev.storage,
            s3Endpoint: input.storage.s3Endpoint,
            s3Bucket: input.storage.s3Bucket,
            s3Region: input.storage.s3Region,
            s3AccessHost: input.storage.s3AccessHost,
            s3AccessKeyId: input.storage.s3AccessKeyId,
            s3ForcePathStyle: input.storage.s3ForcePathStyle ?? prev.storage.s3ForcePathStyle,
            s3Folder: input.storage.s3Folder ?? prev.storage.s3Folder,
            hasSecretKey: Boolean(input.storage.s3SecretAccessKey) || prev.storage.hasSecretKey,
          },
        }
      : {}),
    ...(input.ai
      ? {
          ai: {
            apiUrl: input.ai.apiUrl,
            model: input.ai.model,
            prompt: input.ai.prompt,
            hasApiKey: Boolean(input.ai.apiKey) || prev.ai.hasApiKey,
          },
        }
      : {}),
    ...(input.webhook
      ? {
          webhook: {
            url: input.webhook.url,
            hasSecret: Boolean(input.webhook.secret) || prev.webhook.hasSecret,
          },
        }
      : {}),
    ...(input.comments ? { comments: { ...prev.comments, ...input.comments } } : {}),
    ...(input.friends ? { friends: { ...prev.friends, ...input.friends } } : {}),
    ...(input.turnstile
      ? {
          turnstile: {
            enabled: input.turnstile.enabled,
            siteKey: input.turnstile.siteKey,
            hasSecretKey: Boolean(input.turnstile.secretKey) || prev.turnstile.hasSecretKey,
          },
        }
      : {}),
  }));

  patchCache<SiteBootstrapResponse>("/api/v1/site", (prev) => ({
    ...prev,
    site: {
      ...prev.site,
      ...(input.siteName !== undefined ? { siteName: input.siteName } : {}),
      ...(input.siteDescription !== undefined ? { siteDescription: input.siteDescription } : {}),
      ...(input.siteAvatar !== undefined ? { siteAvatar: input.siteAvatar } : {}),
      ...(input.siteFavicon !== undefined ? { siteFavicon: input.siteFavicon } : {}),
      ...(input.pageSize !== undefined ? { pageSize: input.pageSize } : {}),
      ...(input.i18n !== undefined ? { i18n: input.i18n } : {}),
      ...(input.turnstile
        ? { turnstileSiteKey: input.turnstile.enabled ? input.turnstile.siteKey : "" }
        : {}),
    },
  }));
}

export const apiClient = {
  clearCache,

  getSetupStatus(): Promise<SetupStatusResponse> {
    return apiRequest<SetupStatusResponse>("/api/v1/setup/status");
  },

  async setupSite(input: Omit<SetupInitialAdminInput, "mode">): Promise<AuthTokenResponse> {
    clearCache();
    return apiRequest<AuthTokenResponse>("/api/v1/setup", {
      method: "POST",
      body: JSON.stringify({ ...input, mode: "cookie" }),
    });
  },

  async login(input: Omit<LoginInput, "mode">): Promise<AuthTokenResponse> {
    clearCache();
    return apiRequest<AuthTokenResponse>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ ...input, mode: "cookie" }),
    });
  },

  async logout(): Promise<void> {
    clearCache();
    try {
      await apiRequest<{ ok: boolean }>("/api/v1/auth/logout", { method: "POST" });
    } finally {
      clearTokens();
    }
  },

  getMe(): Promise<AuthMeResponse> {
    return apiRequest<AuthMeResponse>("/api/v1/auth/me");
  },

  async updateProfile(input: UpdateProfileInput): Promise<{ user: UserDTO }> {
    const res = await apiRequest<{ user: UserDTO }>("/api/v1/auth/profile", {
      method: "PATCH",
      body: JSON.stringify(input),
    });
    invalidateCache("/api/v1/admin/media");
    return res;
  },

  peekHealth(): HealthResponse | undefined {
    return peekCache<HealthResponse>("/api/v1/health");
  },

  getHealth(force = false): Promise<HealthResponse> {
    return cachedFetch(
      "/api/v1/health",
      () => apiRequestWithMeta<HealthResponse>("/api/v1/health"),
      { ttlMs: CONFIG_TTL_MS, force },
    );
  },

  peekSiteBootstrap(): SiteBootstrapResponse | undefined {
    return peekCache<SiteBootstrapResponse>("/api/v1/site");
  },

  async getSiteBootstrap(force = false): Promise<SiteBootstrapResponse> {
    const res = await cachedFetch(
      "/api/v1/site",
      (etag) => apiRequestWithMeta<SiteBootstrapResponse>("/api/v1/site", {}, etag),
      { ttlMs: CONFIG_TTL_MS, force },
    );
    setModuleStates(res.site.modules);
    return res;
  },

  async ensureModuleStates(force = false) {
    const cachedSettings = this.peekAdminSettings();
    if (!force && cachedSettings && !hasLoadedModuleStates.value) {
      setModuleStates(cachedSettings.modules);
    }
    if (!force && hasLoadedModuleStates.value) {
      return moduleStates.value;
    }
    await this.getSiteBootstrap(force);
    return moduleStates.value;
  },

  // Users & PATs
  peekUsers(): UsersListResponse | undefined {
    return peekCache<UsersListResponse>("/api/v1/users");
  },

  listUsers(force = false): Promise<UsersListResponse> {
    return cachedFetch(
      "/api/v1/users",
      () => apiRequestWithMeta<UsersListResponse>("/api/v1/users"),
      { ttlMs: LIST_TTL_MS, force },
    );
  },

  async createUser(input: CreateUserInput): Promise<{ user: UserDTO }> {
    const res = await apiRequest<{ user: UserDTO }>("/api/v1/users", {
      method: "POST",
      body: JSON.stringify(input),
    });
    patchCache<UsersListResponse>("/api/v1/users", (prev) => ({
      ...prev,
      items: [res.user, ...prev.items],
    }));
    return res;
  },

  async updateUser(id: number, input: UpdateUserInput): Promise<{ user: UserDTO }> {
    const res = await apiRequest<{ user: UserDTO }>(`/api/v1/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
    patchCache<UsersListResponse>("/api/v1/users", (prev) => ({
      ...prev,
      items: prev.items.map((u) => (u.id === id ? res.user : u)),
    }));
    invalidateCache("/api/v1/admin/media");
    return res;
  },

  async deleteUser(id: number): Promise<{ ok: boolean }> {
    const res = await apiRequest<{ ok: boolean }>(`/api/v1/users/${id}`, {
      method: "DELETE",
    });
    patchCache<UsersListResponse>("/api/v1/users", (prev) => ({
      ...prev,
      items: prev.items.filter((u) => u.id !== id),
    }));
    invalidateCache("/api/v1/admin/media");
    return res;
  },

  peekTokens(): { items: PatDTO[] } | undefined {
    return peekCache<{ items: PatDTO[] }>("/api/v1/tokens");
  },

  listTokens(force = false): Promise<{ items: PatDTO[] }> {
    return cachedFetch(
      "/api/v1/tokens",
      () => apiRequestWithMeta<{ items: PatDTO[] }>("/api/v1/tokens"),
      { ttlMs: LIST_TTL_MS, force },
    );
  },

  async createToken(input: CreatePatInput): Promise<CreatePatResponse> {
    const res = await apiRequest<CreatePatResponse>("/api/v1/tokens", {
      method: "POST",
      body: JSON.stringify(input),
    });
    patchCache<{ items: PatDTO[] }>("/api/v1/tokens", (prev) => ({
      items: [res.pat, ...prev.items.filter((item) => item.id !== res.pat.id)],
    }));
    return res;
  },

  async deleteToken(id: number): Promise<{ ok: boolean }> {
    const res = await apiRequest<{ ok: boolean }>(`/api/v1/tokens/${id}`, {
      method: "DELETE",
    });
    patchCache<{ items: PatDTO[] }>("/api/v1/tokens", (prev) => ({
      items: prev.items.filter((t) => t.id !== id),
    }));
    return res;
  },

  // Settings, Modules & Themes
  peekAdminSettings(): AdminSettingsResponse | undefined {
    return peekCache<AdminSettingsResponse>("/api/v1/admin/settings");
  },

  async getAdminSettings(force = false): Promise<AdminSettingsResponse> {
    const res = await cachedFetch(
      "/api/v1/admin/settings",
      (etag) => apiRequestWithMeta<AdminSettingsResponse>("/api/v1/admin/settings", {}, etag),
      { ttlMs: CONFIG_TTL_MS, force },
    );
    setModuleStates(res.modules);
    return res;
  },

  async updateSiteSettings(
    input: UpdateSiteSettingsInput,
  ): Promise<{ ok: boolean; cacheEpoch: number }> {
    const res = await apiRequest<{ ok: boolean; cacheEpoch: number }>("/api/v1/admin/settings", {
      method: "PATCH",
      body: JSON.stringify(input),
    });
    patchSettingsAndSiteAfterUpdate(input);
    invalidateCache("/api/v1/admin/media");
    return res;
  },

  async updateModules(input: UpdateModulesInput): Promise<{ ok: boolean; cacheEpoch: number }> {
    const res = await apiRequest<{ ok: boolean; cacheEpoch: number }>("/api/v1/admin/modules", {
      method: "PATCH",
      body: JSON.stringify(input),
    });
    setModuleStates(input.modules);
    patchCache<AdminSettingsResponse>("/api/v1/admin/settings", (prev) => ({
      ...prev,
      modules: { ...prev.modules, ...input.modules },
    }));
    patchCache<SiteBootstrapResponse>("/api/v1/site", (prev) => ({
      ...prev,
      site: {
        ...prev.site,
        modules: { ...prev.site.modules, ...input.modules },
      },
    }));
    return res;
  },

  async updateTheme(input: UpdateThemeInput): Promise<{ ok: boolean; activeThemeId: string }> {
    const res = await apiRequest<{ ok: boolean; activeThemeId: string }>("/api/v1/admin/theme", {
      method: "PATCH",
      body: JSON.stringify(input),
    });
    patchCache<AdminSettingsResponse>("/api/v1/admin/settings", (prev) => ({
      ...prev,
      activeThemeId: res.activeThemeId,
      ...(input.themeSettings ? { themeSettings: input.themeSettings } : {}),
    }));
    patchCache<SiteBootstrapResponse>("/api/v1/site", (prev) => ({
      ...prev,
      site: {
        ...prev.site,
        activeThemeId: res.activeThemeId,
        ...(input.themeSettings ? { themeSettings: input.themeSettings } : {}),
      },
    }));
    return res;
  },

  // Entries & Pages
  peekAdminEntries(type?: EntryType): { items: AdminEntryListItemDTO[] } | undefined {
    const qs = type ? `?type=${type}` : "";
    return peekCache<{ items: AdminEntryListItemDTO[] }>(`/api/v1/admin/entries${qs}`);
  },

  listAdminEntries(type?: EntryType, force = false): Promise<{ items: AdminEntryListItemDTO[] }> {
    const qs = type ? `?type=${type}` : "";
    const key = `/api/v1/admin/entries${qs}`;
    return cachedFetch(key, () => apiRequestWithMeta<{ items: AdminEntryListItemDTO[] }>(key), {
      ttlMs: LIST_TTL_MS,
      force,
    });
  },

  getAdminEntry(id: number): Promise<AdminEntryDetailDTO> {
    return apiRequest<AdminEntryDetailDTO>(`/api/v1/admin/entries/${id}`);
  },

  async createEntry(
    input: UpsertEntryInput,
  ): Promise<{ id: number; slug: string; cacheEpoch: number }> {
    const res = await apiRequest<{ id: number; slug: string; cacheEpoch: number }>(
      "/api/v1/admin/entries",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    invalidateCache("/api/v1/admin/entries");
    invalidateCache("/api/v1/admin/analytics/overview");
    invalidateCache("/api/v1/admin/media");
    return res;
  },

  async updateEntry(
    id: number,
    input: UpsertEntryInput,
  ): Promise<{ id: number; slug: string; cacheEpoch: number }> {
    const res = await apiRequest<{ id: number; slug: string; cacheEpoch: number }>(
      `/api/v1/admin/entries/${id}`,
      {
        method: "PUT",
        body: JSON.stringify(input),
      },
    );
    invalidateCache("/api/v1/admin/entries");
    invalidateCache("/api/v1/admin/analytics/overview");
    invalidateCache("/api/v1/admin/media");
    return res;
  },

  async deleteEntry(id: number): Promise<{ ok: boolean }> {
    const res = await apiRequest<{ ok: boolean }>(`/api/v1/admin/entries/${id}`, {
      method: "DELETE",
    });
    patchCacheByPrefix<{ items: AdminEntryListItemDTO[] }>("/api/v1/admin/entries", (prev) => ({
      items: prev.items.filter((item) => item.id !== id),
    }));
    invalidateCache("/api/v1/admin/analytics/overview");
    invalidateCache("/api/v1/admin/media");
    return res;
  },

  listStaleRenders(): Promise<{ items: StaleRenderItemDTO[] }> {
    return apiRequest<{ items: StaleRenderItemDTO[] }>("/api/v1/admin/entries/stale-renders");
  },

  async patchTranslationRender(
    entryId: number,
    locale: string,
    input: PatchTranslationRenderInput,
  ): Promise<{ ok: boolean }> {
    const res = await apiRequest<{ ok: boolean }>(
      `/api/v1/admin/entries/${entryId}/translations/${encodeURIComponent(locale)}/render`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
      },
    );
    invalidateCache("/api/v1/admin/entries");
    return res;
  },

  // Media
  peekMedia(): { items: MediaAssetDTO[] } | undefined {
    return peekCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media");
  },

  listMedia(force = false): Promise<{ items: MediaAssetDTO[] }> {
    return cachedFetch(
      "/api/v1/admin/media",
      () => apiRequestWithMeta<{ items: MediaAssetDTO[] }>("/api/v1/admin/media"),
      { ttlMs: LIST_TTL_MS, force },
    );
  },

  async uploadMedia(file: File): Promise<{ item: MediaAssetDTO }> {
    const form = new FormData();
    form.append("file", file);
    const res = await apiRequest<{ item: MediaAssetDTO }>("/api/v1/admin/media/upload", {
      method: "POST",
      body: form,
    });
    patchCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media", (prev) => ({
      items: [res.item, ...prev.items],
    }));
    return res;
  },

  async deleteMedia(id: number): Promise<{ ok: boolean }> {
    const res = await apiRequest<{ ok: boolean }>(`/api/v1/admin/media/${id}`, {
      method: "DELETE",
    });
    patchCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media", (prev) => ({
      items: prev.items.filter((item) => item.id !== id),
    }));
    return res;
  },

  async cleanupUnusedMedia(): Promise<CleanupUnusedMediaResponse> {
    const res = await apiRequest<CleanupUnusedMediaResponse>("/api/v1/admin/media/cleanup-unused", {
      method: "POST",
    });
    const removed = new Set(res.deletedIds);
    patchCache<{ items: MediaAssetDTO[] }>("/api/v1/admin/media", (prev) => ({
      items: prev.items.filter((item) => !removed.has(item.id)),
    }));
    return res;
  },

  // AI Summary, Translation & Analytics
  generateAiSummary(
    entryId: number,
    locale?: string,
    override?: { title?: string; contentMd?: string },
  ): Promise<{ ok: boolean; queued: boolean; aiSummary?: string; reason?: string }> {
    return apiRequest(`/api/v1/admin/entries/${entryId}/ai-summary`, {
      method: "POST",
      body: JSON.stringify({
        ...(locale ? { locale } : {}),
        ...(override?.title !== undefined ? { title: override.title } : {}),
        ...(override?.contentMd !== undefined ? { contentMd: override.contentMd } : {}),
      }),
    });
  },

  aiTranslate(input: AiTranslateInput): Promise<AiTranslateResponse> {
    return apiRequest<AiTranslateResponse>("/api/v1/admin/ai/translate", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  peekAnalyticsOverview(): AnalyticsOverviewDTO | undefined {
    return peekCache<AnalyticsOverviewDTO>("/api/v1/admin/analytics/overview");
  },

  getAnalyticsOverview(force = false): Promise<AnalyticsOverviewDTO> {
    return cachedFetch(
      "/api/v1/admin/analytics/overview",
      () => apiRequestWithMeta<AnalyticsOverviewDTO>("/api/v1/admin/analytics/overview"),
      { ttlMs: LIST_TTL_MS, force },
    );
  },

  // Comments
  peekAdminComments(status?: CommentStatus): { items: AdminCommentDTO[] } | undefined {
    const qs = status ? `?status=${status}` : "";
    return peekCache<{ items: AdminCommentDTO[] }>(`/api/v1/admin/comments${qs}`);
  },

  listAdminComments(status?: CommentStatus, force = false): Promise<{ items: AdminCommentDTO[] }> {
    const qs = status ? `?status=${status}` : "";
    const key = `/api/v1/admin/comments${qs}`;
    return cachedFetch(key, () => apiRequestWithMeta<{ items: AdminCommentDTO[] }>(key), {
      ttlMs: LIST_TTL_MS,
      force,
    });
  },

  async moderateComment(
    id: number,
    status: CommentStatus,
  ): Promise<{ ok: boolean; status: CommentStatus }> {
    const res = await apiRequest<{ ok: boolean; status: CommentStatus }>(
      `/api/v1/admin/comments/${id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ status }),
      },
    );
    patchCacheByPrefix<{ items: AdminCommentDTO[] }>("/api/v1/admin/comments", (prev, key) => {
      const queryStatus = key.includes("?status=") ? key.split("?status=")[1] : "";
      if (queryStatus && queryStatus !== status) {
        return { items: prev.items.filter((item) => item.id !== id) };
      }
      return {
        items: prev.items.map((item) => (item.id === id ? { ...item, status } : item)),
      };
    });
    invalidateCache("/api/v1/admin/analytics/overview");
    return res;
  },

  async deleteComment(id: number): Promise<{ ok: boolean }> {
    const res = await apiRequest<{ ok: boolean }>(`/api/v1/admin/comments/${id}`, {
      method: "DELETE",
    });
    patchCacheByPrefix<{ items: AdminCommentDTO[] }>("/api/v1/admin/comments", (prev) => ({
      items: prev.items
        .filter((item) => item.id !== id)
        .map((item) => (item.parentId === id ? { ...item, parentId: null } : item)),
    }));
    invalidateCache("/api/v1/admin/analytics/overview");
    return res;
  },

  // Moments
  peekMoments(limit = 50, offset = 0): { items: MomentDTO[]; total: number } | undefined {
    return peekCache<{ items: MomentDTO[]; total: number }>(
      `/api/v1/moments?limit=${limit}&offset=${offset}`,
    );
  },

  listMoments(
    limit = 50,
    offset = 0,
    force = false,
  ): Promise<{ items: MomentDTO[]; total: number }> {
    const key = `/api/v1/moments?limit=${limit}&offset=${offset}`;
    return cachedFetch(key, () => apiRequestWithMeta<{ items: MomentDTO[]; total: number }>(key), {
      ttlMs: LIST_TTL_MS,
      force,
    });
  },

  async createMoment(input: UpsertMomentInput): Promise<{ moment: MomentDTO }> {
    const res = await apiRequest<{ moment: MomentDTO }>("/api/v1/moments", {
      method: "POST",
      body: JSON.stringify(input),
    });
    patchCacheByPrefix<{ items: MomentDTO[]; total: number }>("/api/v1/moments", (prev) => ({
      items: [res.moment, ...prev.items],
      total: prev.total + 1,
    }));
    invalidateCache("/api/v1/admin/media");
    return res;
  },

  async updateMoment(id: number, input: UpsertMomentInput): Promise<{ ok: boolean }> {
    const res = await apiRequest<{ ok: boolean }>(`/api/v1/moments/${id}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
    invalidateCache("/api/v1/moments");
    invalidateCache("/api/v1/admin/media");
    return res;
  },

  async deleteMoment(id: number): Promise<{ ok: boolean }> {
    const res = await apiRequest<{ ok: boolean }>(`/api/v1/moments/${id}`, {
      method: "DELETE",
    });
    patchCacheByPrefix<{ items: MomentDTO[]; total: number }>("/api/v1/moments", (prev) => ({
      items: prev.items.filter((item) => item.id !== id),
      total: Math.max(0, prev.total - 1),
    }));
    invalidateCache("/api/v1/admin/media");
    return res;
  },

  // Friends
  peekAdminFriends(): { items: FriendDTO[] } | undefined {
    return peekCache<{ items: FriendDTO[] }>("/api/v1/admin/friends");
  },

  listAdminFriends(force = false): Promise<{ items: FriendDTO[] }> {
    return cachedFetch(
      "/api/v1/admin/friends",
      () => apiRequestWithMeta<{ items: FriendDTO[] }>("/api/v1/admin/friends"),
      { ttlMs: LIST_TTL_MS, force },
    );
  },

  async createFriend(input: AdminFriendInput): Promise<{ friend: FriendDTO }> {
    const res = await apiRequest<{ friend: FriendDTO }>("/api/v1/admin/friends", {
      method: "POST",
      body: JSON.stringify(input),
    });
    patchCache<{ items: FriendDTO[] }>("/api/v1/admin/friends", (prev) => ({
      items: [res.friend, ...prev.items],
    }));
    invalidateCache("/api/v1/admin/analytics/overview");
    invalidateCache("/api/v1/admin/media");
    return res;
  },

  async updateFriend(id: number, input: UpdateFriendInput): Promise<{ friend: FriendDTO }> {
    const res = await apiRequest<{ friend: FriendDTO }>(`/api/v1/admin/friends/${id}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
    patchCache<{ items: FriendDTO[] }>("/api/v1/admin/friends", (prev) => ({
      items: prev.items.map((item) => (item.id === id ? res.friend : item)),
    }));
    invalidateCache("/api/v1/admin/analytics/overview");
    invalidateCache("/api/v1/admin/media");
    return res;
  },

  async deleteFriend(id: number): Promise<{ ok: boolean }> {
    const res = await apiRequest<{ ok: boolean }>(`/api/v1/admin/friends/${id}`, {
      method: "DELETE",
    });
    patchCache<{ items: FriendDTO[] }>("/api/v1/admin/friends", (prev) => ({
      items: prev.items.filter((item) => item.id !== id),
    }));
    invalidateCache("/api/v1/admin/analytics/overview");
    invalidateCache("/api/v1/admin/media");
    return res;
  },

  async checkFriendsHealth(): Promise<{ checked: number }> {
    const res = await apiRequest<{ checked: number }>("/api/v1/admin/friends/check-health", {
      method: "POST",
    });
    invalidateCache("/api/v1/admin/friends");
    return res;
  },

  // Importer
  async importMarkdown(input: ImportMarkdownInput): Promise<ImportResultDTO> {
    const res = await apiRequest<ImportResultDTO>("/api/v1/admin/import/markdown", {
      method: "POST",
      body: JSON.stringify(input),
    });
    invalidateCache("/api/v1/admin/entries");
    invalidateCache("/api/v1/admin/analytics/overview");
    return res;
  },

  async importWordPress(input: ImportWordPressInput): Promise<ImportResultDTO> {
    const res = await apiRequest<ImportResultDTO>("/api/v1/admin/import/wordpress", {
      method: "POST",
      body: JSON.stringify(input),
    });
    invalidateCache("/api/v1/admin/entries");
    invalidateCache("/api/v1/admin/analytics/overview");
    return res;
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
