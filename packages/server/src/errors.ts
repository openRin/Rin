import type { ApiErrorCode, ApiErrorResponse, SupportedLocale } from "@rin/contracts";
import {
  isServerErrorKey,
  resolveRequestLocale,
  type ServerErrorKey,
  translateServerError,
} from "@rin/i18n/errors";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export interface AppErrorOptions {
  params?: Record<string, string | number>;
  details?: unknown;
}

export function resolveRequestLocaleFromContext(c: Context): SupportedLocale {
  return resolveRequestLocale(c.req.header("Accept-Language"), c.req.header("X-Rin-Locale"), "en");
}

export class AppError extends Error {
  readonly code: ApiErrorCode;
  readonly status: ContentfulStatusCode;
  readonly messageKey?: ServerErrorKey;
  readonly params?: Record<string, string | number>;
  readonly details?: unknown;

  constructor(
    code: ApiErrorCode,
    status: ContentfulStatusCode,
    messageKey: ServerErrorKey,
    options?: AppErrorOptions,
  );
  constructor(code: ApiErrorCode, status: ContentfulStatusCode, message: string, details?: unknown);
  constructor(
    code: ApiErrorCode,
    status: ContentfulStatusCode,
    messageOrKey: string,
    optionsOrDetails?: AppErrorOptions | unknown,
  ) {
    const isKey = isServerErrorKey(messageOrKey);
    const opts =
      isKey && optionsOrDetails && typeof optionsOrDetails === "object"
        ? (optionsOrDetails as AppErrorOptions)
        : undefined;
    const fallbackMessage = isKey
      ? translateServerError("en", messageOrKey, opts?.params)
      : messageOrKey;
    super(fallbackMessage);
    this.code = code;
    this.status = status;
    if (isKey) {
      this.messageKey = messageOrKey;
      this.params = opts?.params;
      this.details = opts?.details;
    } else {
      this.details = optionsOrDetails;
    }
  }
}

export function errorPayload(
  code: ApiErrorCode,
  message: string,
  details?: unknown,
  messageKey?: ServerErrorKey,
  params?: Record<string, string | number>,
): ApiErrorResponse {
  return {
    error: {
      code,
      message,
      ...(messageKey ? { messageKey } : {}),
      ...(params ? { params } : {}),
      ...(details !== undefined ? { details } : {}),
    },
  };
}

export function localizedErrorPayload(
  c: Context,
  code: ApiErrorCode,
  key: ServerErrorKey,
  options?: AppErrorOptions,
): ApiErrorResponse {
  const locale = resolveRequestLocaleFromContext(c);
  const message = translateServerError(locale, key, options?.params);
  return errorPayload(code, message, options?.details, key, options?.params);
}

export function validationErrorResponse(
  c: Context,
  key: ServerErrorKey,
  issues: unknown,
): Response {
  return c.json(localizedErrorPayload(c, "VALIDATION_ERROR", key, { details: issues }), 400);
}

export function handleAppError(err: Error, c: Context): Response {
  const locale = resolveRequestLocaleFromContext(c);
  if (err instanceof AppError) {
    const message = err.messageKey
      ? translateServerError(locale, err.messageKey, err.params)
      : err.message;
    return c.json(
      errorPayload(err.code, message, err.details, err.messageKey, err.params),
      err.status,
    );
  }

  console.error("Unhandled server error:", err);
  return c.json(
    errorPayload(
      "INTERNAL_ERROR",
      translateServerError(locale, "common.internalError"),
      undefined,
      "common.internalError",
    ),
    500,
  );
}
