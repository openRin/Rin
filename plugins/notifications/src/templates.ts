export interface ChannelTemplateEntry {
  subject?: string;
  body?: string;
}

export interface ChannelTemplatesConfig {
  default?: ChannelTemplateEntry;
  byEvent?: Record<string, ChannelTemplateEntry>;
}

export interface RenderedNotification {
  subject: string;
  html: string;
  text: string;
  jsonBody?: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function readString(obj: Record<string, unknown> | null | undefined, key: string): string {
  if (!obj) return "";
  const val = obj[key];
  return typeof val === "string" ? val : typeof val === "number" ? String(val) : "";
}

function flattenPayload(
  obj: Record<string, unknown>,
  prefix: string,
  out: Record<string, string>,
  depth = 0,
): void {
  if (depth > 3) return;
  for (const [k, v] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${k}` : k;
    if (v === null || v === undefined) continue;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      out[fullKey] = String(v);
    } else if (typeof v === "object" && !Array.isArray(v)) {
      flattenPayload(v as Record<string, unknown>, fullKey, out, depth + 1);
    }
  }
}

export function buildTemplateVariables(input: {
  event: string;
  payload: Record<string, unknown>;
  siteName: string;
  siteOrigin: string;
  timestamp: string;
}): Record<string, string> {
  const { event, payload, siteName, siteOrigin, timestamp } = input;
  const comment =
    payload.comment && typeof payload.comment === "object"
      ? (payload.comment as Record<string, unknown>)
      : null;
  const friend =
    payload.friend && typeof payload.friend === "object"
      ? (payload.friend as Record<string, unknown>)
      : null;

  const entrySlug = readString(payload, "entrySlug") || readString(payload, "slug");
  const entryType = readString(payload, "type") || "post";
  const computedUrl =
    entrySlug && siteOrigin
      ? `${siteOrigin.replace(/\/+$/, "")}${entryType === "page" ? `/${entrySlug}` : `/post/${entrySlug}`}`
      : "";

  const vars: Record<string, string> = {
    siteName: siteName || "Rin",
    siteOrigin,
    event,
    timestamp,
    title:
      readString(payload, "title") ||
      readString(friend, "name") ||
      readString(comment, "authorName") ||
      event,
    author:
      readString(comment, "authorName") ||
      readString(friend, "name") ||
      readString(payload, "authorName") ||
      "",
    email: readString(payload, "email") || readString(comment, "guestEmail") || "",
    content:
      readString(comment, "content") ||
      readString(friend, "description") ||
      readString(payload, "summary") ||
      readString(payload, "message") ||
      readString(payload, "content") ||
      "",
    url: readString(friend, "siteUrl") || readString(payload, "url") || computedUrl || siteOrigin,
    status:
      readString(comment, "status") ||
      readString(friend, "status") ||
      readString(payload, "status"),
    entrySlug,
  };

  flattenPayload(payload, "payload", vars);
  return vars;
}

function interpolate(
  template: string,
  vars: Record<string, string>,
  escapeFn: (val: string) => string,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
    const val = vars[key] ?? "";
    return escapeFn(val);
  });
}

function getDefaultEventTemplates(event: string): { subject: string; body: string } {
  switch (event) {
    case "comment.created":
      return {
        subject: "[{{siteName}}] New comment on {{entrySlug}}",
        body: "{{author}} commented on {{entrySlug}} ({{status}}):\n\n{{content}}\n\n{{url}}",
      };
    case "comment.replied":
      return {
        subject: "[{{siteName}}] New reply on {{entrySlug}}",
        body: "{{author}} replied on {{entrySlug}} ({{status}}):\n\n{{content}}\n\n{{url}}",
      };
    case "friend.applied":
      return {
        subject: "[{{siteName}}] New friend link application: {{title}}",
        body: "Site: {{title}}\nURL: {{url}}\nStatus: {{status}}\n\n{{content}}",
      };
    case "entry.published":
      return {
        subject: "[{{siteName}}] Published: {{title}}",
        body: "Entry published: {{title}}\n\n{{url}}",
      };
    case "monitor.down":
      return {
        subject: "[{{siteName}}] Service down: {{title}}",
        body: "{{title}} is unreachable.\n\n{{content}}\n\nURL: {{url}}\nTime: {{timestamp}}",
      };
    case "monitor.recovered":
      return {
        subject: "[{{siteName}}] Service recovered: {{title}}",
        body: "{{title}} is back online.\n\n{{content}}\n\nURL: {{url}}\nTime: {{timestamp}}",
      };
    case "incident.opened":
      return {
        subject: "[{{siteName}}] Incident opened: {{title}}",
        body: "{{title}}\n\n{{content}}\n\nTime: {{timestamp}}",
      };
    case "incident.resolved":
      return {
        subject: "[{{siteName}}] Incident resolved: {{title}}",
        body: "{{title}}\n\n{{content}}\n\nTime: {{timestamp}}",
      };
    case "test.ping":
      return {
        subject: "[{{siteName}}] Test notification",
        body: "{{content}}\n\nSent at {{timestamp}}",
      };
    default:
      return {
        subject: "[{{siteName}}] {{title}}",
        body: "Event: {{event}}\nTime: {{timestamp}}\n\n{{content}}\n\n{{url}}",
      };
  }
}

export function renderNotificationTemplate(input: {
  event: string;
  payload: Record<string, unknown>;
  templates?: ChannelTemplatesConfig;
  siteName: string;
  siteOrigin: string;
  category: "email" | "webhook" | "chat" | "custom";
  timestamp?: string;
}): RenderedNotification {
  const timestamp = input.timestamp ?? new Date().toISOString();
  const vars = buildTemplateVariables({
    event: input.event,
    payload: input.payload,
    siteName: input.siteName,
    siteOrigin: input.siteOrigin,
    timestamp,
  });

  const defaults = getDefaultEventTemplates(input.event);
  const eventTpl = input.templates?.byEvent?.[input.event];
  const defaultTpl = input.templates?.default;

  const subjectTpl = eventTpl?.subject?.trim() || defaultTpl?.subject?.trim() || defaults.subject;
  const bodyTpl = eventTpl?.body?.trim() || defaultTpl?.body?.trim() || defaults.body;

  const subject = interpolate(subjectTpl, vars, (v) => v.replace(/[\r\n]+/g, " ").trim());
  const text = interpolate(bodyTpl, vars, (v) => v);
  const escapedBodyHtml = interpolate(bodyTpl, vars, escapeHtml).replace(/\r?\n/g, "<br />\n");
  const html = `<div style="font-family:sans-serif;line-height:1.6;color:#18181b;"><h2 style="margin:0 0 12px;font-size:16px;">${escapeHtml(subject)}</h2><p style="margin:0 0 16px;">${escapedBodyHtml}</p><hr style="border:0;border-top:1px solid #e4e4e7;margin:16px 0;" /><p style="margin:0;font-size:12px;color:#71717a;">${escapeHtml(vars.siteName ?? "Rin")} · ${escapeHtml(input.event)}</p></div>`;

  let jsonBody: string | undefined;
  if (input.category === "webhook" && (eventTpl?.body?.trim() || defaultTpl?.body?.trim())) {
    jsonBody = interpolate(bodyTpl, vars, (v) => JSON.stringify(v).slice(1, -1));
  }

  return { subject, html, text, ...(jsonBody !== undefined ? { jsonBody } : {}) };
}
