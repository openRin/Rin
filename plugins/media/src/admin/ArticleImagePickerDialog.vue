<script setup lang="ts">
import "./image-picker.less";
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinColumn, RinDialog, RinEmptyState, RinImage, RinRow } from "@openrin/ui";

const open = defineModel<boolean>("open", { default: false });

defineProps<{
  images: string[];
}>();

const emit = defineEmits<{
  select: [url: string];
}>();

const { t } = useAdminI18n();

function pickImage(url: string) {
  open.value = false;
  emit("select", url);
}
</script>

<template>
  <RinDialog v-model:open="open" :title="t('adminEditor.extractImagesTitle')" size="md">
    <RinColumn :gap="4">
      <RinEmptyState
        v-if="images.length === 0"
        :title="t('adminEditor.extractImagesEmpty')"
      />

      <div v-else class="admin-image-picker-grid">
        <button
          v-for="url in images"
          :key="url"
          type="button"
          class="admin-image-picker-item"
          :title="url"
          :aria-label="url"
          @click="pickImage(url)"
        >
          <RinImage :src="url" size="sm" alt="" />
        </button>
      </div>

      <RinRow justify="end">
        <RinButton type="button" variant="secondary" size="sm" @click="open = false">
          {{ t("common.cancel") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>
