<script setup lang="ts">
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from "lucide-vue-next";
import { toast, useToasts } from "../toast.ts";

const toasts = useToasts();
</script>

<template>
  <Teleport to="body">
    <div class="rin-toaster" role="region" aria-live="polite" aria-label="Notifications">
      <TransitionGroup name="rin-toast">
        <div
          v-for="item in toasts"
          :key="item.id"
          class="rin-toast"
          :data-tone="item.tone"
          role="status"
        >
          <CheckCircle2 v-if="item.tone === 'success'" :size="16" class="rin-toast-icon" />
          <AlertCircle v-else-if="item.tone === 'error'" :size="16" class="rin-toast-icon" />
          <AlertTriangle v-else-if="item.tone === 'warning'" :size="16" class="rin-toast-icon" />
          <Info v-else :size="16" class="rin-toast-icon" />
          <span class="rin-toast-message">{{ item.message }}</span>
          <button
            type="button"
            class="rin-toast-close"
            aria-label="Dismiss"
            @click="toast.dismiss(item.id)"
          >
            <X :size="14" />
          </button>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>
