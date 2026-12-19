<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import {
  RinButton,
  RinColumn,
  RinDialog,
  RinGrid,
  RinInput,
  RinRow,
  RinSelect,
  type RinSelectOption,
  RinTextarea,
} from "@openrin/ui";
import type { CategoryFormState } from "./use-categories-page.ts";

const open = defineModel<boolean>("open", { default: false });

const props = defineProps<{
  editingId: number | null;
  saving: boolean;
  form: CategoryFormState;
  parentOptions: readonly RinSelectOption[];
}>();

const emit = defineEmits<{
  submit: [];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <RinDialog
    v-model:open="open"
    :title="
      props.editingId !== null
        ? t('adminCategories.editTitle')
        : t('adminCategories.createTitle')
    "
    size="md"
  >
    <form @submit.prevent="emit('submit')">
      <RinColumn :gap="4">
        <RinGrid :cols="2" :gap="4">
          <RinInput
            id="cat-name"
            v-model="props.form.name"
            :label="t('adminCategories.nameLabel')"
            :placeholder="t('adminCategories.namePlaceholder')"
            required
          />
          <RinInput
            id="cat-slug"
            v-model="props.form.slug"
            :label="t('adminCategories.slugLabel')"
            :placeholder="t('adminCategories.slugPlaceholder')"
          />
        </RinGrid>

        <RinGrid :cols="2" :gap="4">
          <RinSelect
            id="cat-parent"
            :model-value="props.form.parentId"
            :label="t('adminCategories.parentLabel')"
            :options="props.parentOptions"
            @update:model-value="props.form.parentId = String($event ?? '')"
          />
          <RinInput
            id="cat-sort-order"
            v-model="props.form.sortOrder"
            type="number"
            :label="t('adminCategories.sortOrderLabel')"
          />
        </RinGrid>

        <RinTextarea
          id="cat-desc"
          v-model="props.form.description"
          :label="t('adminCategories.descriptionLabel')"
          :placeholder="t('adminCategories.descriptionPlaceholder')"
          :rows="3"
        />

        <RinRow :gap="2" justify="end">
          <RinButton
            type="button"
            variant="secondary"
            size="sm"
            :disabled="props.saving"
            @click="open = false"
          >
            {{ t("common.cancel") }}
          </RinButton>
          <RinButton type="submit" size="sm" :disabled="props.saving || !props.form.name.trim()">
            {{ t("common.save") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </form>
  </RinDialog>
</template>
