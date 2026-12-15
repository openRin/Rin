<script setup lang="ts">
import type { ImportResultDTO, SupportedLocale, UserDTO } from "@rin/contracts";
import { RinButton, RinCard, RinSelect } from "@rin/ui";
import { Upload } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { ensureCurrentUser } from "../lib/session.ts";

const { localeSelectOptions, t } = useAdminI18n();
const me = ref<UserDTO | null>(null);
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
  const [currentUser, bootstrap] = await Promise.all([
    ensureCurrentUser(),
    apiClient.getSiteBootstrap(),
  ]);
  me.value = currentUser;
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
  <AdminShell v-if="me" :user="me" :title="t('adminImporter.title')">
    <div class="space-y-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2">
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
        </div>

        <div class="w-40">
          <RinSelect
            :model-value="locale"
            :options="localeSelectOptions"
            size="sm"
            @update:model-value="locale = $event as SupportedLocale"
          />
        </div>
      </div>

      <RinCard variant="elevated" padding="md" class="space-y-4">
        <input
          type="file"
          :multiple="activeTab === 'markdown'"
          :accept="activeTab === 'markdown' ? '.md,.markdown,.txt' : activeTab === 'wordpress' ? '.xml' : '.json'"
          class="block text-xs text-[var(--rin-text-muted)]"
          @change="handleFileSelect"
        />

        <div v-if="activeTab === 'markdown'">
          <p v-if="mdFiles.length > 0" class="text-xs text-emerald-600 mb-2">
            {{ t("adminImporter.filesReady", { count: mdFiles.length }) }}
          </p>
          <textarea
            v-model="mdText"
            rows="10"
            :placeholder="t('adminImporter.mdPlaceholder')"
            class="w-full font-mono rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-bg)] p-3 text-xs"
          />
        </div>

        <textarea
          v-else-if="activeTab === 'wordpress'"
          v-model="wpXml"
          rows="10"
          :placeholder="t('adminImporter.wpPlaceholder')"
          class="w-full font-mono rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-bg)] p-3 text-xs"
        />

        <textarea
          v-else
          v-model="rinJson"
          rows="10"
          placeholder='{"feeds": [...], "friends": [...], "moments": [...], "comments": [...]}'
          class="w-full font-mono rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-bg)] p-3 text-xs"
        />

        <p v-if="errorMsg" class="text-xs text-[var(--rin-danger)]">{{ errorMsg }}</p>

        <RinCard v-if="result" variant="flat" padding="sm">
          <div class="text-xs space-y-1">
            <div class="font-semibold">{{ t("adminImporter.completed") }}</div>
            <div>
              {{
                t("adminImporter.summaryLine", {
                  entries: result.importedEntries,
                  moments: result.importedMoments,
                  friends: result.importedFriends,
                  comments: result.importedComments,
                  skipped: result.skipped,
                })
              }}
            </div>
            <div v-if="result.errors.length > 0" class="text-[var(--rin-danger)]">
              {{ t("adminImporter.errorsPrefix") }}{{ result.errors.join("; ") }}
            </div>
          </div>
        </RinCard>

        <div class="flex justify-end">
          <RinButton :disabled="importing" size="sm" @click="runImport">
            <Upload class="w-3.5 h-3.5" />
            <span>{{ importing ? t("adminImporter.importing") : t("adminImporter.runImport") }}</span>
          </RinButton>
        </div>
      </RinCard>
    </div>
  </AdminShell>
</template>
