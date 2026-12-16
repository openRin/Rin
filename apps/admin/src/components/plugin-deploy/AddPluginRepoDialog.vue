<script setup lang="ts">
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import { RinButton, RinColumn, RinDialog, RinRow, RinTextarea, toast } from "@openrin/ui";
import { ref } from "vue";
import { apiClient } from "../../lib/api-client.ts";
import { useAdminI18n } from "../../lib/i18n.ts";
import { toastApiError } from "../../lib/ui-utils.ts";

const open = defineModel<boolean>("open", { default: false });

const props = defineProps<{
  existingPlugins: readonly string[];
}>();

const emit = defineEmits<{
  saved: [nextStatus: PluginDeployStatusDTO];
}>();

const { t } = useAdminI18n();
const savingRepos = ref(false);
const newReposText = ref("");

function fillExampleRepo() {
  const lines = newReposText.value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!lines.includes("openRin/theme-shiue#main")) {
    lines.push("openRin/theme-shiue#main");
    newReposText.value = lines.join("\n");
  }
}

async function saveAddedRepos() {
  const additions = newReposText.value
    .split(/[\r\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (additions.length === 0) return;
  savingRepos.value = true;
  try {
    const next = await apiClient.savePluginRepos([...props.existingPlugins, ...additions]);
    newReposText.value = "";
    open.value = false;
    emit("saved", next);
    toast.success(t("adminPlugins.repoAddedToast"));
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    savingRepos.value = false;
  }
}
</script>

<template>
  <RinDialog v-model:open="open" :title="t('adminPlugins.addRepoDialogTitle')">
    <RinColumn :gap="4">
      <RinTextarea
        v-model="newReposText"
        :rows="4"
        :label="t('adminPlugins.repoInputLabel')"
        :placeholder="t('adminPlugins.repoInputPlaceholder')"
      />
      <RinRow :gap="2" align="center" justify="between" wrap>
        <RinButton size="sm" variant="ghost" @click="fillExampleRepo">
          {{ t("adminPlugins.quickAddExample") }}
        </RinButton>
        <RinRow :gap="2">
          <RinButton variant="secondary" @click="open = false">
            {{ t("common.cancel") }}
          </RinButton>
          <RinButton
            variant="primary"
            :disabled="savingRepos || !newReposText.trim()"
            @click="saveAddedRepos"
          >
            {{ t("common.save") }}
          </RinButton>
        </RinRow>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>
