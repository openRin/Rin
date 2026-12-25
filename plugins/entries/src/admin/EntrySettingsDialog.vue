<script setup lang="ts">
import { isModuleEnabled, useAdminI18n, useAvatarUpload } from "@openrin/admin-runtime";
import { PluginSlot } from "@openrin/admin-ui";
import {
  type CategoryDTO,
  type EntryStatus,
  type EntryType,
  isReservedPageSlug,
} from "@openrin/blog-core/contracts";
import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import {
  RinBadge,
  RinButton,
  RinCheckbox,
  RinColumn,
  RinDialog,
  RinGrid,
  RinImageUpload,
  RinInput,
  RinRow,
  RinSegmented,
  RinSelect,
  type RinSelectOption,
  RinTextarea,
} from "@openrin/ui";
import { Code2, Images, Lock } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { entriesApi } from "./api.ts";
import EntryPublishTimeField from "./EntryPublishTimeField.vue";
import EntryTagPicker from "./EntryTagPicker.vue";

const open = defineModel<boolean>("open", { default: false });
const slug = defineModel<string>("slug", { default: "" });
const type = defineModel<EntryType>("type", { default: "post" });
const tagsText = defineModel<string>("tagsText", { default: "" });
const categoryId = defineModel<number | null>("categoryId", { default: null });
const status = defineModel<EntryStatus>("status", { default: "draft" });
const coverImage = defineModel<string>("coverImage", { default: "" });
const publishedAt = defineModel<string | null>("publishedAt", { default: null });
const pinned = defineModel<boolean>("pinned", { default: false });
const listed = defineModel<boolean>("listed", { default: true });
const allowRawHtml = defineModel<boolean>("allowRawHtml", { default: false });
const password = defineModel<string>("password", { default: "" });
const clearPassword = defineModel<boolean>("clearPassword", { default: false });
const passwordHint = defineModel<string>("passwordHint", { default: "" });

const props = defineProps<{
  hasPassword: boolean;
  canAllowRawHtml?: boolean;
  autoCoverFromContent?: boolean;
  typeOptions: readonly RinSelectOption[];
  statusOptions: readonly RinSelectOption[];
  pathPreview?: string;
  entryId?: number | null;
  pluginMeta?: Record<string, unknown>;
  setPluginMeta?: (key: string, value: unknown) => void;
  currentTranslation: {
    locale: SupportedLocale;
    summary: string;
    aiSummary: string;
  } | null;
}>();

const emit = defineEmits<{
  extractCover: [openUrl: (url?: string) => Promise<void>];
}>();

const { t } = useAdminI18n();
const { uploadAvatar, avatarLabels } = useAvatarUpload();

const reservedPageConflict = computed(
  () => type.value === "page" && isReservedPageSlug(slug.value),
);

const willBeProtected = computed(
  () => Boolean(password.value) || (props.hasPassword && !clearPassword.value),
);

const categoryTree = ref<CategoryDTO[]>([]);

async function loadCategories() {
  if (!isModuleEnabled("categories")) return;
  try {
    const res = await entriesApi.listCategories();
    categoryTree.value = res.tree ?? [];
  } catch {
    categoryTree.value = [];
  }
}

watch(
  open,
  (isOpen) => {
    if (isOpen && isModuleEnabled("categories")) {
      void loadCategories();
    }
  },
  { immediate: true },
);

const categoryOptions = computed<RinSelectOption[]>(() => {
  const opts: RinSelectOption[] = [{ value: "", label: t("adminEditor.categoryNone") }];
  const visited = new Set<number>();
  const walk = (nodes: readonly CategoryDTO[], depth: number) => {
    for (const node of nodes) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      const prefix = depth > 0 ? `${"\u2003".repeat(Math.min(depth, 6))}↳ ` : "";
      opts.push({ value: String(node.id), label: `${prefix}${node.name}` });
      if (depth < 32 && node.children?.length) walk(node.children, depth + 1);
    }
  };
  walk(categoryTree.value, 0);
  return opts;
});

function handleCategoryChange(val: string | number | null) {
  const str = String(val ?? "").trim();
  if (!str) {
    categoryId.value = null;
    return;
  }
  const parsed = Number.parseInt(str, 10);
  categoryId.value = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}
