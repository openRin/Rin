import { describe, expect, test } from "bun:test";
import type { AdminSettingsResponse } from "@openrin/contracts";
import {
  buildRepoGitHubUrl,
  splitRepoSpec,
} from "../../../../apps/admin/src/components/plugin-deploy/helpers.ts";
import { buildApplyPayload, buildReviewItem } from "../lib/ai-translate-review.ts";
import { ApiClientError } from "../lib/http.ts";
import {
  applySettingsToForm,
  buildSettingsUpdatePayload,
  createDefaultSettingsForm,
  snapshotSettingsForm,
} from "../lib/settings-form.ts";
import { formatIsoDate, formatIsoDateTime, getApiErrorMessage } from "../lib/ui-utils.ts";

describe("admin refactored utils & helpers", () => {
  test("ui-utils format dates and extract ApiClientError messages", () => {
    expect(formatIsoDate("2026-12-16T02:44:48.000Z")).toBe("2026-12-16");
    expect(formatIsoDate(null)).toBe("");
    expect(formatIsoDateTime("2026-12-16T02:44:48.000Z")).toBe("2026-12-16 02:44:48");
    expect(formatIsoDateTime(undefined)).toBe("");

    const apiErr = new ApiClientError(400, "BAD_REQUEST", "Custom API message");
    expect(getApiErrorMessage(apiErr, "Fallback")).toBe("Custom API message");
    expect(getApiErrorMessage(new Error("boom"), "Fallback")).toBe("Fallback");
  });

  test("plugin-deploy helpers parse repo specs and build GitHub URLs", () => {
    expect(splitRepoSpec("openRin/theme-shiue#main")).toEqual({
      repo: "openRin/theme-shiue",
      ref: "main",
    });
    expect(splitRepoSpec("openRin/theme-shiue")).toEqual({
      repo: "openRin/theme-shiue",
      ref: null,
    });
    expect(buildRepoGitHubUrl("openRin/theme-shiue")).toBe(
      "https://github.com/openRin/theme-shiue",
    );
    expect(buildRepoGitHubUrl("openRin/theme-shiue#v2")).toBe(
      "https://github.com/openRin/theme-shiue/tree/v2",
    );
    expect(buildRepoGitHubUrl("openRin/plugins/sub#main")).toBe(
      "https://github.com/openRin/plugins/tree/main/sub",
    );
  });

  test("settings-form helpers apply settings, snapshot, and build update payload", () => {
    const form = createDefaultSettingsForm();
    const mockSettings: AdminSettingsResponse = {
      siteName: "My Blog",
      siteDescription: "Notes",
      siteAvatar: "/avatar.png",
      siteFavicon: "/favicon.png",
      siteFooter: "Footer",
      pageSize: 15,
      i18n: {
        defaultLocale: "en",
        enabledLocales: ["en", "zh-CN"],
        showUntranslatedInList: false,
      },
      corsOrigins: ["https://example.com"],
      activeThemeId: "classic",
      themeSettings: {},
      modules: {
        "ai-summary": false,
        analytics: true,
        "analytics-insights": false,
        comments: true,
        friends: true,
        importer: true,
        mcp: true,
        moments: true,
        notifications: true,
        search: true,
        tags: true,
      },
      themes: [],
      sections: {
        oauth: { github: { enabled: true, clientId: "cid", hasClientSecret: true } },
        storage: {
          s3Endpoint: "https://s3.example.com",
          s3Bucket: "rin",
          s3Region: "auto",
          s3AccessHost: "https://cdn.example.com",
          s3AccessKeyId: "ak",
          s3ForcePathStyle: true,
          s3Folder: "uploads",
          hasSecretKey: true,
          r2Bound: false,
          r2BindingName: null,
        },
        ai: {
          apiUrl: "https://api.openai.com/v1",
          model: "gpt-4o-mini",
          workersAiModel: "",
          prompt: "Summarize",
          hasApiKey: true,
          workersAiBound: false,
          workersAiBindingName: null,
        },
        webhook: { url: "https://hook.example.com", hasSecret: true },
        comments: { requireApproval: true },
        friends: { autoAccept: true, noticeMd: "" },
        turnstile: { enabled: true, siteKey: "site-k", hasSecretKey: true },
      },
    };

    applySettingsToForm(form, mockSettings);
    const snap1 = snapshotSettingsForm(form);
    const payload = buildSettingsUpdatePayload(form);
    expect(payload.siteName).toBe("My Blog");
    expect(payload.corsOrigins).toEqual(["https://example.com"]);
    expect(
      (payload.sections?.oauth as { github?: { hasClientSecret?: boolean } } | undefined)?.github
        ?.hasClientSecret,
    ).toBe(true);
    expect((payload.sections?.ai as { workersAiModel?: string } | undefined)?.workersAiModel).toBe(
      "",
    );

    form.siteName = "Updated Blog";
    expect(snapshotSettingsForm(form)).not.toBe(snap1);

    form.siteName = "My Blog";
    expect(snapshotSettingsForm(form)).toBe(snap1);
    (form.sections.ai as { workersAiModel: string }).workersAiModel =
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
    expect(snapshotSettingsForm(form)).not.toBe(snap1);
    expect(
      (buildSettingsUpdatePayload(form).sections?.ai as { workersAiModel?: string } | undefined)
        ?.workersAiModel,
    ).toBe("@cf/meta/llama-3.3-70b-instruct-fp8-fast");
  });

  test("ai-translate-review builds block review items and merges accepted changes", () => {
    const item = buildReviewItem(
      "en",
      "blocks",
      { title: "Hello", contentMd: "Block A\n\nBlock B" },
      { blocks: ["Translated B"] },
      [1],
    );
    expect(item.blocks).toHaveLength(1);
    expect(item.blocks[0]?.originalText).toBe("Block B");

    const applied = buildApplyPayload(item);
    expect(applied.contentMd).toBe("Block A\n\nTranslated B");
  });
});
