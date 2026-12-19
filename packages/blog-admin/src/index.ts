/// <reference types="vite/client" />
import type {} from "@openrin/blog-core/i18n";
import type {} from "./i18n-types.ts";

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
export {
  enhanceProseContainer,
  type UseProsePreviewOptions,
  useProsePreview,
} from "./lib/use-prose-preview.ts";
