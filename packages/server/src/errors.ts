import type { ApiErrorCode, ApiErrorResponse } from "@rin/contracts";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export class AppError extends Error {
  readonly code: ApiErrorCode;
  readonly status: ContentfulStatusCode;
  readonly details?: unknown;

  constructor(
    code: ApiErrorCode,
    status: ContentfulStatusCode,
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function errorPayload(
  code: ApiErrorCode,
  message: string,
  details?: unknown,
): ApiErrorResponse {
  return {
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  };
}

export function handleAppError(err: Error, c: Context): Response {
  if (err instanceof AppError) {
    return c.json(errorPayload(err.code, err.message, err.details), err.status);
  }

  console.error("Unhandled server error:", err);
  return c.json(errorPayload("INTERNAL_ERROR", "Internal server error"), 500);
}
