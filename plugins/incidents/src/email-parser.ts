import type { InboundEmailMessage } from "@openrin/plugin-kernel/server";

export type IncidentSeverity = "critical" | "major" | "minor";

export interface ParsedAlertEmail {
  readonly subject: string;
  readonly from: string;
  readonly severity: IncidentSeverity;
  readonly monitorSlug: string | null;
  readonly summary: string;
}

const MAX_EMAIL_BYTES = 16 * 1024;
const MONITOR_TAG_RE = /\[monitor:([a-z0-9-]+)\]/i;

async function readBoundedText(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < MAX_EMAIL_BYTES) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = MAX_EMAIL_BYTES - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= MAX_EMAIL_BYTES) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

function inferSeverity(text: string): IncidentSeverity {
  const lower = text.toLowerCase();
  if (lower.includes("critical") || lower.includes("p0") || lower.includes("outage")) {
    return "critical";
  }
  if (lower.includes("minor") || lower.includes("warn") || lower.includes("degraded")) {
    return "minor";
  }
  return "major";
}

function extractBodySnippet(rawText: string): string {
  const sep = rawText.indexOf("\r\n\r\n");
  const sepLf = rawText.indexOf("\n\n");
  const idx = sep !== -1 ? sep + 4 : sepLf !== -1 ? sepLf + 2 : 0;
  const body = rawText.slice(idx).replace(/\r\n/g, "\n").trim();
  return body.slice(0, 600);
}

export async function parseInboundAlertEmail(
  message: InboundEmailMessage,
): Promise<ParsedAlertEmail> {
  const subject = (message.headers.get("subject") ?? "").trim() || "Inbound Alert";
  const from = (message.from ?? "").trim() || "unknown@localhost";
  const rawText = await readBoundedText(message.raw);
  const summary = extractBodySnippet(rawText) || subject;
  const tagMatch = `${subject}\n${summary}`.match(MONITOR_TAG_RE);

  return {
    subject: subject.slice(0, 200),
    from,
    severity: inferSeverity(subject),
    monitorSlug: tagMatch?.[1]?.toLowerCase() ?? null,
    summary,
  };
}
