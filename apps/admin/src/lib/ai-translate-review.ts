import type { SupportedLocale } from "@openrin/contracts";
import { joinMarkdownBlocks, splitMarkdownBlocks } from "@openrin/markdown/edge";

export interface ExistingTargetContent {
  title?: string;
  summary?: string;
  aiSummary?: string;
  contentMd: string;
}

export interface TranslateApplyPayload {
  locale: SupportedLocale;
  title?: string;
  summary?: string;
  aiSummary?: string;
  contentMd: string;
}

export interface ReviewItem {
  locale: SupportedLocale;
  mode: "full" | "blocks";
  existing: ExistingTargetContent;
  proposedTitle: string;
  proposedSummary: string;
  proposedAiSummary: string;
  acceptTitle: boolean;
  acceptSummary: boolean;
  acceptAiSummary: boolean;
  blocks: Array<{
    targetIndex: number;
    originalText: string;
    proposedText: string;
    accepted: boolean;
  }>;
}

export function buildReviewItem(
  locale: SupportedLocale,
  mode: "full" | "blocks",
  existing: ExistingTargetContent,
  res: {
    title?: string;
    summary?: string;
    aiSummary?: string;
    contentMd?: string;
    blocks?: string[];
  },
  pickedIndices: number[],
): ReviewItem {
  const existingBlocks = splitMarkdownBlocks(existing.contentMd);
  if (mode === "blocks" && res.blocks) {
    const blocks = res.blocks.map((proposedText, idx) => {
      const targetIndex = pickedIndices[idx] ?? existingBlocks.length + idx;
      return {
        targetIndex,
        originalText: existingBlocks[targetIndex] ?? "",
        proposedText,
        accepted: true,
      };
    });
    return {
      locale,
      mode: "blocks",
      existing,
      proposedTitle: existing.title ?? "",
      proposedSummary: existing.summary ?? "",
      proposedAiSummary: existing.aiSummary ?? "",
      acceptTitle: false,
      acceptSummary: false,
      acceptAiSummary: false,
      blocks,
    };
  }

  const proposedBlocks = splitMarkdownBlocks(res.contentMd ?? "");
  const count = Math.max(existingBlocks.length, proposedBlocks.length);
  const blocks: ReviewItem["blocks"] = [];
  for (let i = 0; i < count; i += 1) {
    const orig = existingBlocks[i] ?? "";
    const prop = proposedBlocks[i] ?? "";
    if (orig !== prop) {
      blocks.push({
        targetIndex: i,
        originalText: orig,
        proposedText: prop,
        accepted: true,
      });
    }
  }
  const proposedTitle = res.title ?? existing.title ?? "";
  const proposedSummary = res.summary ?? existing.summary ?? "";
  const proposedAiSummary = res.aiSummary ?? existing.aiSummary ?? "";

  return {
    locale,
    mode: "full",
    existing,
    proposedTitle,
    proposedSummary,
    proposedAiSummary,
    acceptTitle: Boolean(proposedTitle && proposedTitle !== (existing.title ?? "")),
    acceptSummary: Boolean(proposedSummary && proposedSummary !== (existing.summary ?? "")),
    acceptAiSummary: Boolean(proposedAiSummary && proposedAiSummary !== (existing.aiSummary ?? "")),
    blocks,
  };
}

export function buildApplyPayload(item: ReviewItem): TranslateApplyPayload {
  const mergedBlocks = splitMarkdownBlocks(item.existing.contentMd);
  if (item.mode === "blocks") {
    for (const blk of item.blocks) {
      if (!blk.accepted) continue;
      if (blk.targetIndex < mergedBlocks.length) {
        mergedBlocks[blk.targetIndex] = blk.proposedText;
      } else {
        mergedBlocks.push(blk.proposedText);
      }
    }
  } else {
    const nextBlocks: string[] = [];
    const changedByIndex = new Map(item.blocks.map((b) => [b.targetIndex, b]));
    const total = Math.max(mergedBlocks.length, ...item.blocks.map((b) => b.targetIndex + 1));
    for (let i = 0; i < total; i += 1) {
      const diff = changedByIndex.get(i);
      const val = diff
        ? diff.accepted
          ? diff.proposedText
          : diff.originalText
        : (mergedBlocks[i] ?? "");
      if (val.trim()) nextBlocks.push(val);
    }
    mergedBlocks.splice(0, mergedBlocks.length, ...nextBlocks);
  }

  return {
    locale: item.locale,
    title: item.acceptTitle ? item.proposedTitle : item.existing.title,
    summary: item.acceptSummary ? item.proposedSummary : item.existing.summary,
    aiSummary: item.acceptAiSummary ? item.proposedAiSummary : item.existing.aiSummary,
    contentMd: joinMarkdownBlocks(mergedBlocks),
  };
}
