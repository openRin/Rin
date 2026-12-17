<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinColumn, RinDialog, RinInput, RinRow } from "@openrin/ui";
import { ref } from "vue";

const open = defineModel<boolean>("open", { default: false });

const props = defineProps<{
  creating: boolean;
}>();

const emit = defineEmits<{
  submit: [appName: string, org: string];
}>();

const { t } = useAdminI18n();
const customAppName = ref("");
const customOrg = ref("");
</script>

<template>
  <RinDialog v-model:open="open" :title="t('adminPlugins.customDialogTitle')">
    <RinColumn :gap="4">
      <RinInput
        v-model="customAppName"
        :label="t('adminPlugins.appNameLabel')"
        :placeholder="t('adminPlugins.appNamePlaceholder')"
      />
      <RinInput
        v-model="customOrg"
        :label="t('adminPlugins.orgLabel')"
        :placeholder="t('adminPlugins.orgPlaceholder')"
      />
      <RinRow :gap="2" justify="end">
        <RinButton variant="secondary" @click="open = false">
          {{ t("common.cancel") }}
        </RinButton>
        <RinButton
          variant="primary"
          :disabled="props.creating"
          @click="emit('submit', customAppName, customOrg)"
        >
          {{ props.creating ? t("adminPlugins.creating") : t("adminPlugins.createOneClick") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>
