import type { NotificationProviderDefinition } from "@openrin/plugin-kernel/server";

export function normalizeRecipientList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((item) => String(item ?? "").trim()).filter(Boolean))];
  }
  if (typeof raw === "string") {
    return [
      ...new Set(
        raw
          .split(/[\n,;]+/)
          .map((item) => item.trim())
          .filter(Boolean),
      ),
    ];
  }
  return [];
}

export const resendEmailProvider: NotificationProviderDefinition = {
  id: "email-resend",
  name: "Resend Email",
  description: "Send transactional notification emails via Resend HTTP API",
  category: "email",
  i18n: {
    "zh-CN": {
      name: "Resend 邮件",
      description: "通过 Resend API 向一个或多个目标邮箱发送通知邮件",
    },
    "zh-TW": {
      name: "Resend 郵件",
      description: "透過 Resend API 向一個或多個目標信箱發送通知郵件",
    },
    ja: { name: "Resend メール", description: "Resend API 経由で複数の宛先へ通知メールを送信" },
  },
  supportsSubject: true,
  supportsHtml: true,
  configSchema: [
    {
      key: "apiKey",
      label: "Resend API Key",
      type: "secret",
      required: true,
      placeholder: "re_xxxxxxxxx",
      i18n: {
        "zh-CN": { label: "Resend API Key" },
        "zh-TW": { label: "Resend API Key" },
      },
    },
    {
      key: "from",
      label: "From Address",
      type: "string",
      required: true,
      placeholder: "Rin <noreply@yourdomain.com>",
      i18n: {
        "zh-CN": { label: "发件人地址（From）", placeholder: "Rin <noreply@yourdomain.com>" },
        "zh-TW": { label: "寄件者位址（From）", placeholder: "Rin <noreply@yourdomain.com>" },
        ja: { label: "送信元アドレス（From）" },
      },
    },
    {
      key: "to",
      label: "Recipient Emails",
      type: "stringArray",
      required: true,
      placeholder: "admin@example.com",
      i18n: {
        "zh-CN": { label: "目标邮箱（支持多个）", placeholder: "admin@example.com" },
        "zh-TW": { label: "目標信箱（支援多個）", placeholder: "admin@example.com" },
        ja: { label: "宛先メールアドレス（複数可）" },
      },
    },
    {
      key: "replyTo",
      label: "Reply-To Address",
      type: "string",
      placeholder: "reply@yourdomain.com",
      i18n: {
        "zh-CN": { label: "回复地址（Reply-To，可选）" },
        "zh-TW": { label: "回覆位址（Reply-To，選填）" },
        ja: { label: "返信先（Reply-To、任意）" },
      },
    },
  ],
  async send(ctx) {
    const apiKey = String(ctx.channelConfig.apiKey ?? "").trim();
    const from = String(ctx.channelConfig.from ?? "").trim();
    const to = normalizeRecipientList(ctx.channelConfig.to);
    const replyTo = String(ctx.channelConfig.replyTo ?? "").trim();

    if (!apiKey) return { ok: false, error: "Resend API Key is required" };
    if (!from) return { ok: false, error: "Sender (from) address is required" };
    if (to.length === 0) return { ok: false, error: "At least one recipient email is required" };

    const body: Record<string, unknown> = {
      from,
      to,
      subject: ctx.rendered.subject,
      html: ctx.rendered.html,
      text: ctx.rendered.text,
    };
    if (replyTo) {
      body.reply_to = replyTo;
    }

    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
      const status = response.status;
      if (response.ok) {
        await response.body?.cancel();
        return { ok: true, status };
      }
      const errText = (await response.text().catch(() => "")).slice(0, 300);
      return { ok: false, status, error: errText || `Resend HTTP ${status}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Resend request failed" };
    }
  },
};
