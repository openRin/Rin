export function isBuiltinPluginSpec(spec: string): boolean {
  return spec.trim().toLowerCase().startsWith("builtin:");
}

export function splitRepoSpec(spec: string): { repo: string; ref: string | null } {
  if (isBuiltinPluginSpec(spec)) {
    return { repo: spec.trim(), ref: null };
  }
  const idx = spec.indexOf("#");
  if (idx === -1) return { repo: spec, ref: null };
  return { repo: spec.slice(0, idx), ref: spec.slice(idx + 1) || null };
}

export function buildRepoGitHubUrl(spec: string): string {
  if (isBuiltinPluginSpec(spec)) return "https://github.com/openRin/Rin";
  const { repo, ref } = splitRepoSpec(spec);
  const parts = repo.split("/").filter(Boolean);
  const owner = parts[0] ?? "";
  const name = parts[1] ?? "";
  const subpath = parts.slice(2).join("/");
  if (!owner || !name) return "https://github.com";
  const base = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  if (!ref && !subpath) return base;
  const branch = encodeURIComponent(ref || "HEAD");
  return subpath ? `${base}/tree/${branch}/${subpath}` : `${base}/tree/${branch}`;
}

export function submitManifestForm(actionUrl: string, manifestJson: string): void {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = actionUrl;
  const input = document.createElement("input");
  input.type = "hidden";
  input.name = "manifest";
  input.value = manifestJson;
  form.appendChild(input);
  document.body.appendChild(form);
  form.submit();
}
