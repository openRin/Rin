import type {
  AdminEntryDetailDTO,
  AdminEntryListItemDTO,
  AdminSettingsResponse,
  ApiErrorResponse,
  AuthMeResponse,
  AuthTokenResponse,
  CreatePatInput,
  CreatePatResponse,
  CreateUserInput,
  EntryType,
  HealthResponse,
  LoginInput,
  MediaAssetDTO,
  PatchTranslationRenderInput,
  PatDTO,
  SetupInitialAdminInput,
  SetupStatusResponse,
  SiteBootstrapResponse,
  StaleRenderItemDTO,
  UpdateModulesInput,
  UpdateSiteSettingsInput,
  UpdateThemeInput,
  UpdateUserInput,
  UpsertEntryInput,
  UserDTO,
  UsersListResponse,
} from "@rin/contracts";

const ACCESS_TOKEN_KEY = "rin_admin_access_token";
const REFRESH_TOKEN_KEY = "rin_admin_refresh_token";

export const API_BASE = (import.meta.env.VITE_API_BASE ?? "").replace(/\/+$/, "");
export const IS_DETACHED_ADMIN = Boolean(API_BASE);

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function getStoredAccessToken(): string | null {
  try {
    return sessionStorage.getItem(ACCESS_TOKEN_KEY);
  } catch {
    return null;
  }
}

function getStoredRefreshToken(): string | null {
  try {
    return localStorage.getItem(REFRESH_TOKEN_KEY);
  } catch {
    return null;
  }
}

function saveTokens(accessToken?: string, refreshToken?: string) {
  try {
    if (accessToken) {
      sessionStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
    }
    if (refreshToken) {
      localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
    }
  } catch {
    // Storage unavailable
  }
}

export function clearTokens() {
  try {
    sessionStorage.removeItem(ACCESS_TOKEN_KEY);
    localStorage.removeItem(REFRESH_TOKEN_KEY);
  } catch {
    // Storage unavailable
  }
}

async function tryRefreshTokens(): Promise<boolean> {
  const refreshToken = getStoredRefreshToken();
  if (!refreshToken) {
    return false;
  }

  const res = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken }),
  });
  if (!res.ok) {
    clearTokens();
    return false;
  }
  const data = (await res.json()) as AuthTokenResponse;
  saveTokens(data.accessToken, data.refreshToken);
  return true;
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
  retryOn401 = true,
): Promise<T> {
  const headers = new Headers(init.headers);
  const isFormData = typeof FormData !== "undefined" && init.body instanceof FormData;
  if (init.body && !isFormData && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const token = getStoredAccessToken();
  if (IS_DETACHED_ADMIN && token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
    credentials: IS_DETACHED_ADMIN ? "omit" : "include",
  });

  if (response.status === 401 && retryOn401 && IS_DETACHED_ADMIN) {
    const refreshed = await tryRefreshTokens();
    if (refreshed) {
      return apiRequest<T>(path, init, false);
    }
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
      payload?.error?.message ?? `Request failed (${response.status})`,
    );
  }

  return (await response.json()) as T;
}

