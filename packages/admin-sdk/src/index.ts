/// <reference types="vite/client" />
export { RENDER_VERSION } from "@openrin/markdown/types";
export { default as AdminBatchBar } from "./components/AdminBatchBar.vue";
export { default as AdminBatchControls } from "./components/AdminBatchControls.vue";
export { default as AdminFloatingBar } from "./components/AdminFloatingBar.vue";
export { default as AdminListState } from "./components/AdminListState.vue";
export { default as AdminSectionCard } from "./components/AdminSectionCard.vue";
export { default as AdminSkeleton } from "./components/AdminSkeleton.vue";
export {
  default as AiTranslateDialog,
  type ExistingTargetContent,
  type TranslateApplyPayload,
} from "./components/AiTranslateDialog.vue";
export { default as LocaleCheckboxGroup } from "./components/LocaleCheckboxGroup.vue";
export { default as MarkdownEditor } from "./components/MarkdownEditor.vue";
export { default as PluginSlot } from "./components/PluginSlot.vue";
export { default as SchemaFieldList, type LeafSchemaField } from "./components/SchemaFieldList.vue";
export { default as TextDiffBlock } from "./components/TextDiffBlock.vue";
export {
  type UseBatchSelectionOptions,
  useBatchSelection,
} from "./composables/useBatchSelection.ts";
export { type UseCachedListOptions, useCachedList } from "./composables/useCachedList.ts";
export { usePolling } from "./composables/usePolling.ts";
export {
  type AdminMediaService,
  type AdminPluginDefinition,
  adminNavItems,
  adminRootComponents,
  attachAdminRouter,
  createAdminPluginHost,
  getAdminPluginHost,
  getAdminSlotItems,
  initAdminPluginHost,
  lookupAdminPluginMessage,
  type RegisteredAdminNavItem,
  type RegisteredAdminSlotItem,
  reconcileAdminPlugins,
} from "./lib/admin-kernel.ts";
export {
  buildApplyPayload,
  buildReviewItem,
  type ReviewItem,
} from "./lib/ai-translate-review.ts";
export { useAvatarUpload, useImageUpload } from "./lib/avatar-upload.ts";
export {
  type CacheFetchResult,
  cachedFetch,
  clearCache,
  invalidateCache,
  patchCache,
  patchCacheByPrefix,
  peekCache,
  setCache,
} from "./lib/cache.ts";
export { coreApi } from "./lib/core-api.ts";
export { syncDocumentFavicon } from "./lib/favicon.ts";
export {
  ApiClientError,
  apiRequest,
  apiRequestWithMeta,
  CONFIG_TTL_MS,
  cachedGet,
  LIST_TTL_MS,
  mutateJson,
  registerMirrorRebuildHandler,
} from "./lib/http.ts";
export {
  getAdminLocale,
  setAdminLocale,
  useAdminI18n,
} from "./lib/i18n.ts";
export {
  type CompressedMediaResult,
  compressBlobToVariants,
  compressUrlToVariants,
} from "./lib/image-compressor.ts";
export { adminMediaApi } from "./lib/media-api.ts";
export {
  hasLoadedModuleStates,
  isModuleEnabled,
  moduleStates,
  setModuleStates,
} from "./lib/modules.ts";
export {
  clearSession,
  ensureCurrentUser,
  ensureSetupStatus,
  markInitialized,
  sessionState,
  setSessionUser,
} from "./lib/session.ts";
export {
  applySettingsToForm,
  buildSettingsUpdatePayload,
  commitSettingsSecrets,
  createDefaultSettingsForm,
  ensureSettingsSection,
  type SettingsFormState,
  snapshotSettingsForm,
} from "./lib/settings-form.ts";
export {
  applyPendingMigrations,
  checkPendingMigrations,
  migrationState,
  refreshSystemNotices,
  resetSystemNoticesForTest,
} from "./lib/system-notices.ts";
export {
  computeTextDiff,
  type SplitTextDiff,
  type TextDiffSegment,
} from "./lib/text-diff.ts";
export {
  copyWithToast,
  formatIsoDate,
  formatIsoDateTime,
  getApiErrorMessage,
  toastApiError,
} from "./lib/ui-utils.ts";
export { markMirrorNeedsRebuild, useMirrorSync } from "./lib/use-mirror-sync.ts";
