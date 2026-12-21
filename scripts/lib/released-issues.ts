/// <reference types="bun" />

import { pickPreviousReleaseTag } from "./release-notes-tag.ts";

export const RELEASED_LABEL = "released";
export const STALE_RELEASE_LABELS = ["fixed-in-main", "fixed-in-release"] as const;

const STABLE_RELEASE_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const REVERT_SUBJECT_RE = /^revert\s+"/i;
const CLOSING_ISSUE_RE =
  /(?<![\w/-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?::\s*|\s+)#([1-9]\d*)\b/gi;

export interface ReleaseCommitRange {
  readonly prevTag: string | null;
  readonly gitLogArgs: string[];
}

export interface LabelMutations {
  readonly addReleased: boolean;
  readonly removeStale: string[];
}

export function isStableReleaseTag(tag: string): boolean {
  return STABLE_RELEASE_TAG_RE.test(tag.trim());
}

export function extractClosedIssueNumbers(commitMessages: readonly string[]): number[] {
  const issueNums = new Set<number>();
  for (const rawMessage of commitMessages) {
    const message = rawMessage.trim();
    if (!message) continue;
    const firstLine = message.split(/\r?\n/, 1)[0] ?? "";
    if (REVERT_SUBJECT_RE.test(firstLine)) continue;
    for (const match of message.matchAll(CLOSING_ISSUE_RE)) {
      const num = Number(match[1]);
      if (Number.isInteger(num) && num > 0) {
        issueNums.add(num);
      }
    }
  }
  return [...issueNums].sort((a, b) => a - b);
}

export function resolveReleaseCommitRange(
  tags: readonly string[],
  currentTag: string,
): ReleaseCommitRange {
  const prevTag = pickPreviousReleaseTag(tags, currentTag, "release");
  const gitLogArgs = prevTag
    ? ["log", `${prevTag}..HEAD`, "--format=%B%x1e"]
    : ["log", "-n", "50", "HEAD", "--format=%B%x1e"];
  return { prevTag, gitLogArgs };
}

export function computeLabelMutations(existingLabels: readonly string[]): LabelMutations {
  const existingSet = new Set(existingLabels);
  return {
    addReleased: !existingSet.has(RELEASED_LABEL),
    removeStale: STALE_RELEASE_LABELS.filter((label) => existingSet.has(label)),
  };
}

function runGit(args: readonly string[]): string {
  const proc = Bun.spawnSync(["git", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    const stderr = proc.stderr.toString().trim();
    throw new Error(`git ${args.join(" ")} failed: ${stderr || `exit ${proc.exitCode}`}`);
  }
  return proc.stdout.toString();
}

async function githubApi(token: string, path: string, init?: RequestInit): Promise<Response> {
  return fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
  });
}

async function ensureReleasedLabel(token: string, repo: string): Promise<void> {
  const labelPath = `/repos/${repo}/labels/${encodeURIComponent(RELEASED_LABEL)}`;
  const checkRes = await githubApi(token, labelPath);
  if (checkRes.status === 404) {
    const createRes = await githubApi(token, `/repos/${repo}/labels`, {
      method: "POST",
      body: JSON.stringify({
        name: RELEASED_LABEL,
        color: "0e8a16",
        description: "Fix included in a stable release",
      }),
    });
    if (!createRes.ok && createRes.status !== 422) {
      throw new Error(`Failed to create label ${RELEASED_LABEL}: ${createRes.status}`);
    }
    return;
  }
  if (!checkRes.ok) {
    throw new Error(`Failed to check label ${RELEASED_LABEL}: ${checkRes.status}`);
  }
}

async function labelIssue(token: string, repo: string, issueNum: number): Promise<void> {
  const issueRes = await githubApi(token, `/repos/${repo}/issues/${issueNum}`);
  if (issueRes.status === 404) {
    console.log(`Skipping #${issueNum}: not found.`);
    return;
  }
  if (!issueRes.ok) {
    throw new Error(`Failed to fetch issue #${issueNum}: ${issueRes.status}`);
  }
  const issue = (await issueRes.json()) as {
    number: number;
    pull_request?: unknown;
    labels: Array<{ name: string }>;
  };
  if (issue.pull_request) {
    console.log(`Skipping #${issueNum}: pull request, not an issue.`);
    return;
  }

  const { addReleased, removeStale } = computeLabelMutations(issue.labels.map((l) => l.name));
  if (!addReleased && removeStale.length === 0) {
    console.log(`No label changes needed for #${issueNum}.`);
    return;
  }

  if (addReleased) {
    const addRes = await githubApi(token, `/repos/${repo}/issues/${issueNum}/labels`, {
      method: "POST",
      body: JSON.stringify({ labels: [RELEASED_LABEL] }),
    });
    if (!addRes.ok) {
      throw new Error(`Failed to add label ${RELEASED_LABEL} to #${issueNum}: ${addRes.status}`);
    }
  }

  for (const stale of removeStale) {
    const delRes = await githubApi(
      token,
      `/repos/${repo}/issues/${issueNum}/labels/${encodeURIComponent(stale)}`,
      { method: "DELETE" },
    );
    if (!delRes.ok && delRes.status !== 404) {
      throw new Error(`Failed to remove label ${stale} from #${issueNum}: ${delRes.status}`);
    }
  }

  const actions: string[] = [];
  if (addReleased) actions.push(`added ${RELEASED_LABEL}`);
  if (removeStale.length > 0) actions.push(`removed ${removeStale.join(", ")}`);
  console.log(`Updated #${issueNum}: ${actions.join("; ")}.`);
}

async function main(): Promise<void> {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: standalone GitHub Actions script, not a Turbo task
  const tag = process.env.TAG?.trim() ?? "";
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: standalone GitHub Actions script, not a Turbo task
  const repo = process.env.REPO?.trim() ?? "";
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: standalone GitHub Actions script, not a Turbo task
  const token = process.env.GH_TOKEN?.trim() ?? "";
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: standalone GitHub Actions script, not a Turbo task
  const dryRun = process.env.DRY_RUN === "true";

  if (!tag) {
    throw new Error("Missing required TAG environment variable.");
  }
  if (!isStableReleaseTag(tag)) {
    console.log(`Skipping tag ${tag}: only stable release tags (vX.Y.Z) silently label issues.`);
    return;
  }

  const tags = runGit(["tag", "--list", "v*"]).split(/\r?\n/);
  const { prevTag, gitLogArgs } = resolveReleaseCommitRange(tags, tag);
  if (prevTag) {
    runGit(["rev-parse", "-q", "--verify", `refs/tags/${prevTag}`]);
  }

  const messages = runGit(gitLogArgs).split("\x1e");
  const issueNums = extractClosedIssueNumbers(messages);
  if (issueNums.length === 0) {
    console.log(
      `No closing issue references found for ${tag} (previous stable tag: ${prevTag ?? "none"}).`,
    );
    return;
  }

  if (dryRun) {
    console.log(
      `Dry run for ${tag} (previous stable tag: ${prevTag ?? "none"}): would silently label issues ${issueNums.map((n) => `#${n}`).join(", ")}.`,
    );
    return;
  }

  if (!repo || !token) {
    throw new Error("Missing required REPO or GH_TOKEN environment variable.");
  }

  await ensureReleasedLabel(token, repo);
  for (const num of issueNums) {
    await labelIssue(token, repo, num);
  }
}

if (import.meta.main) {
  await main();
}
