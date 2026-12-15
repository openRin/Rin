<script setup lang="ts">
import type { ImportResultDTO, SupportedLocale } from "@rin/contracts";
import { RinAlert, RinButton, RinCard, RinColumn, RinRow, RinSelect, RinTextarea } from "@rin/ui";
import { Upload } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";

const { localeSelectOptions, t } = useAdminI18n();
const activeTab = ref<"markdown" | "wordpress" | "rin-v0">("markdown");
const locale = ref<SupportedLocale>("zh-CN");
const importing = ref(false);
const errorMsg = ref("");
const result = ref<ImportResultDTO | null>(null);

const mdText = ref("");
const mdFiles = ref<Array<{ filename: string; content: string }>>([]);
const wpXml = ref("");
const rinJson = ref("");

onMounted(async () => {
  const bootstrap = await apiClient.getSiteBootstrap();
  locale.value = bootstrap.site.i18n.defaultLocale;
});

async function handleFileSelect(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = input.files;
  if (!files || files.length === 0) return;

  if (activeTab.value === "markdown") {
    const loaded: Array<{ filename: string; content: string }> = [];
    for (const file of files) {
      loaded.push({ filename: file.name, content: await file.text() });
    }
    mdFiles.value = loaded;
  } else if (activeTab.value === "wordpress") {
    wpXml.value = await files[0]!.text();
  } else {
    rinJson.value = await files[0]!.text();
  }
}

async function runImport() {
  importing.value = true;
  errorMsg.value = "";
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
      const parsed = JSON.parse(rinJson.value) as Record<string, unknown>;
      result.value = await apiClient.importRinV0({
        data: parsed,
        locale: locale.value,
      });
    }
  } catch (err) {
    errorMsg.value =
      err instanceof ApiClientError || err instanceof Error
        ? err.message
        : t("adminImporter.importFailed");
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
          @click="activeTab = 'markdown'; result = null"
        >
          {{ t("adminImporter.tabMarkdown") }}
        </RinButton>
        <RinButton
          :variant="activeTab === 'wordpress' ? 'primary' : 'secondary'"
          size="sm"
          @click="activeTab = 'wordpress'; result = null"
        >
          {{ t("adminImporter.tabWordPress") }}
        </RinButton>
        <RinButton
          :variant="activeTab === 'rin-v0' ? 'primary' : 'secondary'"
          size="sm"
          @click="activeTab = 'rin-v0'; result = null"
        >
          {{ t("adminImporter.tabRinV0") }}
        </RinButton>
      </RinRow>

      <div style="width: 10rem;">
        <RinSelect
          :model-value="locale"
          :options="localeSelectOptions"
          size="sm"
          @update:model-value="locale = $event as SupportedLocale"
        />
      </div>
    </RinRow>

    <RinCard variant="elevated" padding="md">
      <RinColumn :gap="4">
        <input
          type="file"
          :multiple="activeTab === 'markdown'"
          :accept="activeTab === 'markdown' ? '.md,.markdown,.txt' : activeTab === 'wordpress' ? '.xml' : '.json'"
          class="rin-text"
          data-size="xs"
          data-tone="muted"
          @change="handleFileSelect"
        />

        <RinColumn v-if="activeTab === 'markdown'" :gap="2">
          <RinAlert v-if="mdFiles.length > 0" tone="success">
            {{ t("adminImporter.filesReady", { count: mdFiles.length }) }}
          </RinAlert>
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

        <RinTextarea
          v-else
          v-model="rinJson"
          :rows="10"
          placeholder='{"feeds": [...], "friends": [...], "moments": [...], "comments": [...]}'
          class="admin-mono-textarea"
        />

        <RinAlert v-if="errorMsg" tone="error">{{ errorMsg }}</RinAlert>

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
            <span v-if="result.errors.length > 0" class="rin-text" data-tone="danger">
              {{ t("adminImporter.errorsPrefix") }}{{ result.errors.join("; ") }}
            </span>
          </RinColumn>
        </RinCard>

        <RinRow justify="end">
          <RinButton :disabled="importing" size="sm" @click="runImport">
            <Upload width="14" height="14" />
            <span>{{ importing ? t("adminImporter.importing") : t("adminImporter.runImport") }}</span>
          </RinButton>
        </RinRow>
      </RinColumn>
    </RinCard>
  </RinColumn>
</template>