</script>

<template>
  <RinDialog v-model:open="open" :title="t('adminEditor.entrySettings')" size="lg">
    <RinColumn :gap="4">
      <RinRow align="center" justify="between" :gap="3" wrap>
        <span class="rin-field-label">{{ t("adminEditor.typeLabel") }}</span>
        <RinSegmented
          role="group"
          :aria-label="t('adminEditor.typeLabel')"
          :model-value="type"
          :options="props.typeOptions"
          @update:model-value="type = $event as EntryType"
        />
      </RinRow>

      <RinColumn :gap="2">
        <RinGrid :cols="2" :gap="4">
          <RinInput
            id="e-slug"
            v-model="slug"
            :label="type === 'page' ? t('adminEditor.pageAlias') : t('adminEditor.slug')"
            :placeholder="
              type === 'page'
                ? t('adminEditor.pageAliasPlaceholder')
                : t('adminEditor.slugPlaceholder')
            "
          />
          <RinSelect
            id="e-status"
            :model-value="status"
            :label="t('common.status')"
            :options="props.statusOptions"
            @update:model-value="status = $event as EntryStatus"
          />
        </RinGrid>

        <p v-if="props.pathPreview" class="rin-text entry-path-preview" data-size="xs" data-tone="muted">
          {{ t("adminEditor.entryPathPreview", { path: props.pathPreview }) }}
        </p>
        <p
          v-if="reservedPageConflict"
          class="rin-text entry-path-preview entry-path-warning"
          data-size="xs"
        >
          {{
            t("adminEditor.pageReservedSlugWarning", {
              path: `/${slug.trim().toLowerCase()}`,
            })
          }}
        </p>
      </RinColumn>

      <EntryPublishTimeField v-model="publishedAt" />

      <RinSelect
        v-if="type === 'post' && isModuleEnabled('categories')"
        id="e-category"
        :model-value="categoryId !== null ? String(categoryId) : ''"
        :label="t('adminEditor.category')"
        :options="categoryOptions"
        @update:model-value="handleCategoryChange"
      />

      <EntryTagPicker
        v-if="type === 'post' && isModuleEnabled('tags')"
        id="e-tags"
        v-model="tagsText"
        :label="t('adminEditor.tags')"
        :placeholder="t('adminEditor.tagsPlaceholder')"
      />

      <RinColumn :gap="1">
        <RinImageUpload
          v-model="coverImage"
          :upload-fn="uploadAvatar"
          :aspect-ratio="16 / 9"
          :output-width="1280"
          shape="rounded"
          :label="t('adminEditor.coverImage')"
          :labels="avatarLabels"
        >
          <template #actions="{ openUrl, busy }">
            <RinButton
              type="button"
              variant="secondary"
              size="sm"
              :disabled="busy"
              @click="emit('extractCover', openUrl)"
            >
              <Images :size="14" />
              <span>{{ t("adminEditor.extractFromContent") }}</span>
            </RinButton>
          </template>
        </RinImageUpload>
        <p
          v-if="props.autoCoverFromContent && !coverImage.trim() && !willBeProtected"
          class="rin-text entry-password-clear-note"
          data-size="xs"
          data-tone="muted"
        >
          {{ t("adminEditor.autoCoverFromContentHint") }}
        </p>
      </RinColumn>

      <template v-if="props.currentTranslation">
        <RinInput
          id="t-summary"
          v-model="props.currentTranslation.summary"
          :label="
            t('adminEditor.summaryLabel', {
              locale: LOCALE_LABELS[props.currentTranslation.locale],
            })
          "
        />
        <RinColumn
          v-if="isModuleEnabled('ai-summary') || Boolean(props.currentTranslation.aiSummary)"
          :gap="2"
        >
          <RinRow align="center" justify="between">
            <span class="rin-field-label">{{ t("adminEditor.aiSummary") }}</span>
            <RinButton
              v-if="props.currentTranslation.aiSummary"
              type="button"
              variant="ghost"
              size="sm"
              @click="props.currentTranslation.aiSummary = ''"
            >
              {{ t("adminEditor.clearAiSummary") }}
            </RinButton>
          </RinRow>
          <RinTextarea
            v-model="props.currentTranslation.aiSummary"
            :rows="2"
            :placeholder="t('adminEditor.aiSummaryPlaceholder')"
          />
        </RinColumn>
      </template>

      <RinRow :gap="5" align="center" wrap>
        <RinCheckbox
          v-if="type === 'post'"
          id="e-pinned"
          v-model="pinned"
          :label="t('adminEditor.pinned')"
        />
        <RinCheckbox id="e-listed" v-model="listed" :label="t('adminEditor.listed')" />
      </RinRow>

      <div class="entry-password-box">
        <RinColumn :gap="3">
          <RinRow :gap="2" align="center" justify="between" wrap>
            <RinRow :gap="2" align="center">
              <Lock :size="15" class="entry-password-icon" />
              <span class="rin-text" data-size="sm" data-weight="semibold">
                {{ t("adminEditor.passwordSection") }}
              </span>
              <RinBadge v-if="props.hasPassword && !clearPassword" tone="warning">
                {{ t("adminEditor.passwordProtectedBadge") }}
              </RinBadge>
            </RinRow>
            <RinCheckbox
              v-if="props.hasPassword"
              id="e-clear-password"
              v-model="clearPassword"
              :label="t('adminEditor.passwordClear')"
            />
          </RinRow>

          <p
            v-if="props.hasPassword && clearPassword"
            class="rin-text entry-password-clear-note"
            data-size="xs"
            data-tone="muted"
          >
            {{ t("adminEditor.passwordClearNotice") }}
          </p>

          <template v-else>
            <RinInput
              id="e-password"
              v-model="password"
              type="password"
              autocomplete="new-password"
              :label="t('adminEditor.passwordLabel')"
              :placeholder="
                props.hasPassword
                  ? t('adminEditor.passwordChangePlaceholder')
                  : t('adminEditor.passwordPlaceholder')
              "
            />
            <RinInput
              v-if="props.hasPassword || password.length > 0"
              id="e-password-hint"
              v-model="passwordHint"
              :label="t('adminEditor.passwordHintLabel')"
              :placeholder="t('adminEditor.passwordHintPlaceholder')"
            />
          </template>
        </RinColumn>
      </div>

      <div v-if="props.canAllowRawHtml" class="entry-password-box">
        <RinColumn :gap="2">
          <RinRow :gap="2" align="center" wrap>
            <Code2 :size="15" class="entry-password-icon" />
            <span class="rin-text" data-size="sm" data-weight="semibold">
              {{ t("adminEditor.rawHtmlSection") }}
            </span>
            <RinBadge v-if="allowRawHtml" tone="warning">
              {{ t("adminEditor.rawHtmlBadge") }}
            </RinBadge>
          </RinRow>
          <RinCheckbox
            id="e-allow-raw-html"
            v-model="allowRawHtml"
            :label="t('adminEditor.rawHtmlToggle')"
          />
          <p class="rin-text entry-password-clear-note" data-size="xs" data-tone="muted">
            {{ t("adminEditor.rawHtmlWarning") }}
          </p>
        </RinColumn>
      </div>

      <PluginSlot
        name="editor:meta"
        :slot-props="{
          entryId: props.entryId ?? null,
          slug,
          type,
          status,
          tagsText,
          categoryId,
          currentTranslation: props.currentTranslation,
          pluginMeta: props.pluginMeta ?? {},
          setPluginMeta: props.setPluginMeta,
        }"
      />

      <RinRow justify="end">
        <RinButton type="button" size="sm" @click="open = false">
          {{ t("common.save") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>

<style lang="less" scoped>
.entry-password-box {
  padding: 0.875rem 1rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface);
}

.entry-password-icon {
  color: var(--rin-text-muted);
  flex-shrink: 0;
}

.entry-password-clear-note {
  margin: 0;
}

.entry-path-preview {
  margin: 0;
  font-family: var(--rin-font-mono);
}

.entry-path-warning {
  color: color-mix(in srgb, var(--rin-warning) 72%, var(--rin-text));
}
</style>
