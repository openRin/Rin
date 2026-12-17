const D1_UNAVAILABLE_RE = /D1_ERROR|exceeded.*limit|code:\s*7500|SQLITE_BUSY|database is locked/i;

export function isDatabaseUnavailableError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return D1_UNAVAILABLE_RE.test(message);
}

export function buildWorkerErrorResponse(url: URL, err: unknown): Response {
  const unavailable = isDatabaseUnavailableError(err);
  const status = unavailable ? 503 : 500;
  const headers = new Headers({
    "Cache-Control": "no-store",
  });
  if (status === 503) {
    headers.set("Retry-After", "60");
  }

  if (url.pathname.startsWith("/api/")) {
    return Response.json(
      {
        error: {
          code: unavailable ? "SERVICE_UNAVAILABLE" : "INTERNAL_ERROR",
          message: unavailable ? "Database temporarily unavailable" : "Internal server error",
          messageKey: unavailable ? "common.serviceUnavailable" : "common.internalError",
        },
      },
      { status, headers },
    );
  }

  headers.set("Content-Type", "text/html; charset=utf-8");
  const title = unavailable ? "503 Service Unavailable" : "500 Internal Server Error";
  const detail = unavailable
    ? "Database capacity is temporarily unavailable. Please try again shortly."
    : "An unexpected error occurred while rendering this page.";
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${title}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;max-width:34rem;margin:14vh auto;padding:0 1.25rem;color:#18181b;line-height:1.6}h1{font-size:1.25rem;margin:0 0 .5rem}p{color:#52525b;margin:0}</style>
</head>
<body><h1>${title}</h1><p>${detail}</p></body>
</html>`;
  return new Response(html, { status, headers });
}