export const apiClient = {
  getSetupStatus(): Promise<SetupStatusResponse> {
    return apiRequest<SetupStatusResponse>("/api/v1/setup/status");
  },

  async setupSite(input: Omit<SetupInitialAdminInput, "mode">): Promise<AuthTokenResponse> {
    const mode = IS_DETACHED_ADMIN ? "token" : "cookie";
    const data = await apiRequest<AuthTokenResponse>("/api/v1/setup", {
      method: "POST",
      body: JSON.stringify({ ...input, mode }),
    });
    if (IS_DETACHED_ADMIN) {
      saveTokens(data.accessToken, data.refreshToken);
    }
    return data;
  },

  async login(input: Omit<LoginInput, "mode">): Promise<AuthTokenResponse> {
    const mode = IS_DETACHED_ADMIN ? "token" : "cookie";
    const data = await apiRequest<AuthTokenResponse>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ ...input, mode }),
    });
    if (IS_DETACHED_ADMIN) {
      saveTokens(data.accessToken, data.refreshToken);
    }
    return data;
  },

  async logout(): Promise<void> {
    try {
      await apiRequest<{ ok: boolean }>("/api/v1/auth/logout", { method: "POST" }, false);
    } finally {
      clearTokens();
    }
  },

  getMe(): Promise<AuthMeResponse> {
    return apiRequest<AuthMeResponse>("/api/v1/auth/me");
  },

  getHealth(): Promise<HealthResponse> {
    return apiRequest<HealthResponse>("/api/v1/health");
  },

  getSiteBootstrap(): Promise<SiteBootstrapResponse> {
    return apiRequest<SiteBootstrapResponse>("/api/v1/site");
  },

  // Users & PATs
  listUsers(): Promise<UsersListResponse> {
    return apiRequest<UsersListResponse>("/api/v1/users");
  },

  createUser(input: CreateUserInput): Promise<{ user: UserDTO }> {
    return apiRequest<{ user: UserDTO }>("/api/v1/users", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  updateUser(id: number, input: UpdateUserInput): Promise<{ user: UserDTO }> {
    return apiRequest<{ user: UserDTO }>(`/api/v1/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },

  deleteUser(id: number): Promise<{ ok: boolean }> {
    return apiRequest<{ ok: boolean }>(`/api/v1/users/${id}`, {
      method: "DELETE",
    });
  },

  listTokens(): Promise<{ items: PatDTO[] }> {
    return apiRequest<{ items: PatDTO[] }>("/api/v1/tokens");
  },

  createToken(input: CreatePatInput): Promise<CreatePatResponse> {
    return apiRequest<CreatePatResponse>("/api/v1/tokens", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  deleteToken(id: number): Promise<{ ok: boolean }> {
    return apiRequest<{ ok: boolean }>(`/api/v1/tokens/${id}`, {
      method: "DELETE",
    });
  },

  // Settings, Modules & Themes
  getAdminSettings(): Promise<AdminSettingsResponse> {
    return apiRequest<AdminSettingsResponse>("/api/v1/admin/settings");
  },

  updateSiteSettings(input: UpdateSiteSettingsInput): Promise<{ ok: boolean; cacheEpoch: number }> {
    return apiRequest<{ ok: boolean; cacheEpoch: number }>("/api/v1/admin/settings", {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },

  updateModules(input: UpdateModulesInput): Promise<{ ok: boolean; cacheEpoch: number }> {
    return apiRequest<{ ok: boolean; cacheEpoch: number }>("/api/v1/admin/modules", {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },

  updateTheme(input: UpdateThemeInput): Promise<{ ok: boolean; activeThemeId: string }> {
    return apiRequest<{ ok: boolean; activeThemeId: string }>("/api/v1/admin/theme", {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },

  // Entries & Pages
  listAdminEntries(type?: EntryType): Promise<{ items: AdminEntryListItemDTO[] }> {
    const qs = type ? `?type=${type}` : "";
    return apiRequest<{ items: AdminEntryListItemDTO[] }>(`/api/v1/admin/entries${qs}`);
  },

  getAdminEntry(id: number): Promise<AdminEntryDetailDTO> {
    return apiRequest<AdminEntryDetailDTO>(`/api/v1/admin/entries/${id}`);
  },

  createEntry(input: UpsertEntryInput): Promise<{ id: number; slug: string; cacheEpoch: number }> {
    return apiRequest<{ id: number; slug: string; cacheEpoch: number }>("/api/v1/admin/entries", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  updateEntry(
    id: number,
    input: UpsertEntryInput,
  ): Promise<{ id: number; slug: string; cacheEpoch: number }> {
    return apiRequest<{ id: number; slug: string; cacheEpoch: number }>(
      `/api/v1/admin/entries/${id}`,
      {
        method: "PUT",
        body: JSON.stringify(input),
      },
    );
  },

  deleteEntry(id: number): Promise<{ ok: boolean }> {
    return apiRequest<{ ok: boolean }>(`/api/v1/admin/entries/${id}`, {
      method: "DELETE",
    });
  },

  listStaleRenders(): Promise<{ items: StaleRenderItemDTO[] }> {
    return apiRequest<{ items: StaleRenderItemDTO[] }>("/api/v1/admin/entries/stale-renders");
  },

  patchTranslationRender(
    entryId: number,
    locale: string,
    input: PatchTranslationRenderInput,
  ): Promise<{ ok: boolean }> {
    return apiRequest<{ ok: boolean }>(
      `/api/v1/admin/entries/${entryId}/translations/${encodeURIComponent(locale)}/render`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
      },
    );
  },

  // Media
  listMedia(): Promise<{ items: MediaAssetDTO[] }> {
    return apiRequest<{ items: MediaAssetDTO[] }>("/api/v1/admin/media");
  },

  uploadMedia(file: File): Promise<{ item: MediaAssetDTO }> {
    const form = new FormData();
    form.append("file", file);
    return apiRequest<{ item: MediaAssetDTO }>("/api/v1/admin/media/upload", {
      method: "POST",
      body: form,
    });
  },

  deleteMedia(id: number): Promise<{ ok: boolean }> {
    return apiRequest<{ ok: boolean }>(`/api/v1/admin/media/${id}`, {
      method: "DELETE",
    });
  },
};
