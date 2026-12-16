<script setup lang="ts">
import type { PluginDeployStatusDTO } from "@openrin/contracts";
import {
  RinButton,
  RinColumn,
  RinDialog,
  RinInput,
  RinRow,
  RinSelect,
  type RinSelectOption,
  toast,
} from "@openrin/ui";
import { computed, ref, watch } from "vue";
import { apiClient } from "../../lib/api-client.ts";
import { useAdminI18n } from "../../lib/i18n.ts";
import { toastApiError } from "../../lib/ui-utils.ts";

const open = defineModel<boolean>("open", { default: false });

const props = defineProps<{
  status: PluginDeployStatusDTO;
}>();

const emit = defineEmits<{
  "update:status": [nextStatus: PluginDeployStatusDTO];
}>();

const { t } = useAdminI18n();
const savingTarget = ref(false);
const loadingTargetMeta = ref(false);
const targetRepo = ref("");
const targetBranch = ref("");
const targetWorkflow = ref("");

watch(open, (isOpen) => {
  if (!isOpen) return;
  targetRepo.value = props.status.installation?.repoFullName ?? "";
  targetBranch.value = props.status.installation?.defaultBranch ?? "main";
  targetWorkflow.value = props.status.installation?.workflowFile ?? "deploy-next.yml";
});

const repoOptions = computed<RinSelectOption[]>(() =>
  (props.status.availableRepos ?? []).map((r) => ({
    value: r.fullName,
    label: `${r.fullName} (${r.defaultBranch})`,
  })),
);

const workflowOptions = computed<RinSelectOption[]>(() =>
  (props.status.availableWorkflows ?? []).map((w) => ({
    value: w.fileName,
    label: `${w.name} (${w.fileName})`,
  })),
);

const branchOptions = computed<RinSelectOption[]>(() => {
  const list = [...(props.status.availableBranches ?? [])];
  if (targetBranch.value && !list.includes(targetBranch.value)) {
    list.unshift(targetBranch.value);
  }
  return list.map((b) => ({ value: b, label: b }));
});

async function onTargetRepoChange(repoName: string) {
  targetRepo.value = repoName;
  const matched = props.status.availableRepos?.find((r) => r.fullName === repoName);
  if (matched) targetBranch.value = matched.defaultBranch;

  loadingTargetMeta.value = true;
  try {
    const nextStatus = await apiClient.getPluginDeployStatus(true, repoName);
    emit("update:status", nextStatus);
    const workflows = nextStatus.availableWorkflows ?? [];
    const branches = nextStatus.availableBranches ?? [];
    const preferredWorkflow =
      workflows.find((w) => w.fileName === "deploy-next.yml")?.fileName ??
      workflows.find((w) => w.fileName === "deploy.yml")?.fileName ??
      workflows[0]?.fileName ??
      targetWorkflow.value;
    targetWorkflow.value = preferredWorkflow;
    if (preferredWorkflow.toLowerCase().includes("next") && branches.includes("next")) {
      targetBranch.value = "next";
    } else if (matched?.defaultBranch) {
      targetBranch.value = matched.defaultBranch;
    } else if (branches[0]) {
      targetBranch.value = branches[0];
    }
  } catch {
    // Keep local selection if refresh fails transiently
  } finally {
    loadingTargetMeta.value = false;
  }
}

async function saveTarget() {
  savingTarget.value = true;
  try {
    const next = await apiClient.updatePluginDeployTarget({
      repoFullName: targetRepo.value,
      defaultBranch: targetBranch.value || undefined,
      workflowFile: targetWorkflow.value || undefined,
    });
    emit("update:status", next);
    open.value = false;
    toast.success(t("adminPlugins.targetSavedToast"));
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    savingTarget.value = false;
  }
}
</script>

<template>
  <RinDialog v-model:open="open" :title="t('adminPlugins.targetDialogTitle')">
    <RinColumn :gap="4">
      <div v-if="repoOptions.length > 0" class="rin-field">
        <label for="plugin-target-repo" class="rin-field-label">
          {{ t("adminPlugins.targetRepoLabel") }}
        </label>
        <RinSelect
          id="plugin-target-repo"
          :model-value="targetRepo"
          :options="repoOptions"
          @update:model-value="onTargetRepoChange"
        />
      </div>
      <RinInput v-else v-model="targetRepo" :label="t('adminPlugins.targetRepoLabel')" />

      <div v-if="(props.status?.availableBranches?.length ?? 0) > 0" class="rin-field">
        <label for="plugin-target-branch" class="rin-field-label">
          {{ t("adminPlugins.targetBranchLabel") }}
        </label>
        <RinSelect
          id="plugin-target-branch"
          :model-value="targetBranch"
          :options="branchOptions"
          :disabled="loadingTargetMeta"
          @update:model-value="targetBranch = $event"
        />
      </div>
      <RinInput v-else v-model="targetBranch" :label="t('adminPlugins.targetBranchLabel')" />

      <div v-if="workflowOptions.length > 0" class="rin-field">
        <label for="plugin-target-workflow" class="rin-field-label">
          {{ t("adminPlugins.targetWorkflowLabel") }}
        </label>
        <RinSelect
          id="plugin-target-workflow"
          :model-value="targetWorkflow"
          :options="workflowOptions"
          @update:model-value="targetWorkflow = $event"
        />
      </div>
      <RinInput v-else v-model="targetWorkflow" :label="t('adminPlugins.targetWorkflowLabel')" />

      <RinRow :gap="2" justify="end">
        <RinButton variant="secondary" @click="open = false">
          {{ t("common.cancel") }}
        </RinButton>
        <RinButton variant="primary" :disabled="savingTarget || !targetRepo.trim()" @click="saveTarget">
          {{ t("common.save") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>
