import { Buffer } from "node:buffer";
import type {
  PluginDeployRepoOptionDTO,
  PluginDeployRunDTO,
  PluginDeployWorkflowOptionDTO,
} from "@openrin/contracts";
import { AppError } from "./errors.ts";

const GITHUB_API_BASE = "https://api.github.com";
const GITHUB_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const BUILTIN_SPEC_RE = /^builtin:([a-z0-9][a-z0-9-]{1,48})$/i;
const RSA_ALG_ID = new Uint8Array([
  0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
]);
const PKCS8_VERSION = new Uint8Array([0x02, 0x01, 0x00]);

function encodeDerLength(len: number): Uint8Array {
  if (len < 0x80) return new Uint8Array([len]);
  if (len < 0x100) return new Uint8Array([0x81, len]);
  if (len < 0x10000) return new Uint8Array([0x82, (len >> 8) & 0xff, len & 0xff]);
  return new Uint8Array([0x83, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function wrapPkcs1ToPkcs8(pkcs1Der: Uint8Array): Uint8Array {
  const octet = concatBytes(new Uint8Array([0x04]), encodeDerLength(pkcs1Der.length), pkcs1Der);
  const inner = concatBytes(PKCS8_VERSION, RSA_ALG_ID, octet);
  return concatBytes(new Uint8Array([0x30]), encodeDerLength(inner.length), inner);
}

function decodePem(pem: string): { isPkcs1: boolean; der: Uint8Array } {
  const isPkcs1 = pem.includes("BEGIN RSA PRIVATE KEY");
  const base64 = pem
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  return { isPkcs1, der: new Uint8Array(Buffer.from(base64, "base64")) };
}

function base64UrlEncode(input: Uint8Array | string): string {
  const buf =
    typeof input === "string"
      ? Buffer.from(input, "utf8")
      : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  return buf.toString("base64url");
}

export async function signGitHubAppJwt(appId: number, privateKeyPem: string): Promise<string> {
  const { isPkcs1, der } = decodePem(privateKeyPem);
  const pkcs8 = isPkcs1 ? wrapPkcs1ToPkcs8(der) : der;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pkcs8 as BufferSource,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({ iat: now - 60, exp: now + 540, iss: String(appId) }),
  );
  const signingInput = `${header}.${payload}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signingInput)),
  );
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export function buildGitHubAppManifest(opts: {
  origin: string;
  siteName: string;
  appName?: string;
}): Record<string, unknown> {
  const rawName = (opts.appName?.trim() || `Rin Plugins (${opts.siteName || "Blog"})`)
    .replace(/[^a-zA-Z0-9 _-]/g, "")
    .trim();
  const name = (rawName || "Rin Plugins").slice(0, 34);
  const origin = opts.origin.replace(/\/+$/, "");

  return {
    name,
    url: origin,
    redirect_url: `${origin}/api/v1/admin/plugins/github-app/callback`,
    setup_url: `${origin}/api/v1/admin/plugins/github-app/install-callback`,
    setup_on_update: true,
    public: false,
    hook_attributes: {
      url: `${origin}/api/v1/health`,
      active: false,
    },
    default_permissions: {
      actions: "write",
      actions_variables: "write",
      contents: "read",
      metadata: "read",
    },
    default_events: [],
  };
}

export function normalizePluginRepoSpec(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  const builtinMatch = trimmed.match(BUILTIN_SPEC_RE);
  if (builtinMatch?.[1]) {
    return `builtin:${builtinMatch[1].toLowerCase()}`;
  }

  let normalized = trimmed;
  let ref = "";

  if (normalized.startsWith("https://github.com/")) {
    normalized = normalized.slice("https://github.com/".length);
  } else if (normalized.startsWith("http://github.com/")) {
    normalized = normalized.slice("http://github.com/".length);
  } else if (normalized.includes("://")) {
    return null;
  }

  const hashIdx = normalized.indexOf("#");
  if (hashIdx !== -1) {
    ref = normalized.slice(hashIdx + 1).trim();
    normalized = normalized.slice(0, hashIdx);
  } else {
    const atIdx = normalized.indexOf("@");
    if (atIdx !== -1) {
      ref = normalized.slice(atIdx + 1).trim();
      normalized = normalized.slice(0, atIdx);
    }
  }

  const parts = normalized.split("/").filter(Boolean);
  if (parts.length < 2) return null;

  const owner = parts[0]!;
  const rawRepo = parts[1]!.endsWith(".git") ? parts[1]!.slice(0, -4) : parts[1]!;
  if (!GITHUB_SEGMENT_RE.test(owner) || !GITHUB_SEGMENT_RE.test(rawRepo)) return null;
  if (owner === "." || owner === ".." || rawRepo === "." || rawRepo === "..") return null;

  let subpath = "";
  if (parts.length >= 4 && (parts[2] === "tree" || parts[2] === "commit")) {
    if (!ref) ref = parts[3] ?? "";
    subpath = parts.slice(4).join("/");
  } else if (parts.length > 2) {
    subpath = parts.slice(2).join("/");
  }

  if (subpath.split("/").some((seg) => seg === "." || seg === "..")) return null;
  const base = subpath ? `${owner}/${rawRepo}/${subpath}` : `${owner}/${rawRepo}`;
  return ref ? `${base}#${ref}` : base;
}

async function ghRequest<T>(
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    fetchImpl?: typeof fetch;
    allowStatuses?: number[];
  },
): Promise<{ status: number; data: T }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "rin-plugin-deploy",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetchImpl(`${GITHUB_API_BASE}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 204 || res.status === 404 || options.allowStatuses?.includes(res.status)) {
    return { status: res.status, data: undefined as T };
  }
  if (!res.ok) {
    throw new AppError("INTERNAL_ERROR", 502, "plugins.githubApiError", {
      params: { status: res.status },
    });
  }
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : undefined) as T };
}

export interface ManifestConversionResult {
  id: number;
  slug: string;
  name: string;
  htmlUrl: string;
  pem: string;
}

export async function exchangeGitHubAppManifestCode(
  code: string,
  fetchImpl?: typeof fetch,
): Promise<ManifestConversionResult> {
  const res = await ghRequest<{
    id?: number;
    slug?: string;
    name?: string;
    html_url?: string;
    pem?: string;
  }>(`/app-manifests/${encodeURIComponent(code)}/conversions`, {
    method: "POST",
    fetchImpl,
  });

  if (!res.data?.id || !res.data?.slug || !res.data?.pem) {
    throw new AppError("INTERNAL_ERROR", 502, "plugins.manifestExchangeFailed");
  }

  return {
    id: res.data.id,
    slug: res.data.slug,
    name: res.data.name || res.data.slug,
    htmlUrl: res.data.html_url || `https://github.com/apps/${res.data.slug}`,
    pem: res.data.pem,
  };
}

