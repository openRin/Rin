<script setup lang="ts">
import { AlertTriangle } from "lucide-vue-next";
import { resolveConfirmDialog, useConfirmState } from "../confirm.ts";
import RinButton from "./RinButton.vue";
import RinColumn from "./RinColumn.vue";
import RinDialog from "./RinDialog.vue";
import RinRow from "./RinRow.vue";

const state = useConfirmState();

function handleOpenChange(open: boolean) {
  if (!open) {
    resolveConfirmDialog(false);
  }
}
</script>

<template>
  <RinDialog
    :open="state.open"
    :title="state.options?.title ?? ''"
    size="sm"
    top-layer
    @update:open="handleOpenChange"
  >
    <RinColumn :gap="4">
      <RinRow v-if="state.options?.description" :gap="3" align="start">
        <span
          v-if="state.options?.tone === 'danger'"
          class="rin-confirm-icon"
          aria-hidden="true"
        >
          <AlertTriangle :size="16" />
        </span>
        <p class="rin-text" data-size="sm" data-tone="muted" style="line-height: 1.55;">
          {{ state.options.description }}
        </p>
      </RinRow>

      <RinRow :gap="2" justify="end">
        <RinButton
          type="button"
          variant="secondary"
          size="sm"
          @click="resolveConfirmDialog(false)"
        >
          {{ state.options?.cancelLabel ?? "Cancel" }}
        </RinButton>
        <RinButton
          type="button"
          :variant="state.options?.tone === 'danger' ? 'danger' : 'primary'"
          size="sm"
          @click="resolveConfirmDialog(true)"
        >
          {{ state.options?.confirmLabel ?? "Confirm" }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>
