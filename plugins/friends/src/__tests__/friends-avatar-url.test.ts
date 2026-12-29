import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  AdminFriendSchema,
  ApplyFriendSchema,
  UpdateFriendSchema,
} from "@openrin/blog-core/contracts";
import { v } from "@openrin/contracts";
import { extractHostedAvatarPrefixes, isExternalAvatarUrl } from "../admin/avatar-url.ts";
import { isAlreadyLocalAvatarUrl } from "../server/friends-avatars.ts";
import { friendsLinksResourceSpec } from "../server/resource-schema.ts";

describe("friends avatar URL hosted vs external detection", () => {
  test("extractHostedAvatarPrefixes collects selfOrigin /blob and configured storage hosts", () => {
    const prefixes = extractHostedAvatarPrefixes(
      {
        sections: {
          storage: {
            s3AccessHost: "https://blobs.asrv.fun/",
          },
        },
      },
      "https://blog.example.com/",
    );
    expect(prefixes).toEqual(["https://blog.example.com/blob", "https://blobs.asrv.fun/"]);
  });

  test("isExternalAvatarUrl returns false for empty, relative /blob, selfOrigin /blob, and configured hosted prefixes", () => {
    const prefixes = extractHostedAvatarPrefixes(
      {
        sections: {
          storage: {
            s3AccessHost: "https://blobs.asrv.fun/",
          },
        },
      },
      "https://blog.example.com",
    );

    expect(isExternalAvatarUrl("", prefixes)).toBe(false);
    expect(isExternalAvatarUrl("   ", prefixes)).toBe(false);
    expect(isExternalAvatarUrl("/blob/uploads/2026/12/abc.webp", prefixes)).toBe(false);
    expect(isExternalAvatarUrl("/avatar.png", prefixes)).toBe(false);
    expect(
      isExternalAvatarUrl("https://blog.example.com/blob/uploads/2026/12/abc.webp", prefixes),
    ).toBe(false);
    expect(
      isExternalAvatarUrl("HTTPS://BLOG.EXAMPLE.COM/blob/uploads/2026/12/abc.webp", prefixes),
    ).toBe(false);
    expect(isExternalAvatarUrl("https://blobs.asrv.fun/uploads/2026/12/abc.webp", prefixes)).toBe(
      false,
    );
    expect(
      isExternalAvatarUrl("HTTPS://BLOBS.ASRV.FUN/uploads/2026/12/abc.webp", ["blobs.asrv.fun/"]),
    ).toBe(false);
    expect(
      isExternalAvatarUrl("https://cdn.example.com/media/uploads/a.webp", [
        "https://cdn.example.com/media/",
      ]),
    ).toBe(false);
    expect(isExternalAvatarUrl("data:image/png;base64,AAA", prefixes)).toBe(false);
  });

  test("isExternalAvatarUrl returns true for genuine third-party http(s) URLs", () => {
    const prefixes = extractHostedAvatarPrefixes(
      {
        sections: {
          storage: {
            s3AccessHost: "https://blobs.asrv.fun",
          },
        },
      },
      "https://blog.example.com",
    );

    expect(isExternalAvatarUrl("https://other.site/avatar.png", prefixes)).toBe(true);
    expect(isExternalAvatarUrl("http://other.site/avatar.png", prefixes)).toBe(true);
    // Same site origin but outside /blob/ is still an external asset unless hosted on s3AccessHost
    expect(isExternalAvatarUrl("https://blog.example.com/assets/avatar.png", prefixes)).toBe(true);
    // Domain suffix spoofing must not be treated as hosted
    expect(isExternalAvatarUrl("https://blobs.asrv.fun.evil.com/avatar.png", prefixes)).toBe(true);
    // Subpath prefix boundary must not match sibling path
    expect(
      isExternalAvatarUrl("https://cdn.example.com/media-other/a.webp", [
        "https://cdn.example.com/media/",
      ]),
    ).toBe(true);
  });

  test("isAlreadyLocalAvatarUrl matches server-side normalized selfOrigin and s3AccessHost", () => {
    expect(isAlreadyLocalAvatarUrl("", "https://blog.example.com", "")).toBe(true);
    expect(isAlreadyLocalAvatarUrl("/blob/uploads/a.webp", "https://blog.example.com", "")).toBe(
      true,
    );
    expect(isAlreadyLocalAvatarUrl("/avatar.png", "https://blog.example.com", "")).toBe(true);
    expect(isAlreadyLocalAvatarUrl("//evil.com/a.png", "https://blog.example.com", "")).toBe(false);
    expect(
      isAlreadyLocalAvatarUrl(
        "HTTPS://BLOG.EXAMPLE.COM/blob/uploads/a.webp",
        "https://blog.example.com/",
        "",
      ),
    ).toBe(true);
    expect(
      isAlreadyLocalAvatarUrl(
        "HTTPS://BLOBS.ASRV.FUN/uploads/2026/12/abc.webp",
        "https://blog.example.com",
        "blobs.asrv.fun/",
      ),
    ).toBe(true);
    expect(
      isAlreadyLocalAvatarUrl(
        "https://other.site/avatar.png",
        "https://blog.example.com",
        "https://blobs.asrv.fun/",
      ),
    ).toBe(false);
    expect(
      isAlreadyLocalAvatarUrl(
        "https://blobs.asrv.fun.evil.com/avatar.png",
        "https://blog.example.com",
        "https://blobs.asrv.fun",
      ),
    ).toBe(false);
  });

  test("friend schemas enforce http:// or https:// siteUrl and rssUrl", () => {
    const base = { name: "Demo", avatarUrl: "https://cdn.example/a.png" };
    expect(
      v.safeParse(ApplyFriendSchema, { ...base, siteUrl: "https://rin.example" }).success,
    ).toBe(true);
    expect(v.safeParse(ApplyFriendSchema, { ...base, siteUrl: "http://rin.example" }).success).toBe(
      true,
    );
    expect(
      v.safeParse(ApplyFriendSchema, { ...base, siteUrl: "javascript:alert(1)" }).success,
    ).toBe(false);
    expect(
      v.safeParse(ApplyFriendSchema, { ...base, siteUrl: "data:text/html,<script>" }).success,
    ).toBe(false);
    expect(v.safeParse(ApplyFriendSchema, { ...base, siteUrl: "ftp://rin.example" }).success).toBe(
      false,
    );
    expect(
      v.safeParse(ApplyFriendSchema, {
        ...base,
        siteUrl: "https://rin.example",
        rssUrl: "javascript:void(0)",
      }).success,
    ).toBe(false);
    expect(
      v.safeParse(AdminFriendSchema, { ...base, siteUrl: "javascript:alert(1)" }).success,
    ).toBe(false);
    expect(v.safeParse(UpdateFriendSchema, { siteUrl: "javascript:alert(1)" }).success).toBe(false);
    expect(v.safeParse(UpdateFriendSchema, { siteUrl: "https://rin.example" }).success).toBe(true);
  });

  test("avatar URL inputs allow root-relative paths without native HTML5 url validation rejection", () => {
    const avatarUploadSrc = readFileSync(
      resolve(import.meta.dir, "../island/friend-avatar-upload.ts"),
      "utf8",
    );
    expect(avatarUploadSrc).toContain('type: "text"');
    expect(avatarUploadSrc).toContain('inputmode: "url"');
    expect(avatarUploadSrc).not.toContain('type: "url"');

    const editorDialogSrc = readFileSync(
      resolve(import.meta.dir, "../admin/FriendEditorDialog.vue"),
      "utf8",
    );
    expect(editorDialogSrc).toContain("<form novalidate");

    const avatarField = friendsLinksResourceSpec.form?.fields.find((f) => f.key === "avatar_url");
    expect(avatarField?.type).toBe("string");
  });
});