export async function createInstallationAccessToken(
  appId: number,
  privateKeyPem: string,
  installationId: number,
  fetchImpl?: typeof fetch,
): Promise<string> {
  const jwt = await signGitHubAppJwt(appId, privateKeyPem);
  const res = await ghRequest<{ token: string }>(
    `/app/installations/${installationId}/access_tokens`,
    { method: "POST", token: jwt, fetchImpl },
  );
  if (!res.data?.token) {
    throw new AppError("INTERNAL_ERROR", 502, "plugins.githubApiError", {
      params: { status: 502 },
    });
  }
  return res.data.token;
}

export async function listAppInstallations(
  appId: number,
  privateKeyPem: string,
  fetchImpl?: typeof fetch,
): Promise<Array<{ id: number; accountLogin: string; accountAvatarUrl?: string }>> {
  const jwt = await signGitHubAppJwt(appId, privateKeyPem);
  const res = await ghRequest<
    Array<{ id: number; account?: { login?: string; avatar_url?: string } }>
  >("/app/installations?per_page=20", { token: jwt, fetchImpl });
  return (res.data ?? []).map((item) => ({
    id: item.id,
    accountLogin: item.account?.login ?? "unknown",
    accountAvatarUrl: item.account?.avatar_url,
  }));
}

export async function listInstallationRepositories(
  token: string,
  fetchImpl?: typeof fetch,
): Promise<PluginDeployRepoOptionDTO[]> {
  const res = await ghRequest<{
    repositories?: Array<{ full_name: string; default_branch?: string }>;
  }>("/installation/repositories?per_page=100", { token, fetchImpl });
  return (res.data?.repositories ?? []).map((repo) => ({
    fullName: repo.full_name,
    defaultBranch: repo.default_branch || "main",
  }));
}

export async function listRepositoryWorkflows(
  token: string,
  repoFullName: string,
  fetchImpl?: typeof fetch,
): Promise<PluginDeployWorkflowOptionDTO[]> {
  const res = await ghRequest<{
    workflows?: Array<{ path: string; name: string; state?: string }>;
  }>(`/repos/${repoFullName}/actions/workflows?per_page=50`, { token, fetchImpl });

  return (res.data?.workflows ?? [])
    .filter((w) => w.state !== "disabled_manually" && w.path.includes("/"))
    .map((w) => ({
      path: w.path,
      fileName: w.path.split("/").pop() || w.path,
      name: w.name,
    }));
}

