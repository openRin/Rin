<script setup lang="ts">
import {
  type ImportResultDTO,
  LOCALE_LABELS,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  type UserDTO,
} from "@rin/contracts";
import { RinButton, RinCard } from "@rin/ui";
import { Upload } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";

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
  const [meRes, bootstrap] = await Promise.all([apiClient.getMe(), apiClient.getSiteBootstrap()]);
  me.value = meRes.user;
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
      err instanceof ApiClientError || err instanceof Error ? err.message : "Import failed";
  } finally {
    importing.value = false;
  }
}
</script>

<template>
  <AdminShell v-if="me" :user="me" title="Content Importer">
    <div class="space-y-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <RinButton
            :variant="activeTab === 'markdown' ? 'primary' : 'secondary'"
            size="sm"
            @click="activeTab = 'markdown'; result = null"
          >
            Markdown Frontmatter
          </RinButton>
          <RinButton
            :variant="activeTab === 'wordpress' ? 'primary' : 'secondary'"
            size="sm"
            @click="activeTab = 'wordpress'; result = null"
          >
            WordPress WXR (XML)
          </RinButton>
          <RinButton
            :variant="activeTab === 'rin-v0' ? 'primary' : 'secondary'"
            size="sm"
            @click="activeTab = 'rin-v0'; result = null"
          >
            Rin v0.3.x JSON
          </RinButton>
        </div>

        <select
          v-model="locale"
          class="h-9 rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] px-3 text-xs"
        >
          <option v-for="loc in SUPPORTED_LOCALES" :key="loc" :value="loc">
            {{ LOCALE_LABELS[loc] }} ({{ loc }})
          </option>
        </select>
      </div>

      <RinCard variant="elevated" padding="md" class="space-y-4">
        <label class="block text-xs font-medium text-[var(--rin-text-muted)]">
          Upload file(s) or paste raw content below:
        </label>
        <input
          type="file"
          :multiple="activeTab === 'markdown'"
          :accept="activeTab === 'markdown' ? '.md,.markdown,.txt' : activeTab === 'wordpress' ? '.xml' : '.json'"
          class="block text-xs text-[var(--rin-text-muted)]"
          @change="handleFileSelect"
        />

        <div v-if="activeTab === 'markdown'">
          <p v-if="mdFiles.length > 0" class="text-xs text-emerald-600 mb-2">
            {{ mdFiles.length }} Markdown file(s) ready for import.
          </p>
          <textarea
            v-model="mdText"
            rows="10"
            placeholder="---&#10;title: My Post&#10;slug: my-post&#10;tags: [rin, next]&#10;---&#10;Hello world..."
            class="w-full font-mono rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-bg)] p-3 text-xs"
          />
        </div>

        <textarea
          v-else-if="activeTab === 'wordpress'"
          v-model="wpXml"
          rows="10"
          placeholder="Paste WordPress WXR XML export..."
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
            <div class="font-semibold">Import completed:</div>
            <div>Entries: {{ result.importedEntries }} · Moments: {{ result.importedMoments }} · Friends: {{ result.importedFriends }} · Comments: {{ result.importedComments }} · Skipped: {{ result.skipped }}</div>
            <div v-if="result.errors.length > 0" class="text-[var(--rin-danger)]">
              Errors: {{ result.errors.join("; ") }}
            </div>
          </div>
        </RinCard>

        <div class="flex justify-end">
          <RinButton :disabled="importing" size="sm" @click="runImport">
            <Upload class="w-3.5 h-3.5" />
            <span>{{ importing ? "Importing..." : "Run Import" }}</span>
          </RinButton>
        </div>
      </RinCard>
    </div>
  </AdminShell>
</template>
