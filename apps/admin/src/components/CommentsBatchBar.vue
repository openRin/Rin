<script setup lang="ts">
import { RinButton, RinRow } from "@openrin/ui";
import { Check, Trash2, X } from "lucide-vue-next";
import { useAdminI18n } from "../lib/i18n.ts";

const props = defineProps<{
  selectedCount: number;
  canApprove: boolean;
  canReject: boolean;
  busy: boolean;
}>();

const emit = defineEmits<{
  approve: [];
  reject: [];
  delete: [];
  clear: [];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <Transition name="admin-save-bar">
    <div
      v-if="props.selectedCount > 0"
      class="admin-save-bar admin-batch-bar"
      role="region"
      :aria-label="t('adminComments.selectedCount', { count: props.selectedCount })"
    >
      <RinRow align="center" justify="between" :gap="3" wrap>
        <RinRow align="center" :gap="2">
          <span class="admin-save-bar-dot" aria-hidden="true" />
          <span class="rin-text" data-size="xs" data-weight="medium">
            {{ t("adminComments.selectedCount", { count: props.selectedCount }) }}
          </span>
          <RinButton
            type="button"
            variant="ghost"
            size="sm"
            :disabled="props.busy"
            @click="emit('clear')"
          >
            {{ t("adminComments.clearSelection") }}
          </RinButton>
        </RinRow>

        <RinRow align="center" :gap="2" wrap>
          <RinButton
            v-if="props.canApprove"
            type="button"
            variant="secondary"
            size="sm"
            :disabled="props.busy"
            @click="emit('approve')"
          >
            <Check :size="14" />
            <span>{{ t("adminComments.batchApprove") }}</span>
          </RinButton>
          <RinButton
            v-if="props.canReject"
            type="button"
            variant="secondary"
            size="sm"
            :disabled="props.busy"
            @click="emit('reject')"
          >
            <X :size="14" />
            <span>{{ t("adminComments.batchReject") }}</span>
          </RinButton>
          <RinButton
            type="button"
            variant="danger"
            size="sm"
            :disabled="props.busy"
            @click="emit('delete')"
          >
            <Trash2 :size="14" />
            <span>{{ t("adminComments.batchDelete") }}</span>
          </RinButton>
        </RinRow>
      </RinRow>
    </div>
  </Transition>
</template>
