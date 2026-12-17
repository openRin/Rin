<script setup lang="ts">
import {
  AdminSectionCard,
  ensureSettingsSection,
  type SettingsFormState,
  useAdminI18n,
} from "@openrin/admin-sdk";
import { RinBadge, RinCheckbox, RinGrid, RinInput } from "@openrin/ui";
import { computed } from "vue";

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
