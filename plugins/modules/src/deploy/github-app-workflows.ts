import type { PluginDeployRunDTO, PluginDeployWorkflowOptionDTO } from "@openrin/contracts";
import { AppError } from "@openrin/server/errors";
import { ghRequest } from "./github-app-api.ts";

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
