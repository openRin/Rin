<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinColumn, RinDialog, RinInput, RinRow } from "@openrin/ui";
import { ref, watch } from "vue";
import { parseTargetFriendPosition } from "./use-friends-reorder.ts";

const props = defineProps<{
  open: boolean;
  friendName: string;
  currentPosition: number;
  total: number;
  saving: boolean;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  submit: [targetPosition: number];
}>();

const { t } = useAdminI18n();
const positionInput = ref("");
const validationError = ref("");

watch(
  () => [props.open, props.currentPosition] as const,
  ([open, currentPosition]) => {
    if (open) {
      positionInput.value = String(currentPosition);
      validationError.value = "";
    }
  },
  { immediate: true },
);

function handleInput(value: string) {
  positionInput.value = value;
  if (validationError.value) validationError.value = "";
}

function handleSubmit() {
  const parsed = parseTargetFriendPosition(positionInput.value, props.total);
  if (parsed === null) {
    validationError.value = t("adminFriends.moveToPositionInvalid", { max: props.total });
    return;
  }
  if (parsed === props.currentPosition) {
    emit("update:open", false);
    return;
  }
  emit("submit", parsed);
}
</script>

<template>
  <RinDialog
    :open="props.open"
    :title="t('adminFriends.moveToPositionTitle', { name: props.friendName })"
    size="sm"
    @update:open="emit('update:open', $event)"
  >
    <form @submit.prevent="handleSubmit">
      <RinColumn :gap="3">
        <RinInput
          :model-value="positionInput"
          type="number"
          required
          :disabled="props.saving"
          :label="t('adminFriends.moveToPositionLabel', { max: props.total })"
          :error="validationError"
          @update:model-value="handleInput"
        />
        <span class="rin-text" data-size="xs" data-tone="muted">
          {{
            t("adminFriends.moveToPositionHint", {
              current: props.currentPosition,
              max: props.total,
            })
          }}
        </span>
        <RinRow :gap="2" justify="end">
          <RinButton
            type="button"
            variant="secondary"
            size="sm"
            :disabled="props.saving"
            @click="emit('update:open', false)"
          >
            {{ t("common.cancel") }}
          </RinButton>
          <RinButton type="submit" size="sm" :disabled="props.saving">
            {{ t("adminFriends.moveConfirm") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </form>
  </RinDialog>
</template>
