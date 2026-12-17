import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  AdminSettingsResponse,
  AuthTokenResponse,
  PluginDeployStatusDTO,
  SiteBootstrapResponse,
  ThemeMetadata,
} from "@openrin/contracts";
import {
  signGitHubAppJwt,
  wrapPkcs1ToPkcs8,
} from "../../../../plugins/modules/src/deploy/github-app.ts";
import { createApiApp, type RinEnv } from "../index.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

function toPem(der: Uint8Array, label: string): string {
  let bin = "";
  for (let i = 0; i < der.length; i++) {
    bin += String.fromCharCode(der[i]!);
  }
  const b64 = btoa(bin).replace(/(.{64})/g, "$1\n");
  return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----`;
}

function base64UrlDecode(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function generateTestRsaKeypair() {
  const keyPair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;

  const pkcs8Der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", keyPair.privateKey));
  // Standard PKCS#8 RSA wrapper header is 26 bytes when total length is 2-byte DER (RSA-2048)
  const pkcs1Der = pkcs8Der.slice(26);
  const pkcs1Pem = toPem(pkcs1Der, "RSA PRIVATE KEY");
  return { keyPair, pkcs1Der, pkcs8Der, pkcs1Pem };
}

async function bootstrapTestApp() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const migrations = [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0003_analytics_timeseries.sql",
  ];
  for (const file of migrations) {
    sqlite.exec(
      readFileSync(
        resolve(import.meta.dir, `../../../../node_modules/@openrin/db/migrations/${file}`),
        "utf8",
      ),
    );
  }

  const env: RinEnv = { DB: createSqliteD1Mock(sqlite) };
  const api = createApiApp({ plugins: TEST_BUILTIN_PLUGINS, themes: [] });

  const req = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://rin.example${path}`, init), env);

  const setupRes = await req("/v1/setup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      username: "admin",
      password: "supersecretpassword123",
      siteName: "Rin Test",
      defaultLocale: "en",
      mode: "token",
    }),
  });
  expect(setupRes.status).toBe(201);
  const setupBody = (await setupRes.json()) as AuthTokenResponse;
  const authHeader = { authorization: `Bearer ${setupBody.accessToken!}` };

  return { req, authHeader, sqlite, env };
}

