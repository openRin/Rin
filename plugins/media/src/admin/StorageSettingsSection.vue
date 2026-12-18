<script setup lang="ts">
import {
  apiRequest,
  coreApi,
  ensureSettingsSection,
  type SettingsFormState,
  toastApiError,
  useAdminI18n,
} from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import {
  RinBadge,
  RinButton,
  RinCheckbox,
  RinGrid,
  RinInput,
  RinProgress,
  toast,
} from "@openrin/ui";
import { computed, onMounted, onUnmounted, ref } from "vue";

interface RewriteUrlsJobState {
  status: "idle" | "running" | "completed" | "failed";
  stage: string | null;
  targetHost: string;
  updatedCount: number;
  startedAt: string | null;
  updatedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();

const storage = computed(() =>
  ensureSettingsSection(props.form, "storage", {
    s3Endpoint: "",
    s3Bucket: "",
    s3Region: "auto",
    s3AccessHost: "",
    s3AccessKeyId: "",
    s3ForcePathStyle: false,
    s3Folder: "",
    s3SecretAccessKey: "",
    hasSecretKey: false,
    r2Bound: false,
    r2BindingName: null as string | null,
  }),
);

const rewriteJob = ref<RewriteUrlsJobState | null>(null);
const triggeringRewrite = ref(false);
let pollTimer: number | null = null;
let wasRunning = false;

const isRewriting = computed(
  () => triggeringRewrite.value || rewriteJob.value?.status === "running",
);

function stopPolling() {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function schedulePoll() {
  stopPolling();
  pollTimer = window.setTimeout(() => {
    void fetchRewriteStatus(true);
  }, 2500);
}

async function fetchRewriteStatus(notifyOnFinish = false) {
  try {
    const res = await apiRequest<{ job: RewriteUrlsJobState }>("/api/v1/admin/media/rewrite-urls");
    rewriteJob.value = res.job;
    if (res.job.status === "running") {
      wasRunning = true;
      schedulePoll();
      return;
    }
    stopPolling();
    if (notifyOnFinish && wasRunning) {
      wasRunning = false;
      if (res.job.status === "completed") {
        toast.success(
          res.job.updatedCount > 0
            ? t("adminSettings.rewriteMediaUrlsCompleted", { count: res.job.updatedCount })
            : t("adminSettings.rewriteMediaUrlsNoChanges"),
        );
        void coreApi.getAdminSettings(true).catch(() => {});
      } else if (res.job.status === "failed") {
        toast.error(
          t("adminSettings.rewriteMediaUrlsFailed", { error: res.job.error ?? "Unknown error" }),
        );
      }
    }
  } catch {
    stopPolling();
  }
}

async function triggerRewriteUrls() {
  if (isRewriting.value) return;
  triggeringRewrite.value = true;
  try {
    const res = await apiRequest<{ queued: boolean; job: RewriteUrlsJobState | null }>(
      "/api/v1/admin/media/rewrite-urls",
      { method: "POST" },
    );
    if (res.job) {
      rewriteJob.value = res.job;
    }
    wasRunning = true;
    toast.info(t("adminSettings.rewriteMediaUrlsQueued"));
    schedulePoll();
  } catch (err) {
    toastApiError(err, t("adminSettings.saveFailed"));
  } finally {
    triggeringRewrite.value = false;
  }
}

function handleSettingsSaved() {
  void fetchRewriteStatus(true);
}

onMounted(() => {
  window.addEventListener("rin:settings-saved", handleSettingsSaved);
  void fetchRewriteStatus(false);
});

onUnmounted(() => {
  window.removeEventListener("rin:settings-saved", handleSettingsSaved);
  stopPolling();
});
</script>

<template>
  <AdminSectionCard
    :title="storage.r2Bound ? t('adminSettings.r2Section') : t('adminSettings.s3Section')"
    :description="storage.r2Bound ? t('adminSettings.r2BoundHint') : t('adminSettings.r2Hint')"
  >
    <template #badges>
      <RinBadge :tone="storage.r2Bound ? 'success' : 'muted'">
        {{
          storage.r2Bound
            ? t("adminSettings.r2Bound", { name: storage.r2BindingName ?? "R2" })
            : t("adminSettings.r2NotBound")
        }}
      </RinBadge>
      <RinBadge v-if="!storage.r2Bound && storage.hasSecretKey" tone="success">
        {{ t("adminSettings.secretSet") }}
      </RinBadge>
    </template>
    <template #actions>
      <RinButton
        type="button"
        size="sm"
        variant="secondary"
        :disabled="isRewriting"
        @click="triggerRewriteUrls"
      >
        {{
          isRewriting
            ? t("adminSettings.rewritingMediaUrls")
            : t("adminSettings.rewriteMediaUrls")
        }}
      </RinButton>
    </template>
    <RinProgress
      v-if="rewriteJob?.status === 'running'"
      spinning
      indeterminate
      :label="
        t('adminSettings.rewriteMediaUrlsRunning', { count: rewriteJob.updatedCount })
      "
      :hint="t('adminSettings.rewriteMediaUrlsRunningHint')"
    />
    <RinInput
      v-if="storage.r2Bound"
      id="s3-host"
      v-model="storage.s3AccessHost"
      :label="t('adminSettings.s3AccessHost')"
      placeholder="https://media.example.com"
    />
    <template v-else>
      <RinGrid :cols="2" :gap="3">
        <RinInput id="s3-ep" v-model="storage.s3Endpoint" :label="t('adminSettings.s3Endpoint')" />
        <RinInput
          id="s3-host"
          v-model="storage.s3AccessHost"
          :label="t('adminSettings.s3AccessHost')"
        />
        <RinInput id="s3-bucket" v-model="storage.s3Bucket" :label="t('adminSettings.s3Bucket')" />
        <RinInput id="s3-region" v-model="storage.s3Region" :label="t('adminSettings.s3Region')" />
        <RinInput
          id="s3-ak"
          v-model="storage.s3AccessKeyId"
          :label="t('adminSettings.s3AccessKeyId')"
        />
        <RinInput
          id="s3-sk"
          v-model="storage.s3SecretAccessKey"
          type="password"
          :label="t('adminSettings.s3SecretKey')"
        />
        <RinInput
          id="s3-folder"
          v-model="storage.s3Folder"
          :label="t('adminSettings.s3Folder')"
          placeholder="uploads"
        />
      </RinGrid>
      <RinCheckbox
        id="s3-path-style"
        v-model="storage.s3ForcePathStyle"
        :label="t('adminSettings.s3ForcePathStyle')"
      />
    </template>
  </AdminSectionCard>
</template>
