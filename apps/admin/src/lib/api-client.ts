import type {
  ApiErrorResponse,
  AuthMeResponse,
  AuthTokenResponse,
  HealthResponse,
  LoginInput,
  SetupInitialAdminInput,
  SetupStatusResponse,
  SiteBootstrapResponse,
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

async function request<T>(path: string, init: RequestInit = {}, retryOn401 = true): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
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
      return request<T>(path, init, false);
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
    return request<SetupStatusResponse>("/api/v1/setup/status");
  },

  async setupSite(input: Omit<SetupInitialAdminInput, "mode">): Promise<AuthTokenResponse> {
    const mode = IS_DETACHED_ADMIN ? "token" : "cookie";
    const data = await request<AuthTokenResponse>("/api/v1/setup", {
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
    const data = await request<AuthTokenResponse>("/api/v1/auth/login", {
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
      await request<{ ok: boolean }>("/api/v1/auth/logout", { method: "POST" }, false);
    } finally {
      clearTokens();
    }
  },

  getMe(): Promise<AuthMeResponse> {
    return request<AuthMeResponse>("/api/v1/auth/me");
  },

  getHealth(): Promise<HealthResponse> {
    return request<HealthResponse>("/api/v1/health");
  },

  getSiteBootstrap(): Promise<SiteBootstrapResponse> {
    return request<SiteBootstrapResponse>("/api/v1/site");
  },
};
