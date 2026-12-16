<script setup lang="ts">
import { AdminSectionCard, type SettingsFormState, useAdminI18n } from "@openrin/admin-sdk";
import { RinBadge, RinCheckbox, RinGrid, RinInput } from "@openrin/ui";

const props = defineProps<{
  form: SettingsFormState;
}>();

const { t } = useAdminI18n();
</script>

<template>
  <AdminSectionCard
    :title="props.form.r2Bound ? t('adminSettings.r2Section') : t('adminSettings.s3Section')"
    :description="props.form.r2Bound ? t('adminSettings.r2BoundHint') : t('adminSettings.r2Hint')"
  >
    <template #badges>
      <RinBadge :tone="props.form.r2Bound ? 'success' : 'muted'">
        {{
          props.form.r2Bound
            ? t("adminSettings.r2Bound", { name: props.form.r2BindingName ?? "R2" })
            : t("adminSettings.r2NotBound")
        }}
      </RinBadge>
      <RinBadge v-if="!props.form.r2Bound && props.form.hasS3Secret" tone="success">
        {{ t("adminSettings.secretSet") }}
      </RinBadge>
    </template>
    <RinInput
      v-if="props.form.r2Bound"
      id="s3-host"
      v-model="props.form.s3AccessHost"
      :label="t('adminSettings.s3AccessHost')"
      placeholder="https://media.example.com"
    />
    <template v-else>
      <RinGrid :cols="2" :gap="3">
        <RinInput id="s3-ep" v-model="props.form.s3Endpoint" :label="t('adminSettings.s3Endpoint')" />
        <RinInput
          id="s3-host"
          v-model="props.form.s3AccessHost"
          :label="t('adminSettings.s3AccessHost')"
        />
        <RinInput id="s3-bucket" v-model="props.form.s3Bucket" :label="t('adminSettings.s3Bucket')" />
        <RinInput id="s3-region" v-model="props.form.s3Region" :label="t('adminSettings.s3Region')" />
        <RinInput
          id="s3-ak"
          v-model="props.form.s3AccessKeyId"
          :label="t('adminSettings.s3AccessKeyId')"
        />
        <RinInput
          id="s3-sk"
          v-model="props.form.s3SecretKey"
          type="password"
          :label="t('adminSettings.s3SecretKey')"
        />
        <RinInput
          id="s3-folder"
          v-model="props.form.s3Folder"
          :label="t('adminSettings.s3Folder')"
          placeholder="uploads"
        />
      </RinGrid>
      <RinCheckbox
        id="s3-path-style"
        v-model="props.form.s3ForcePathStyle"
        :label="t('adminSettings.s3ForcePathStyle')"
      />
    </template>
  </AdminSectionCard>
</template>
