<script setup lang="ts">
import type { ImportResultDTO, SupportedLocale } from "@openrin/contracts";
import {
  RinButton,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinFileUpload,
  RinRow,
  RinSelect,
  RinTextarea,
  toast,
} from "@openrin/ui";
import { Download, Upload } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const { localeSelectOptions, t } = useAdminI18n();
const activeTab = ref<"markdown" | "wordpress" | "rin-archive">("markdown");
const locale = ref<SupportedLocale>("zh-CN");
const importing = ref(false);
const result = ref<ImportResultDTO | null>(null);

const selectedFiles = ref<File[]>([]);
const mdText = ref("");
const mdFiles = ref<Array<{ filename: string; content: string }>>([]);
const wpXml = ref("");
const archiveFile = ref<File | null>(null);
const includeEntries = ref(true);
const includeMoments = ref(true);
const includeFriends = ref(true);
const includeComments = ref(true);

const acceptAttr = computed(() => {
  if (activeTab.value === "markdown") return ".md,.markdown,.txt";
  if (activeTab.value === "wordpress") return ".xml";
  return ".zip";
});

onMounted(async () => {
  const bootstrap = await apiClient.getSiteBootstrap();
  locale.value = bootstrap.site.i18n.defaultLocale;
});

function switchTab(tab: "markdown" | "wordpress" | "rin-archive") {
  activeTab.value = tab;
  result.value = null;
  selectedFiles.value = [];
  archiveFile.value = null;
}

async function handleFileSelect(files: File[]) {
  if (files.length === 0) return;
  selectedFiles.value = files;

  if (activeTab.value === "markdown") {
    const loaded: Array<{ filename: string; content: string }> = [];
    for (const file of files) {
      loaded.push({ filename: file.name, content: await file.text() });
    }
    mdFiles.value = loaded;
    toast.success(t("adminImporter.filesReady", { count: loaded.length }));
  } else if (activeTab.value === "wordpress") {
    wpXml.value = await files[0]!.text();
  } else {
    archiveFile.value = files[0] ?? null;
  }
}

function clearFiles() {
  selectedFiles.value = [];
  mdFiles.value = [];
  archiveFile.value = null;
}

async function runImport() {
  importing.value = true;
  result.value = null;

  try {
    if (activeTab.value === "markdown") {
      const items =
        mdFiles.value.length > 0
          ? mdFiles.value.map((f) => ({ ...f, locale: locale.value }))
          : [{ filename: "pasted.md", content: mdText.value, locale: locale.value }];
      result.value = await apiClient.importMarkdown({ items });
    } else if (activeTab.value === "wordpress") {
      result.value = await apiClient.importWordPress({
        xml: wpXml.value,
        locale: locale.value,
      });
    } else {
      if (!archiveFile.value) {
        throw new Error(t("adminImporter.archiveMissing"));
      }
      if (
        !includeEntries.value &&
        !includeMoments.value &&
        !includeFriends.value &&
        !includeComments.value
      ) {
        throw new Error(t("adminImporter.selectAtLeastOne"));
      }
      result.value = await apiClient.importRinArchive(archiveFile.value, locale.value, {
        includeEntries: includeEntries.value,
        includeMoments: includeMoments.value,
        includeFriends: includeFriends.value,
        includeComments: includeComments.value,
      });
    }
    toast.success(t("adminImporter.completed"));
  } catch (err) {
    toast.error(
      err instanceof ApiClientError || err instanceof Error
        ? err.message
        : t("adminImporter.importFailed"),
    );
  } finally {
    importing.value = false;
  }
}
</script>

