/// <reference types="vite/client" />
export {
  default as AiTranslateDialog,
  type ExistingTargetContent,
  type TranslateApplyPayload,
} from "./components/AiTranslateDialog.vue";
export { default as MarkdownEditor } from "./components/MarkdownEditor.vue";
export { default as TextDiffBlock } from "./components/TextDiffBlock.vue";
export {
  buildApplyPayload,
  buildReviewItem,
  type ReviewItem,
} from "./lib/ai-translate-review.ts";
export { adminMediaApi } from "./lib/media-api.ts";
export {
  computeTextDiff,
  type SplitTextDiff,
  type TextDiffSegment,
} from "./lib/text-diff.ts";
