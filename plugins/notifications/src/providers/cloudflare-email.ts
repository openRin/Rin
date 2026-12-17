import type { NotificationProviderDefinition } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { resolveEmailBinding } from "@openrin/server/bindings";
import { normalizeRecipientList } from "./resend.ts";

export const cloudflareEmailProvider: NotificationProviderDefinition = {
  id: "email-cloudflare",
  name: "Cloudflare Email",
  description:
    "Send notification emails via Cloudflare Email Sending (Workers binding or REST API)",
  category: "email",
  i18n: {
    "zh-CN": {
      name: "Cloudflare 邮件发送服务",
      description:
        "优先使用原生 send_email Worker 绑定，未绑定时自动使用 Cloudflare Email Sending REST API",
    },
    "zh-TW": {
      name: "Cloudflare 郵件發送服務",
      description:
        "優先使用原生 send_email Worker 綁定，未綁定時自動改用 Cloudflare Email Sending REST API",
    },
    ja: {
      name: "Cloudflare Email",
      description:
        "Workers send_email バインディングまたは Cloudflare Email Sending REST API で送信",
    },
  },
  supportsSubject: true,
  supportsHtml: true,
  configSchema: [
    {
      key: "from",
      label: "From Email",
      type: "string",
      required: true,
      placeholder: "noreply@yourdomain.com",
      i18n: {
        "zh-CN": {
          label: "发件邮箱（需已接入 Cloudflare Email Sending）",
          placeholder: "noreply@yourdomain.com",
        },
        "zh-TW": {
          label: "寄件信箱（需已接入 Cloudflare Email Sending）",
          placeholder: "noreply@yourdomain.com",
        },
        ja: { label: "送信元メールアドレス" },
      },
    },
    {
      key: "fromName",
      label: "From Name",
      type: "string",
      placeholder: "Rin Blog",
      i18n: {
        "zh-CN": { label: "发件人显示名称（可选）", placeholder: "Rin 博客" },
        "zh-TW": { label: "寄件者顯示名稱（選填）", placeholder: "Rin 部落格" },
        ja: { label: "送信者表示名（任意）" },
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
      label: "Reply-To Email",
      type: "string",
      placeholder: "reply@yourdomain.com",
      i18n: {
        "zh-CN": { label: "回复地址（Reply-To，可选）" },
        "zh-TW": { label: "回覆位址（Reply-To，選填）" },
        ja: { label: "返信先（Reply-To、任意）" },
      },
    },
    {
      key: "accountId",
      label: "Cloudflare Account ID (REST fallback)",
      type: "string",
      placeholder: "Only required when send_email binding is not attached",
      i18n: {
        "zh-CN": { label: "Cloudflare Account ID（未绑定 send_email 时填写）" },
        "zh-TW": { label: "Cloudflare Account ID（未綁定 send_email 時填寫）" },
        ja: { label: "Cloudflare Account ID（バインディング未使用時）" },
      },
    },
    {
      key: "apiToken",
      label: "Cloudflare API Token (REST fallback)",
      type: "secret",
      placeholder: "Email Sending: Edit token",
      i18n: {
        "zh-CN": { label: "Cloudflare API Token（未绑定 send_email 时填写）" },
        "zh-TW": { label: "Cloudflare API Token（未綁定 send_email 時填寫）" },
        ja: { label: "Cloudflare API Token（バインディング未使用時）" },
      },
    },
  ],
  getRuntimeStatus(env) {
    const binding = resolveEmailBinding(env as unknown as RinEnv);
    if (binding) {
      return { available: true, detail: `send_email (${binding.bindingName})` };
    }
    return { available: true, detail: "REST API" };
  },
  async send(ctx) {
    const fromEmail = String(ctx.channelConfig.from ?? "").trim();
    const fromName = String(ctx.channelConfig.fromName ?? "").trim();
    const to = normalizeRecipientList(ctx.channelConfig.to);
    const replyTo = String(ctx.channelConfig.replyTo ?? "").trim();

    if (!fromEmail) return { ok: false, error: "Sender email (from) is required" };
    if (to.length === 0) return { ok: false, error: "At least one recipient email is required" };

    const binding = resolveEmailBinding(ctx.env as unknown as RinEnv);
    if (binding) {
      try {
        const message: EmailMessageBuilder = {
          from: fromName ? { name: fromName, email: fromEmail } : fromEmail,
          to: to.length === 1 ? to[0]! : to,
          subject: ctx.rendered.subject,
          html: ctx.rendered.html,
          text: ctx.rendered.text,
          ...(replyTo ? { replyTo } : {}),
        };
        await binding.binding.send(message);
        return { ok: true, status: 200 };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Cloudflare send_email binding failed",
        };
      }
    }

    const accountId = String(ctx.channelConfig.accountId ?? "").trim();
    const apiToken = String(ctx.channelConfig.apiToken ?? "").trim();
    if (!accountId || !apiToken) {
      return {
        ok: false,
        error: "Neither send_email binding nor Cloudflare Account ID + API Token is configured",
      };
    }

    const restBody: Record<string, unknown> = {
      from: fromName ? { address: fromEmail, name: fromName } : fromEmail,
      to: to.length === 1 ? to[0] : to,
      subject: ctx.rendered.subject,
      html: ctx.rendered.html,
      text: ctx.rendered.text,
    };
    if (replyTo) {
      restBody.reply_to = replyTo;
    }

    try {
      const response = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/email/sending/send`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(restBody),
          signal: AbortSignal.timeout(8000),
        },
      );
      const status = response.status;
      if (response.ok) {
        await response.body?.cancel();
        return { ok: true, status };
      }
      const errText = (await response.text().catch(() => "")).slice(0, 300);
      return { ok: false, status, error: errText || `Cloudflare Email HTTP ${status}` };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Cloudflare Email REST request failed",
      };
    }
  },
};
