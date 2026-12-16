<script setup lang="ts">
import { LOCALE_LABELS, SUPPORTED_LOCALES, type SupportedLocale } from "@openrin/contracts";
import { renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import {
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinGrid,
  RinImageUpload,
  RinInput,
  RinRow,
  RinSelect,
  RinTextarea,
  toast,
} from "@openrin/ui";
import { User } from "lucide-vue-next";
import { computed } from "vue";
import { useAvatarUpload } from "../../lib/avatar-upload.ts";
import { useAdminI18n } from "../../lib/i18n.ts";
import { sessionState } from "../../lib/session.ts";
import type { SettingsFormState } from "./settings-form.ts";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { localeSelectOptions, t } = useAdminI18n();
const { uploadAvatar, avatarLabels } = useAvatarUpload();

const footerPreviewHtml = computed(() =>
  props.form.siteFooter.trim()
    ? renderMarkdownEdgeFallback(props.form.siteFooter).renderedHtml
    : "",
);

function applyAdminAvatar(target: "avatar" | "favicon", openUrl?: (url?: string) => Promise<void>) {
  const url = sessionState.user?.avatarUrl?.trim();
  if (!url) {
    toast.info(t("adminSettings.noAdminAvatar"));
    return;
  }
  if (target === "avatar") {
    props.form.siteAvatar = url;
    toast.success(t("adminSettings.adminAvatarApplied"));
    return;
  }
  if (openUrl) {
    void openUrl(url);
    return;
  }
  props.form.siteFavicon = url;
  toast.success(t("adminSettings.adminAvatarApplied"));
}

function toggleLocale(loc: SupportedLocale) {
  if (props.form.enabledLocales.includes(loc)) {
    if (loc === props.form.defaultLocale || props.form.enabledLocales.length <= 1) return;
    props.form.enabledLocales = props.form.enabledLocales.filter((item) => item !== loc);
  } else {
    props.form.enabledLocales = [...props.form.enabledLocales, loc];
  }
}
</script>

<template>
  <RinCard variant="elevated" padding="md">
    <RinColumn :gap="4">
      <h2 class="rin-text" data-size="sm" data-weight="semibold">
        {{ t("adminSettings.generalSection") }}
      </h2>
      <RinInput id="s-name" v-model="props.form.siteName" :label="t('adminSettings.siteName')" required />
      <RinGrid :cols="2" :gap="4">
        <RinImageUpload
          v-model="props.form.siteAvatar"
          :upload-fn="uploadAvatar"
          :label="t('adminSettings.siteAvatar')"
          :labels="avatarLabels"
          :aspect-ratio="1"
          :output-width="512"
          shape="circle"
        >
          <template #actions="{ busy }">
            <RinButton
              type="button"
              variant="secondary"
              size="sm"
              :disabled="busy"
              @click="applyAdminAvatar('avatar')"
            >
              <User :size="14" />
              <span>{{ t("adminSettings.useAdminAvatar") }}</span>
            </RinButton>
          </template>
        </RinImageUpload>
        <RinImageUpload
          v-model="props.form.siteFavicon"
          :upload-fn="uploadAvatar"
          :label="t('adminSettings.siteFavicon')"
          :labels="avatarLabels"
          :aspect-ratio="1"
          :output-width="256"
          :output-radius-ratio="0.22"
          output-format="webp"
          shape="rounded"
        >
          <template #actions="{ busy, openUrl }">
            <RinButton
              type="button"
              variant="secondary"
              size="sm"
              :disabled="busy"
              @click="applyAdminAvatar('favicon', openUrl)"
            >
              <User :size="14" />
              <span>{{ t("adminSettings.useAdminAvatar") }}</span>
            </RinButton>
          </template>
        </RinImageUpload>
      </RinGrid>
      <RinInput
        id="s-desc"
        v-model="props.form.siteDescription"
        :label="t('adminSettings.siteDescription')"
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
    </RinColumn>
  </RinCard>

  <RinCard variant="elevated" padding="md">
    <RinColumn :gap="4">
      <h2 class="rin-text" data-size="sm" data-weight="semibold">
        {{ t("adminSettings.i18nSection") }}
      </h2>
      <RinGrid :cols="2" :gap="4">
        <RinSelect
          id="s-def-loc"
          :model-value="props.form.defaultLocale"
          :label="t('adminSettings.defaultLocale')"
          :options="localeSelectOptions"
          @update:model-value="props.form.defaultLocale = $event as SupportedLocale"
        />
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
      </RinGrid>

      <RinColumn :gap="2">
        <span class="rin-field-label">{{ t("adminSettings.enabledLocales") }}</span>
        <RinRow :gap="2" wrap>
          <button
            v-for="loc in SUPPORTED_LOCALES"
            :key="loc"
            type="button"
            class="admin-locale-tab"
            :data-active="props.form.enabledLocales.includes(loc) ? 'true' : undefined"
            :style="props.form.enabledLocales.includes(loc) ? undefined : 'opacity: 0.6;'"
            @click="toggleLocale(loc)"
          >
            {{ LOCALE_LABELS[loc] }}
          </button>
        </RinRow>
      </RinColumn>

      <RinCheckbox
        id="s-show-untranslated"
        v-model="props.form.showUntranslatedInList"
        :label="t('adminSettings.showUntranslated')"
      />
    </RinColumn>
  </RinCard>

  <RinCard variant="elevated" padding="md">
    <RinColumn :gap="4">
      <h2 class="rin-text" data-size="sm" data-weight="semibold">
        {{ t("adminSettings.corsSection") }}
      </h2>
      <RinTextarea
        id="s-cors"
        v-model="props.form.corsOriginsText"
        :label="t('adminSettings.corsOrigins')"
        :rows="2"
        :placeholder="t('adminSettings.corsPlaceholder')"
        class="admin-mono-textarea"
      />
    </RinColumn>
  </RinCard>
</template>
