<script setup lang="ts">
import {
  isModuleEnabled,
  type SettingsFormState,
  sessionState,
  useAdminI18n,
  useAvatarUpload,
} from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import { renderMarkdownEdgeSync } from "@openrin/markdown/browser";
import {
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinImageUpload,
  RinInput,
  RinTextarea,
  toast,
} from "@openrin/ui";
import { User } from "lucide-vue-next";
import { computed } from "vue";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();
const { uploadAvatar, avatarLabels } = useAvatarUpload();

const hasMediaModule = computed(() => isModuleEnabled("media"));

const footerPreviewHtml = computed(() =>
  props.form.siteFooter.trim() ? renderMarkdownEdgeSync(props.form.siteFooter).renderedHtml : "",
);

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
      :output-width="512"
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

    <RinTextarea
      id="s-footer"
      v-model="props.form.siteFooter"
      :rows="3"
      :label="t('adminSettings.siteFooter')"
      :placeholder="t('adminSettings.siteFooterPlaceholder')"
    />
    <RinColumn v-if="footerPreviewHtml" :gap="1">
      <span class="rin-field-label">{{ t("adminSettings.siteFooterPreview") }}</span>
      <RinCard variant="bordered" padding="sm">
        <div
          class="rin-prose"
          style="font-size: 0.8125rem; text-align: center;"
          v-html="footerPreviewHtml"
        />
      </RinCard>
    </RinColumn>

    <div class="rin-field">
      <label for="s-page-size" class="rin-field-label">{{ t("adminSettings.pageSize") }}</label>
      <input
        id="s-page-size"
        v-model.number="props.form.pageSize"
        type="number"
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
  </AdminSectionCard>
</template>
