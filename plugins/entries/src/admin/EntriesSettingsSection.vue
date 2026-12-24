<script setup lang="ts">
import {
  ensureSettingsSection,
  isModuleEnabled,
  type SettingsFormState,
  sessionState,
  useAdminI18n,
  useAvatarUpload,
} from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import {
  DEFAULT_POST_PERMALINK_FORMAT,
  normalizePostPermalinkFormat,
  POST_PERMALINK_FORMATS,
} from "@openrin/blog-core/contracts";
import {
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinImageUpload,
  RinInput,
  RinRow,
  RinSelect,
  RinTextarea,
  toast,
} from "@openrin/ui";
import { User } from "lucide-vue-next";
import { computed, defineAsyncComponent } from "vue";

const SiteFooterPreview = defineAsyncComponent(() => import("./SiteFooterPreview.vue"));

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();
const { uploadAvatar, avatarLabels } = useAvatarUpload();

const hasMediaModule = computed(() => isModuleEnabled("media"));

const entriesConfig = computed(() =>
  ensureSettingsSection(props.form, "entries", {
    postPermalinkFormat: DEFAULT_POST_PERMALINK_FORMAT,
    autoCoverFromContent: false,
  }),
);

const PERMALINK_EXAMPLES: Record<string, string> = {
  "/post/:slug": "/post/hello-world",
  "/posts/:slug": "/posts/hello-world",
  "/post/:year/:month/:slug": "/post/2026/04/hello-world",
  "/:year/:month/:slug": "/2026/04/hello-world",
  "/post/:id": "/post/123",
};

const permalinkOptions = computed(() =>
  POST_PERMALINK_FORMATS.map((fmt) => ({
    value: fmt,
    label: `${fmt}  (${PERMALINK_EXAMPLES[fmt] ?? fmt})`,
  })),
);

const MAX_FOOTER_CHARS = 131_072;
const footerCharCount = computed(() => props.form.siteFooter.length);
const footerOverLimit = computed(() => footerCharCount.value > MAX_FOOTER_CHARS);
const hasFooterPreview = computed(() => props.form.siteFooter.trim().length > 0);

function applyAdminAvatar(openUrl?: (url?: string) => Promise<void>) {
  const url = sessionState.user?.avatarUrl?.trim();
  if (!url) {
    toast.info(t("adminSettings.noAdminAvatar"));
    return;
  }
  if (openUrl) {
    void openUrl(url);
  }
}
</script>

<template>
  <AdminSectionCard :title="t('adminSettings.entriesReadingSection')">
    <RinImageUpload
      v-if="hasMediaModule"
      v-model="props.form.siteAvatar"
      :upload-fn="uploadAvatar"
      :label="t('adminSettings.siteAvatar')"
      :labels="avatarLabels"
      :aspect-ratio="1"
      :output-width="256"
      shape="circle"
    >
      <template #actions="{ busy, openUrl }">
        <RinButton
          type="button"
          variant="secondary"
          size="sm"
          :disabled="busy"
          @click="applyAdminAvatar(openUrl)"
        >
          <User :size="14" />
          <span>{{ t("adminSettings.useAdminAvatar") }}</span>
        </RinButton>
      </template>
    </RinImageUpload>
    <RinInput
      v-else
      id="s-avatar"
      v-model="props.form.siteAvatar"
      :label="t('adminSettings.siteAvatar')"
    />

    <RinColumn :gap="1">
      <RinTextarea
        id="s-footer"
        v-model="props.form.siteFooter"
        :rows="4"
        :label="t('adminSettings.siteFooterRaw')"
        :placeholder="t('adminSettings.siteFooterRawPlaceholder')"
      />
      <RinRow justify="end">
        <span
          class="rin-text"
          data-size="xs"
          :data-tone="footerOverLimit ? 'danger' : 'muted'"
        >
          {{ footerCharCount.toLocaleString() }} / 131,072
        </span>
      </RinRow>
    </RinColumn>
    <RinColumn v-if="hasFooterPreview" :gap="1">
      <span class="rin-field-label">{{ t("adminSettings.siteFooterPreview") }}</span>
      <RinCard variant="bordered" padding="sm">
        <SiteFooterPreview
          :content="props.form.siteFooter"
          :title="t('adminSettings.siteFooterPreview')"
        />
      </RinCard>
    </RinColumn>

    <div class="rin-field">
      <label for="s-page-size" class="rin-field-label">{{ t("adminSettings.pageSize") }}</label>
      <input
        id="s-page-size"
        v-model.number="props.form.pageSize"
        type="number"
        inputmode="numeric"
        min="1"
        max="50"
        class="rin-input"
      />
    </div>

    <RinCheckbox
      id="s-show-untranslated"
      v-model="props.form.showUntranslatedInList"
      :label="t('adminSettings.showUntranslated')"
    />

    <RinColumn :gap="1">
      <RinCheckbox
        id="s-auto-cover-from-content"
        v-model="entriesConfig.autoCoverFromContent"
        :label="t('adminSettings.autoCoverFromContent')"
      />
      <p class="rin-text rin-entries-field-hint" data-size="xs" data-tone="muted">
        {{ t("adminSettings.autoCoverFromContentDesc") }}
      </p>
    </RinColumn>

    <RinColumn :gap="1">
      <RinSelect
        id="s-post-permalink-format"
        :model-value="entriesConfig.postPermalinkFormat"
        :label="t('adminSettings.postPermalinkFormat')"
        :options="permalinkOptions"
        @update:model-value="
          (val) => (entriesConfig.postPermalinkFormat = normalizePostPermalinkFormat(val))
        "
      />
      <p class="rin-text rin-entries-field-hint" data-size="xs" data-tone="muted">
        {{ t("adminSettings.postPermalinkFormatDesc") }}
      </p>
    </RinColumn>
  </AdminSectionCard>
</template>

<style scoped lang="less">
.rin-entries-field-hint {
  margin: 0;
  line-height: 1.5;
}
</style>