describe("GitHub App & Actions plugin deploy", () => {
  test("wrapPkcs1ToPkcs8 + signGitHubAppJwt produces valid RS256 JWT", async () => {
    const { keyPair, pkcs1Der, pkcs8Der, pkcs1Pem } = await generateTestRsaKeypair();
    const rewrapped = wrapPkcs1ToPkcs8(pkcs1Der);
    expect(rewrapped).toEqual(pkcs8Der);

    const jwt = await signGitHubAppJwt(123456, pkcs1Pem);
    const parts = jwt.split(".");
    expect(parts.length).toBe(3);

    const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0]!))) as {
      alg: string;
      typ: string;
    };
    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1]!))) as {
      iss: string;
      iat: number;
      exp: number;
    };
    expect(header).toEqual({ alg: "RS256", typ: "JWT" });
    expect(payload.iss).toBe("123456");
    expect(payload.exp).toBeGreaterThan(payload.iat);

    const verified = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      keyPair.publicKey,
      base64UrlDecode(parts[2]!),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    expect(verified).toBe(true);
  });

  test("full GitHub App manifest, install, repo save (no auto-deploy), and manual deploy lifecycle", async () => {
    const { pkcs1Pem } = await generateTestRsaKeypair();
    const { req, authHeader } = await bootstrapTestApp();

    const ghCalls: Array<{ method: string; url: string; body?: unknown }> = [];
    let remoteRinPlugins: string | null = null;
    const originalFetch = globalThis.fetch;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      let parsedBody: unknown;
      if (typeof init?.body === "string") {
        try {
          parsedBody = JSON.parse(init.body);
        } catch {
          parsedBody = init.body;
        }
      }
      ghCalls.push({ method, url, body: parsedBody });

      if (url === "https://api.github.com/app-manifests/gh_code/conversions" && method === "POST") {
        return Response.json({
          id: 98765,
          slug: "rin-plugins-test",
          name: "Rin Plugins Test",
          html_url: "https://github.com/apps/rin-plugins-test",
          pem: pkcs1Pem,
        });
      }
      if (url === "https://api.github.com/app/installations?per_page=20" && method === "GET") {
        return Response.json([
          {
            id: 42,
            account: { login: "openRin", type: "Organization" },
          },
        ]);
      }
      if (url === "https://api.github.com/app/installations/42" && method === "GET") {
        return Response.json({
          id: 42,
          account: { login: "openRin", type: "Organization" },
        });
      }
      if (
        url === "https://api.github.com/app/installations/42/access_tokens" &&
        method === "POST"
      ) {
        return Response.json({ token: "ghs_install_token_123" }, { status: 201 });
      }
      if (
        url === "https://api.github.com/installation/repositories?per_page=100" &&
        method === "GET"
      ) {
        return Response.json({
          repositories: [
            { full_name: "openRin/rin", default_branch: "main" },
            { full_name: "openRin/docs", default_branch: "main" },
          ],
        });
      }
      if (
        url === "https://api.github.com/repos/openRin/rin/branches?per_page=100" &&
        method === "GET"
      ) {
        return Response.json([{ name: "main" }, { name: "next" }]);
      }
      if (
        url === "https://api.github.com/repos/openRin/rin/actions/workflows?per_page=50" &&
        method === "GET"
      ) {
        return Response.json({
          workflows: [
            { id: 1, name: "CI", path: ".github/workflows/ci.yml", state: "active" },
            {
              id: 2,
              name: "Deploy Next",
              path: ".github/workflows/deploy-next.yml",
              state: "active",
            },
          ],
        });
      }
      if (
        url === "https://api.github.com/repos/openRin/rin/actions/variables/RIN_PLUGINS" &&
        method === "GET"
      ) {
        if (remoteRinPlugins === null) {
          return new Response(null, { status: 404 });
        }
        return Response.json({ name: "RIN_PLUGINS", value: remoteRinPlugins });
      }
      if (
        url === "https://api.github.com/repos/openRin/rin/actions/variables/RIN_PLUGINS" &&
        method === "PATCH"
      ) {
        if (remoteRinPlugins === null) {
          return new Response(null, { status: 404 });
        }
        remoteRinPlugins = String((parsedBody as { value?: string } | undefined)?.value ?? "");
        return new Response(null, { status: 204 });
      }
      if (
        url === "https://api.github.com/repos/openRin/rin/actions/variables" &&
        method === "POST"
      ) {
        remoteRinPlugins = String((parsedBody as { value?: string } | undefined)?.value ?? "");
        return new Response(null, { status: 201 });
      }
      if (
        url === "https://api.github.com/repos/openRin/rin/actions/variables/RIN_PLUGINS" &&
        method === "DELETE"
      ) {
        remoteRinPlugins = null;
        return new Response(null, { status: 204 });
      }
      if (
        url ===
          "https://api.github.com/repos/openRin/rin/actions/workflows/deploy-next.yml/dispatches" &&
        method === "POST"
      ) {
        const ref = (parsedBody as { ref?: string } | undefined)?.ref;
        if (ref === "main") {
          return Response.json(
            { message: "Workflow does not have 'workflow_dispatch' trigger" },
            { status: 422 },
          );
        }
        return new Response(null, { status: 204 });
      }
      if (
        url ===
          "https://api.github.com/repos/openRin/rin/actions/workflows/deploy-next.yml/runs?per_page=1" &&
        method === "GET"
      ) {
        return Response.json({
          workflow_runs: [
            {
              id: 55501,
              status: "queued",
              conclusion: null,
              html_url: "https://github.com/openRin/rin/actions/runs/55501",
              created_at: "2026-12-15T18:30:00Z",
              updated_at: "2026-12-15T18:30:00Z",
            },
          ],
        });
      }
      return new Response(`Unexpected fetch: ${method} ${url}`, { status: 500 });
    }) as typeof fetch;

    try {
      // 1. Create GitHub App manifest
      const manifestRes = await req("/v1/admin/plugins/github-app/manifest", {
        method: "POST",
        headers: { ...authHeader, "content-type": "application/json" },
        body: JSON.stringify({ appName: "Rin Plugins Test" }),
      });
      expect(manifestRes.status).toBe(200);
      const manifestData = (await manifestRes.json()) as {
        state: string;
        actionUrl: string;
        manifestJson: string;
      };
      expect(manifestData.actionUrl).toContain("https://github.com/settings/apps/new?state=");
      const parsedManifest = JSON.parse(manifestData.manifestJson) as {
        url: string;
        hook_attributes: { url: string; active: boolean };
        default_permissions: Record<string, string>;
      };
      expect(parsedManifest.url).toBe("https://rin.example");
      expect(parsedManifest.hook_attributes).toEqual({
        url: "https://rin.example/api/v1/health",
        active: false,
      });
      expect(parsedManifest.default_permissions.actions_variables).toBe("write");
      const setCookieHeader = manifestRes.headers.get("set-cookie") ?? "";
      const stateCookie = setCookieHeader.split(";")[0]!;
      expect(stateCookie).toContain("rin_gh_app_state=");

      // 2. Manifest callback
      const cbRes = await req(
        `/v1/admin/plugins/github-app/callback?code=gh_code&state=${encodeURIComponent(manifestData.state)}`,
        {
          headers: { ...authHeader, cookie: stateCookie },
        },
      );
      expect(cbRes.status).toBe(302);
      expect(cbRes.headers.get("location")).toBe(
        "https://rin.example/admin/modules?gh_app=created",
      );

      // 3. Verify privateKeyPem is not leaked in status or public site settings
      const statusRes = await req("/v1/admin/plugins/status", { headers: authHeader });
      expect(statusRes.status).toBe(200);
      const status1 = (await statusRes.json()) as PluginDeployStatusDTO;
      expect(status1.app?.id).toBe(98765);
      expect("privateKeyPem" in (status1.app ?? {})).toBe(false);

      const siteRes = await req("/v1/site");
      expect(siteRes.status).toBe(200);
      const siteJson = (await siteRes.json()) as Record<string, unknown>;
      expect(JSON.stringify(siteJson)).not.toContain("privateKeyPem");
      expect(JSON.stringify(siteJson)).not.toContain("plugins.github_app");

      // 3b. Saving repos before installation is rejected (must install GitHub App first)
      const prematureReposRes = await req("/v1/admin/plugins/repos", {
        method: "PUT",
        headers: { ...authHeader, "content-type": "application/json" },
        body: JSON.stringify({ plugins: ["openRin/theme-shiue#main"] }),
      });
      expect(prematureReposRes.status).toBe(400);

      // 4. Install callback auto-detects repo & deploy-next.yml
      const installCbRes = await req(
        "/v1/admin/plugins/github-app/install-callback?installation_id=42",
        { headers: authHeader },
      );
      expect(installCbRes.status).toBe(302);
      expect(installCbRes.headers.get("location")).toBe(
        "https://rin.example/admin/modules?gh_app=installed",
      );

      const statusAfterInstall = (await (
        await req("/v1/admin/plugins/status", { headers: authHeader })
      ).json()) as PluginDeployStatusDTO;
      expect(statusAfterInstall.installation?.id).toBe(42);
      expect(statusAfterInstall.installation?.repoFullName).toBe("openRin/rin");
      expect(statusAfterInstall.installation?.defaultBranch).toBe("next");
      expect(statusAfterInstall.installation?.workflowFile).toBe("deploy-next.yml");

      // 5. Save plugin repos -> syncs directly to GitHub RIN_PLUGINS variable without dispatching workflow
      const saveReposRes = await req("/v1/admin/plugins/repos", {
        method: "PUT",
        headers: { ...authHeader, "content-type": "application/json" },
        body: JSON.stringify({
          plugins: [
            "https://github.com/openRin/theme-shiue.git#main",
            "openRin/plugin-foo",
            "builtin:db-migrator",
          ],
        }),
      });
      expect(saveReposRes.status).toBe(200);
      const statusAfterSave = (await saveReposRes.json()) as PluginDeployStatusDTO;
      expect(statusAfterSave.plugins).toEqual([
        "openRin/theme-shiue#main",
        "openRin/plugin-foo",
        "builtin:db-migrator",
      ]);
      expect(statusAfterSave.hasPendingChanges).toBe(true);
      expect(ghCalls.some((c) => c.url.includes("/dispatches"))).toBe(false);

      const varCreateCall = ghCalls.find(
        (c) => c.method === "POST" && c.url.endsWith("/actions/variables"),
      );
      expect(varCreateCall?.body).toEqual({
        name: "RIN_PLUGINS",
        value: "openRin/theme-shiue#main\nopenRin/plugin-foo\nbuiltin:db-migrator",
      });

      // 5b. GET /status reads live RIN_PLUGINS from GitHub (including out-of-band edits on GitHub)
      remoteRinPlugins =
        "openRin/theme-shiue#main\nopenRin/plugin-mailbox#main\nbuiltin:db-migrator";
      const liveStatusRes = await req("/v1/admin/plugins/status", { headers: authHeader });
      expect(liveStatusRes.status).toBe(200);
      expect(liveStatusRes.headers.get("cache-control")).toBe("no-store");
      const liveStatus = (await liveStatusRes.json()) as PluginDeployStatusDTO;
      expect(liveStatus.plugins).toEqual([
        "openRin/theme-shiue#main",
        "openRin/plugin-mailbox#main",
        "builtin:db-migrator",
      ]);

      // 6. Explicit manual deploy -> dispatches workflow and clears hasPendingChanges
      const deployRes = await req("/v1/admin/plugins/deploy", {
        method: "POST",
        headers: authHeader,
      });
      expect(deployRes.status).toBe(200);
      const statusAfterDeploy = (await deployRes.json()) as PluginDeployStatusDTO;
      expect(statusAfterDeploy.hasPendingChanges).toBe(false);
      expect(statusAfterDeploy.lastDeploy?.id).toBe(55501);
      expect(statusAfterDeploy.lastDeploy?.status).toBe("queued");

      const dispatchCall = ghCalls.find((c) => c.url.includes("/dispatches"));
      expect(dispatchCall?.body).toEqual({ ref: "next" });

      // 7. Clearing plugins -> deletes RIN_PLUGINS variable immediately
      const clearRes = await req("/v1/admin/plugins/repos", {
        method: "PUT",
        headers: { ...authHeader, "content-type": "application/json" },
        body: JSON.stringify({ plugins: [] }),
      });
      expect(clearRes.status).toBe(200);
      const varDeleteCall = ghCalls.find(
        (c) => c.method === "DELETE" && c.url.endsWith("/actions/variables/RIN_PLUGINS"),
      );
      expect(varDeleteCall).toBeDefined();
      expect(remoteRinPlugins).toBeNull();

      // 7b. PATCH /target to main -> returns availableBranches and surfaces 422 dispatchBranchError
      const targetRes = await req("/v1/admin/plugins/target", {
        method: "PATCH",
        headers: { ...authHeader, "content-type": "application/json" },
        body: JSON.stringify({
          repoFullName: "openRin/rin",
          defaultBranch: "main",
          workflowFile: "deploy-next.yml",
        }),
      });
      expect(targetRes.status).toBe(200);
      const targetStatus = (await targetRes.json()) as PluginDeployStatusDTO;
      expect(targetStatus.installation?.defaultBranch).toBe("main");
      expect(targetStatus.availableBranches).toEqual(["main", "next"]);

      const badBranchDeployRes = await req("/v1/admin/plugins/deploy", {
        method: "POST",
        headers: authHeader,
      });
      expect(badBranchDeployRes.status).toBe(422);
      const badBranchErr = (await badBranchDeployRes.json()) as {
        error: { messageKey?: string };
      };
      expect(badBranchErr.error.messageKey).toBe("plugins.dispatchBranchError");

      // 8. Disconnect GitHub App
      const disconnectRes = await req("/v1/admin/plugins/github-app", {
        method: "DELETE",
        headers: authHeader,
      });
      expect(disconnectRes.status).toBe(200);
      const statusDisconnected = (await disconnectRes.json()) as PluginDeployStatusDTO;
      expect(statusDisconnected.app).toBeNull();
      expect(statusDisconnected.installation).toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("ETag changes when bundled themes change without a D1 cacheEpoch bump", async () => {
    const { authHeader, env } = await bootstrapTestApp();
    const classic: ThemeMetadata = {
      id: "classic",
      name: "Classic",
      version: "1.0.0",
      description: "Classic",
      settingsSchema: [],
    };
    const shiue: ThemeMetadata = {
      id: "shiue",
      name: "Shiue",
      version: "1.0.0",
      description: "Shiue",
      settingsSchema: [],
    };

    const appBefore = createApiApp({ plugins: TEST_BUILTIN_PLUGINS, themes: [classic] });
    const appAfter = createApiApp({ plugins: TEST_BUILTIN_PLUGINS, themes: [classic, shiue] });

    const adminBefore = await appBefore.fetch(
      new Request("https://rin.example/v1/admin/settings", { headers: authHeader }),
      env,
    );
    expect(adminBefore.status).toBe(200);
    const oldAdminEtag = adminBefore.headers.get("etag")!;
    expect(oldAdminEtag).toContain("classic@1.0.0");

    const adminAfter = await appAfter.fetch(
      new Request("https://rin.example/v1/admin/settings", {
        headers: { ...authHeader, "If-None-Match": oldAdminEtag },
      }),
      env,
    );
    expect(adminAfter.status).toBe(200);
    const adminBody = (await adminAfter.json()) as AdminSettingsResponse;
    expect(adminBody.themes.map((t) => t.id)).toEqual(["classic", "shiue"]);

    const siteBefore = await appBefore.fetch(new Request("https://rin.example/v1/site"), env);
    expect(siteBefore.status).toBe(200);
    const oldSiteEtag = siteBefore.headers.get("etag")!;

    const siteAfter = await appAfter.fetch(
      new Request("https://rin.example/v1/site", {
        headers: { "If-None-Match": oldSiteEtag },
      }),
      env,
    );
    expect(siteAfter.status).toBe(200);
    const siteBody = (await siteAfter.json()) as SiteBootstrapResponse;
    expect(siteBody.themes.map((t) => t.id)).toEqual(["classic", "shiue"]);
  });
});