export function pickDefaultDeployWorkflow(
  workflows: readonly PluginDeployWorkflowOptionDTO[],
): string {
  const preferred = ["deploy-next.yml", "deploy.yml", "deploy-prod.yml"];
  for (const name of preferred) {
    const hit = workflows.find((w) => w.fileName === name);
    if (hit) return hit.fileName;
  }
  const byName = workflows.find(
    (w) => w.fileName.toLowerCase().includes("deploy") || w.name.toLowerCase().includes("deploy"),
  );
  return byName?.fileName ?? workflows[0]?.fileName ?? "deploy-next.yml";
}

export async function listRepositoryBranches(
  token: string,
  repoFullName: string,
  fetchImpl?: typeof fetch,
): Promise<string[]> {
  const res = await ghRequest<Array<{ name?: string }>>(
    `/repos/${repoFullName}/branches?per_page=100`,
    { token, fetchImpl },
  );
  return (res.data ?? []).map((b) => b.name?.trim() ?? "").filter(Boolean);
}

export function pickDefaultDeployBranch(
  workflowFile: string,
  repoDefaultBranch: string,
  branches: readonly string[],
): string {
  if (workflowFile.toLowerCase().includes("next") && branches.includes("next")) {
    return "next";
  }
  if (repoDefaultBranch) return repoDefaultBranch;
  return branches[0] ?? "main";
}

export function parseRinPluginsVariableValue(raw: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const trimmedLine = line.trim();
    if (!trimmedLine || trimmedLine.startsWith("#")) continue;
    for (const token of trimmedLine.split(/[,;\s]+/)) {
      const cleaned = token.trim();
      if (!cleaned) continue;
      const spec = normalizePluginRepoSpec(cleaned) ?? cleaned;
      if (!seen.has(spec)) {
        seen.add(spec);
        out.push(spec);
      }
    }
  }
  return out;
}

export async function getRinPluginsVariable(
  token: string,
  repoFullName: string,
  fetchImpl?: typeof fetch,
): Promise<string[]> {
  const res = await ghRequest<{ value?: string }>(
    `/repos/${repoFullName}/actions/variables/RIN_PLUGINS`,
    { token, fetchImpl, allowStatuses: [404] },
  );
  if (res.status === 404 || !res.data?.value) return [];
  return parseRinPluginsVariableValue(res.data.value);
}

export async function syncRinPluginsVariable(
  token: string,
  repoFullName: string,
  plugins: readonly string[],
  fetchImpl?: typeof fetch,
): Promise<void> {
  const varPath = `/repos/${repoFullName}/actions/variables/RIN_PLUGINS`;
  if (plugins.length === 0) {
    await ghRequest(varPath, { method: "DELETE", token, fetchImpl });
    return;
  }

  const value = plugins.join("\n");
  const patched = await ghRequest(varPath, {
    method: "PATCH",
    token,
    body: { name: "RIN_PLUGINS", value },
    fetchImpl,
  });
  if (patched.status === 404) {
    await ghRequest(`/repos/${repoFullName}/actions/variables`, {
      method: "POST",
      token,
      body: { name: "RIN_PLUGINS", value },
      fetchImpl,
    });
  }
}

export async function triggerWorkflowDispatch(
  token: string,
  repoFullName: string,
  workflowFile: string,
  ref: string,
  fetchImpl?: typeof fetch,
): Promise<void> {
  const res = await ghRequest(
    `/repos/${repoFullName}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`,
    { method: "POST", token, body: { ref }, fetchImpl, allowStatuses: [422] },
  );
  if (res.status === 422) {
    throw new AppError("BAD_REQUEST", 422, "plugins.dispatchBranchError", {
      params: { branch: ref, workflow: workflowFile },
    });
  }
  if (res.status === 404) {
    throw new AppError("INTERNAL_ERROR", 502, "plugins.deployFailed");
  }
}

export async function getLatestWorkflowRun(
  token: string,
  repoFullName: string,
  workflowFile: string,
  ref: string,
  fetchImpl?: typeof fetch,
): Promise<PluginDeployRunDTO | null> {
  const res = await ghRequest<{
    workflow_runs?: Array<{
      id: number;
      status?: string;
      conclusion?: string | null;
      html_url?: string;
      created_at?: string;
    }>;
  }>(
    `/repos/${repoFullName}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?per_page=1`,
    { token, fetchImpl },
  );

  const run = res.data?.workflow_runs?.[0];
  if (!run) return null;
  return {
    id: run.id,
    status: run.status,
    conclusion: run.conclusion ?? null,
    htmlUrl: run.html_url,
    triggeredAt: run.created_at ?? new Date().toISOString(),
    workflowFile,
    ref,
  };
}
