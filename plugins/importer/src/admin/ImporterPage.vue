<script setup lang="ts">
import { ApiClientError, coreApi, toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import type { ImportResultDTO } from "@openrin/blog-core/contracts";
import type { SupportedLocale } from "@openrin/contracts";
import {
  RinButton,
  RinCallout,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinFileUpload,
  RinRow,
  RinSegmented,
  RinSelect,
  RinTextarea,
  toast,
} from "@openrin/ui";
import { Download, Upload } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { importerApi } from "./api.ts";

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
  try {
    const bootstrap = await coreApi.getSiteBootstrap();
    locale.value = bootstrap.site.i18n.defaultLocale;
  } catch (err) {
    toastApiError(err, t("common.error"));
  }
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

  try {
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
  } catch (err) {
    clearFiles();
    toastApiError(err, t("adminImporter.importFailed"));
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
      result.value = await importerApi.importMarkdown({ items });
    } else if (activeTab.value === "wordpress") {
      result.value = await importerApi.importWordPress({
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
      result.value = await importerApi.importRinArchive(archiveFile.value, locale.value, {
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
      <RinSegmented
        :model-value="activeTab"
        :options="[
          { value: 'markdown', label: t('adminImporter.tabMarkdown') },
          { value: 'wordpress', label: t('adminImporter.tabWordPress') },
          { value: 'rin-archive', label: t('adminImporter.tabRinArchive') },
        ]"
        @update:model-value="switchTab($event as 'markdown' | 'wordpress' | 'rin-archive')"
      />

      <RinRow :gap="2" align="center">
        <div style="width: 10rem;">
          <RinSelect
            :model-value="locale"
            :options="localeSelectOptions"
            size="sm"
            @update:model-value="locale = $event as SupportedLocale"
          />
        </div>
        <RinButton as="a" :href="importerApi.exportBackupUrl" variant="secondary" size="sm">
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

        <RinCallout
          v-if="result"
          :tone="result.errors.length > 0 ? 'warning' : 'success'"
          :title="t('adminImporter.completed')"
          compact
        >
          <RinColumn :gap="1" class="rin-text" data-size="xs">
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
        </RinCallout>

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
