<script setup lang="ts">
import {
  coreApi,
  ensureSettingsSection,
  isModuleEnabled,
  type SettingsFormState,
  useAdminI18n,
} from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import {
  buildR2CacheControl,
  DEFAULT_R2_CACHE_CONFIG,
  type HealthResponse,
  type R2CacheConfig,
  type R2CachePolicy,
  type R2ResourceCacheRule,
} from "@openrin/contracts";
import {
  RinCode,
  RinColumn,
  RinGrid,
  RinInput,
  RinRow,
  RinSelect,
  type RinSelectOption,
} from "@openrin/ui";
import { computed, onMounted, ref } from "vue";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();
const health = ref<HealthResponse | undefined>(coreApi.peekHealth());

onMounted(() => {
  if (!health.value) {
    void coreApi
      .getHealth()
      .then((res) => {
        health.value = res;
      })
      .catch(() => {});
  }
});

const showR2Cache = computed(() =>
  Boolean(health.value?.bindings?.r2 || health.value?.bindings?.siteMirror),
);

type R2CacheSectionState = R2CacheConfig & Record<string, unknown>;

const r2Cache = computed(() =>
  ensureSettingsSection<R2CacheSectionState>(props.form, "r2Cache", {
    html: { ...DEFAULT_R2_CACHE_CONFIG.html },
    feeds: { ...DEFAULT_R2_CACHE_CONFIG.feeds },
    media: { ...DEFAULT_R2_CACHE_CONFIG.media },
  }),
);

const RESOURCE_META = [
  {
    key: "html" as const,
    titleKey: "adminSettings.r2CacheHtmlTitle" as const,
    descKey: "adminSettings.r2CacheHtmlDesc" as const,
    fallback: "no-cache",
  },
  {
    key: "feeds" as const,
    titleKey: "adminSettings.r2CacheFeedsTitle" as const,
    descKey: "adminSettings.r2CacheFeedsDesc" as const,
    fallback: "public, max-age=300, s-maxage=600",
  },
  {
    key: "media" as const,
    titleKey: "adminSettings.r2CacheMediaTitle" as const,
    descKey: "adminSettings.r2CacheMediaDesc" as const,
    fallback: "public, max-age=31536000, immutable",
  },
] as const;

const visibleResources = computed(() =>
  RESOURCE_META.filter((item) => {
    if (item.key === "feeds") return isModuleEnabled("entries");
    if (item.key === "media") return isModuleEnabled("media");
    return true;
  }),
);

const policyOptions = computed<RinSelectOption[]>(() => [
  { value: "no-cache", label: t("adminSettings.r2CachePolicyNoCache") },
  { value: "revalidate", label: t("adminSettings.r2CachePolicyRevalidate") },
  { value: "public", label: t("adminSettings.r2CachePolicyPublic") },
  { value: "immutable", label: t("adminSettings.r2CachePolicyImmutable") },
  { value: "no-store", label: t("adminSettings.r2CachePolicyNoStore") },
  { value: "custom", label: t("adminSettings.r2CachePolicyCustom") },
]);

function setPolicy(rule: R2ResourceCacheRule, next: string) {
  const policy = next as R2CachePolicy;
  rule.policy = policy;
  if (policy === "public" && rule.maxAge === undefined) rule.maxAge = 300;
  if (policy === "immutable" && rule.maxAge === undefined) rule.maxAge = 31536000;
}

function setSeconds(
  rule: R2ResourceCacheRule,
  field: "maxAge" | "sMaxAge" | "staleWhileRevalidate",
  raw: string,
) {
  const trimmed = raw.trim();
  if (!trimmed) {
    delete rule[field];
    return;
  }
  const n = Number(trimmed);
  if (Number.isFinite(n) && n >= 0) {
    rule[field] = Math.min(31_536_000, Math.floor(n));
  }
}

function getSecondsText(
  rule: R2ResourceCacheRule,
  field: "maxAge" | "sMaxAge" | "staleWhileRevalidate",
): string {
  const val = rule[field];
  return val === undefined ? "" : String(val);
}
</script>

<template>
  <AdminSectionCard
    v-if="showR2Cache"
    :title="t('adminSettings.r2CacheSection')"
    :description="t('adminSettings.r2CacheSectionDesc')"
    :gap="4"
  >
    <RinColumn :gap="3">
      <div v-for="item in visibleResources" :key="item.key" class="r2-cache-rule-card">
        <RinColumn :gap="3">
          <RinRow :gap="3" align="center" justify="between" wrap>
            <RinColumn :gap="1" style="min-width: 0; flex: 1 1 14rem;">
              <span class="rin-text" data-size="sm" data-weight="semibold">{{ t(item.titleKey) }}</span>
              <span class="rin-text" data-size="xs" data-tone="muted">{{ t(item.descKey) }}</span>
            </RinColumn>
            <RinCode
              :code="buildR2CacheControl(r2Cache[item.key], item.fallback)"
              variant="chip"
              :title="t('adminSettings.r2CachePreview')"
            />
          </RinRow>

          <RinGrid :cols="2" :gap="3">
            <RinSelect
              :id="`r2-cache-policy-${item.key}`"
              :model-value="r2Cache[item.key].policy"
              :label="t('adminSettings.r2CachePolicyLabel')"
              :options="policyOptions"
              @update:model-value="setPolicy(r2Cache[item.key], $event)"
            />

            <RinInput
              v-if="r2Cache[item.key].policy === 'public' || r2Cache[item.key].policy === 'immutable'"
              :id="`r2-cache-maxage-${item.key}`"
              type="number"
              :model-value="getSecondsText(r2Cache[item.key], 'maxAge')"
              :label="t('adminSettings.r2CacheMaxAge')"
              placeholder="300"
              @update:model-value="setSeconds(r2Cache[item.key], 'maxAge', $event)"
            />

            <RinInput
              v-if="r2Cache[item.key].policy === 'custom'"
              :id="`r2-cache-custom-${item.key}`"
              :model-value="r2Cache[item.key].customHeader ?? ''"
              :label="t('adminSettings.r2CacheCustomHeader')"
              placeholder="public, max-age=60, must-revalidate"
              @update:model-value="r2Cache[item.key].customHeader = $event"
            />
          </RinGrid>

          <RinGrid
            v-if="r2Cache[item.key].policy === 'public' || r2Cache[item.key].policy === 'revalidate'"
            :cols="2"
            :gap="3"
          >
            <RinInput
              :id="`r2-cache-smaxage-${item.key}`"
              type="number"
              :model-value="getSecondsText(r2Cache[item.key], 'sMaxAge')"
              :label="t('adminSettings.r2CacheSMaxAge')"
              placeholder="600"
              @update:model-value="setSeconds(r2Cache[item.key], 'sMaxAge', $event)"
            />
            <RinInput
              :id="`r2-cache-swr-${item.key}`"
              type="number"
              :model-value="getSecondsText(r2Cache[item.key], 'staleWhileRevalidate')"
              :label="t('adminSettings.r2CacheSwr')"
              placeholder="600"
              @update:model-value="setSeconds(r2Cache[item.key], 'staleWhileRevalidate', $event)"
            />
          </RinGrid>
        </RinColumn>
      </div>
    </RinColumn>
  </AdminSectionCard>
</template>

<style scoped lang="less">
.r2-cache-rule-card {
  padding: 1rem 1.125rem;
  border-radius: var(--rin-radius-lg);
  border: 1px solid color-mix(in srgb, var(--rin-border) 80%, transparent);
  background: color-mix(in srgb, var(--rin-surface-muted) 25%, var(--rin-surface));
}
</style>
