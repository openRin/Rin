import { apiRequest } from "@openrin/admin-runtime";
import type { LocalizedMetaMap } from "@openrin/contracts";
import type { PluginConfigField } from "@openrin/plugin-kernel/server";

export interface NotificationProviderDTO {
  id: string;
  name: string;
  description: string;
  category: "email" | "webhook" | "chat" | "custom";
  i18n?: LocalizedMetaMap;
  supportsSubject: boolean;
  supportsHtml: boolean;
  configSchema: readonly PluginConfigField[];
  runtimeStatus: { available: boolean; detail?: string };
}

export interface NotificationEventDTO {
  id: string;
  name: string;
  description: string;
  i18n?: LocalizedMetaMap;
  variables: readonly string[];
}

export interface ChannelTemplateEntryDTO {
  subject?: string;
  body?: string;
}

export interface ChannelTemplatesDTO {
  default?: ChannelTemplateEntryDTO;
  byEvent?: Record<string, ChannelTemplateEntryDTO>;
}

export interface NotificationChannelDTO {
  id: number;
  name: string;
  providerId: string;
  enabled: boolean;
  events: string[];
  config: Record<string, unknown>;
  setSecrets: string[];
  templates: ChannelTemplatesDTO;
  lastStatus: string | null;
  lastError: string | null;
  lastSentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelUpsertPayload {
  name: string;
  providerId: string;
  enabled: boolean;
  events: string[];
  config: Record<string, unknown>;
  templates: ChannelTemplatesDTO;
}

export const notificationsApi = {
  getMeta(): Promise<{ providers: NotificationProviderDTO[]; events: NotificationEventDTO[] }> {
    return apiRequest("/api/v1/admin/notifications/meta");
  },
  listChannels(): Promise<{ items: NotificationChannelDTO[] }> {
    return apiRequest("/api/v1/admin/notifications/channels");
  },
  createChannel(payload: ChannelUpsertPayload): Promise<{ item: NotificationChannelDTO }> {
    return apiRequest("/api/v1/admin/notifications/channels", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  updateChannel(
    id: number,
    payload: ChannelUpsertPayload,
  ): Promise<{ item: NotificationChannelDTO }> {
    return apiRequest(`/api/v1/admin/notifications/channels/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },
  toggleChannel(id: number): Promise<{ item: NotificationChannelDTO }> {
    return apiRequest(`/api/v1/admin/notifications/channels/${id}/toggle`, {
      method: "PATCH",
    });
  },
  deleteChannel(id: number): Promise<{ ok: boolean }> {
    return apiRequest(`/api/v1/admin/notifications/channels/${id}`, {
      method: "DELETE",
    });
  },
  testChannel(
    id: number,
    event?: string,
  ): Promise<{ result: { ok: boolean; status?: number; error?: string } }> {
    return apiRequest(`/api/v1/admin/notifications/channels/${id}/test`, {
      method: "POST",
      body: JSON.stringify({ ...(event ? { event } : {}) }),
    });
  },
};
