<script setup lang="ts">
import {
  isModuleEnabled,
  type SettingsFormState,
  sessionState,
  useAdminI18n,
  useAvatarUpload,
} from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import { LOCALE_LABELS, SUPPORTED_LOCALES, type SupportedLocale } from "@openrin/contracts";
import {
  RinButton,
  RinCard,
  RinColumn,
  RinImageUpload,
  RinInput,
  RinRow,
  RinSelect,
  RinTextarea,
  toast,
} from "@openrin/ui";
import { ChevronDown, User } from "lucide-vue-next";
import { computed, ref } from "vue";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { localeSelectOptions, t } = useAdminI18n();
const { uploadAvatar, avatarLabels } = useAvatarUpload();

const hasMediaModule = computed(() => isModuleEnabled("media"));
const advancedExpanded = ref(false);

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
  <AdminSectionCard :title="t('adminSettings.generalSection')">
    <RinInput
      id="s-name"
      v-model="props.form.siteName"
      :label="t('adminSettings.siteName')"
      required
    />
    <RinInput
      id="s-desc"
      v-model="props.form.siteDescription"
      :label="t('adminSettings.siteDescription')"
    />
    <RinImageUpload
      v-if="hasMediaModule"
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
          @click="applyAdminAvatar(openUrl)"
        >
          <User :size="14" />
          <span>{{ t("adminSettings.useAdminAvatar") }}</span>
        </RinButton>
      </template>
    </RinImageUpload>
    <RinInput
      v-else
      id="s-favicon"
      v-model="props.form.siteFavicon"
      :label="t('adminSettings.siteFavicon')"
      :placeholder="t('adminSettings.siteFaviconPlaceholder')"
    />
  </AdminSectionCard>

  <AdminSectionCard :title="t('adminSettings.i18nSection')">
    <RinSelect
      id="s-def-loc"
      :model-value="props.form.defaultLocale"
      :label="t('adminSettings.defaultLocale')"
      :options="localeSelectOptions"
      @update:model-value="props.form.defaultLocale = $event as SupportedLocale"
    />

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
  </AdminSectionCard>

  <RinCard variant="elevated" padding="md">
    <button
      type="button"
      class="admin-advanced-toggle"
      :aria-expanded="advancedExpanded"
      @click="advancedExpanded = !advancedExpanded"
    >
      <RinColumn :gap="0" style="text-align: left;">
        <span class="rin-text" data-size="sm" data-weight="semibold">
          {{ t("adminSettings.advancedSection") }}
        </span>
        <span class="rin-text" data-size="xs" data-tone="muted">
          {{ t("adminSettings.advancedToggleHint") }}
        </span>
      </RinColumn>
      <ChevronDown
        :size="16"
        class="admin-advanced-chevron"
        :data-expanded="advancedExpanded ? 'true' : undefined"
      />
    </button>

    <div v-show="advancedExpanded" class="admin-advanced-body">
      <RinTextarea
        id="s-cors"
        v-model="props.form.corsOriginsText"
        :label="t('adminSettings.corsOrigins')"
        :rows="2"
        :placeholder="t('adminSettings.corsPlaceholder')"
        class="admin-mono-textarea"
      />
    </div>
  </RinCard>
</template>

<style scoped lang="less">
.admin-locale-tab {
  padding: 0.375rem 0.75rem;
  border-radius: var(--rin-radius-md);
  font-size: 0.75rem;
  font-weight: 500;
  border: 1px solid var(--rin-border);
  background: var(--rin-surface-muted);
  color: var(--rin-text-muted);
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  cursor: pointer;

  &[data-active="true"] {
    border-color: var(--rin-accent);
    background: var(--rin-surface);
    color: var(--rin-text);
  }
}

.admin-advanced-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--rin-text);
  cursor: pointer;
}

.admin-advanced-chevron {
  color: var(--rin-text-muted);
  transition: transform 0.16s ease;
  flex-shrink: 0;

  &[data-expanded="true"] {
    transform: rotate(180deg);
  }
}

.admin-advanced-body {
  padding-top: 0.5rem;
}
</style>