<template>
  <RinColumn :gap="5">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <RinRow :gap="2" align="center">
        <RinButton
          :variant="activeTab === 'markdown' ? 'primary' : 'secondary'"
          size="sm"
          @click="switchTab('markdown')"
        >
          {{ t("adminImporter.tabMarkdown") }}
        </RinButton>
        <RinButton
          :variant="activeTab === 'wordpress' ? 'primary' : 'secondary'"
          size="sm"
          @click="switchTab('wordpress')"
        >
          {{ t("adminImporter.tabWordPress") }}
        </RinButton>
        <RinButton
          :variant="activeTab === 'rin-archive' ? 'primary' : 'secondary'"
          size="sm"
          @click="switchTab('rin-archive')"
        >
          {{ t("adminImporter.tabRinArchive") }}
        </RinButton>
      </RinRow>

      <RinRow :gap="2" align="center">
        <div style="width: 10rem;">
          <RinSelect
            :model-value="locale"
            :options="localeSelectOptions"
            size="sm"
            @update:model-value="locale = $event as SupportedLocale"
          />
        </div>
        <RinButton as="a" :href="apiClient.exportBackupUrl" variant="secondary" size="sm">
          <Download :size="14" />
          <span>{{ t("adminImporter.exportBackup") }}</span>
        </RinButton>
      </RinRow>
    </RinRow>

    <RinCard variant="elevated" padding="md">
      <RinColumn :gap="4">
        <RinFileUpload
          variant="dropzone"
          :accept="acceptAttr"
          :multiple="activeTab === 'markdown'"
          :disabled="importing"
          :files="selectedFiles"
          :label="t('adminImporter.uploadDropHint')"
          :hint="activeTab === 'rin-archive' ? t('adminImporter.archiveHint') : undefined"
          @select="handleFileSelect"
          @clear="clearFiles"
        />

        <RinColumn v-if="activeTab === 'markdown'" :gap="2">
          <RinTextarea
            v-model="mdText"
            :rows="10"
            :placeholder="t('adminImporter.mdPlaceholder')"
            class="admin-mono-textarea"
          />
        </RinColumn>

        <RinTextarea
          v-else-if="activeTab === 'wordpress'"
          v-model="wpXml"
          :rows="10"
          :placeholder="t('adminImporter.wpPlaceholder')"
          class="admin-mono-textarea"
        />

        <RinColumn v-else :gap="2">
          <span class="rin-field-label">{{ t("adminImporter.selectScopes") }}</span>
          <RinRow :gap="5" wrap>
            <RinCheckbox
              id="imp-entries"
              v-model="includeEntries"
              :label="t('adminImporter.scopeEntries')"
              :disabled="importing"
            />
            <RinCheckbox
              id="imp-moments"
              v-model="includeMoments"
              :label="t('adminImporter.scopeMoments')"
              :disabled="importing"
            />
            <RinCheckbox
              id="imp-friends"
              v-model="includeFriends"
              :label="t('adminImporter.scopeFriends')"
              :disabled="importing"
            />
            <RinCheckbox
              id="imp-comments"
              v-model="includeComments"
              :label="t('adminImporter.scopeComments')"
              :disabled="importing"
            />
          </RinRow>
        </RinColumn>

        <RinCard v-if="result" variant="flat" padding="sm">
          <RinColumn :gap="1" class="rin-text" data-size="xs">
            <span class="rin-text" data-weight="semibold">{{ t("adminImporter.completed") }}</span>
            <span>
              {{
                t("adminImporter.summaryLine", {
                  entries: result.importedEntries,
                  moments: result.importedMoments,
                  friends: result.importedFriends,
                  comments: result.importedComments,
                  skipped: result.skipped,
                })
              }}
            </span>
            <span v-if="result.importedMedia" class="rin-text" data-tone="muted">
              {{ t("adminImporter.mediaLine", { count: result.importedMedia }) }}
            </span>
            <span v-if="result.errors.length > 0" class="rin-text" data-tone="danger">
              {{ t("adminImporter.errorsPrefix") }}{{ result.errors.join("; ") }}
            </span>
          </RinColumn>
        </RinCard>

        <RinRow justify="end">
          <RinButton :disabled="importing" size="sm" @click="runImport">
            <Upload :size="14" />
            <span>{{ importing ? t("adminImporter.importing") : t("adminImporter.runImport") }}</span>
          </RinButton>
        </RinRow>
      </RinColumn>
    </RinCard>
  </RinColumn>
</template>
