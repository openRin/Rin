import type { ApiErrorResponse } from "@openrin/contracts";
import { translateServerError } from "@openrin/i18n/errors";
import { type CacheFetchResult, cachedFetch, invalidateCache } from "./cache.ts";
import { getAdminLocale } from "./i18n.ts";

export const CONFIG_TTL_MS = 5 * 60_000;
export const LIST_TTL_MS = 60_000;

const responseListeners = new Set<(response: Response) => void>();

export function onApiResponse(listener: (response: Response) => void): () => void {
  responseListeners.add(listener);
  return () => {
    responseListeners.delete(listener);
  };
}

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

export async function apiRequestWithMeta<T>(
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
    cache: init.cache ?? (etag ? "no-cache" : "no-store"),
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

  for (const listener of responseListeners) {
    listener(response);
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

export function cachedGet<T>(
  key: string,
  force = false,
  ttlMs = LIST_TTL_MS,
  useEtag = false,
): Promise<T> {
  return cachedFetch(key, (etag) => apiRequestWithMeta<T>(key, {}, useEtag ? etag : undefined), {
    ttlMs,
    force,
  });
}

export async function mutateJson<T>(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  invalidateKeys: readonly string[] = [],
): Promise<T> {
  const res = await apiRequest<T>(path, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  for (const key of invalidateKeys) invalidateCache(key);
  return res;
}
