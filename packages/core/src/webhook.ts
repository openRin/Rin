export interface WebhookConfig {
  url: string;
  secret?: string;
}

export interface WebhookDispatchResult {
  ok: boolean;
  status?: number;
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function signHmacSha256(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return bytesToHex(new Uint8Array(sig));
}

export async function dispatchWebhook(
  config: WebhookConfig,
  event: string,
  payload: Record<string, unknown>,
): Promise<WebhookDispatchResult> {
  if (!config.url) {
    return { ok: false };
  }

  let parsed: URL;
  try {
    parsed = new URL(config.url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false };
    }
  } catch {
    return { ok: false };
  }

  const body = JSON.stringify({
    event,
    timestamp: new Date().toISOString(),
    payload,
  });

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Rin-Event": event,
    "User-Agent": "Rin-Webhook/1.0",
  };

  if (config.secret) {
    const signature = await signHmacSha256(config.secret, body);
    headers["X-Rin-Signature"] = `sha256=${signature}`;
  }

  try {
    const response = await fetch(parsed.toString(), {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(5000),
    });
    const ok = response.ok;
    const status = response.status;
    await response.body?.cancel();
    return { ok, status };
  } catch {
    return { ok: false };
  }
}
