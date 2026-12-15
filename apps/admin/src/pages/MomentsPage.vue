<script setup lang="ts">
import type { MomentDTO, UserDTO } from "@rin/contracts";
import { RinButton, RinCard, RinEmptyState, RinInput } from "@rin/ui";
import { Pencil, Send, Trash2 } from "lucide-vue-next";
import { onMounted, ref } from "vue";
import AdminShell from "../components/AdminShell.vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { compileMarkdownInBrowser } from "../lib/markdown-renderer.ts";

const me = ref<UserDTO | null>(null);
const items = ref<MomentDTO[]>([]);
const loading = ref(true);
const saving = ref(false);
const errorMsg = ref("");

const editingId = ref<number | null>(null);
const contentMd = ref("");
const mediaUrlsText = ref("");

async function load() {
  loading.value = true;
  errorMsg.value = "";
  try {
    const res = await apiClient.listMoments(50, 0);
    items.value = res.items;
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Failed to load moments";
  } finally {
    loading.value = false;
  }
}

onMounted(async () => {
  try {
    const meRes = await apiClient.getMe();
    me.value = meRes.user;
    await load();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Authentication failed";
    loading.value = false;
  }
});

function startEdit(m: MomentDTO) {
  editingId.value = m.id;
  contentMd.value = m.contentMd;
  mediaUrlsText.value = m.media.join(", ");
}

function resetForm() {
  editingId.value = null;
  contentMd.value = "";
  mediaUrlsText.value = "";
}

async function submit() {
  if (!contentMd.value.trim()) return;
  saving.value = true;
  errorMsg.value = "";
  try {
    const compiled = await compileMarkdownInBrowser(contentMd.value);
    const media = mediaUrlsText.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const payload = {
      contentMd: contentMd.value.trim(),
      renderedHtml: compiled.renderedHtml,
      media,
    };

    if (editingId.value) {
      await apiClient.updateMoment(editingId.value, payload);
    } else {
      await apiClient.createMoment(payload);
    }
    resetForm();
    await load();
  } catch (err) {
    errorMsg.value = err instanceof ApiClientError ? err.message : "Failed to save moment";
  } finally {
    saving.value = false;
  }
}

async function remove(id: number) {
  await apiClient.deleteMoment(id);
  await load();
}
</script>

<template>
  <AdminShell v-if="me" :user="me" title="Moments">
    <div class="space-y-6">
      <RinCard variant="elevated" padding="md">
        <form class="space-y-3" @submit.prevent="submit">
          <div class="text-xs font-semibold text-[var(--rin-text)]">
            {{ editingId ? `Editing Moment #${editingId}` : "Post a Quick Moment" }}
          </div>
          <textarea
            v-model="contentMd"
            rows="3"
            required
            placeholder="Write a short note in Markdown..."
            class="w-full rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-bg)] px-3 py-2 text-sm text-[var(--rin-text)] focus:outline-none focus:border-[var(--rin-accent)]"
          />
          <RinInput
            v-model="mediaUrlsText"
            label="Media URLs (optional, comma-separated)"
            placeholder="https://example.com/a.jpg"
          />
          <div class="flex items-center justify-end gap-2">
            <RinButton v-if="editingId" type="button" variant="secondary" size="sm" @click="resetForm">
              Cancel
            </RinButton>
            <RinButton type="submit" size="sm" :disabled="saving">
              <Send class="w-3.5 h-3.5" />
              <span>{{ editingId ? "Update" : "Publish Moment" }}</span>
            </RinButton>
          </div>
        </form>
      </RinCard>

      <p v-if="errorMsg" class="text-xs text-[var(--rin-danger)]">{{ errorMsg }}</p>

      <div v-if="loading" class="text-xs text-[var(--rin-text-muted)]">Loading...</div>
      <RinEmptyState v-else-if="items.length === 0" title="No moments posted yet" />

      <div v-else class="space-y-3">
        <RinCard v-for="m in items" :key="m.id" variant="elevated" padding="md">
          <div class="flex items-start justify-between gap-4">
            <div class="min-w-0 flex-1 space-y-2">
              <div class="text-xs text-[var(--rin-text-muted)]">
                {{ m.authorName }} · {{ m.createdAt.slice(0, 16).replace("T", " ") }}
              </div>
              <p class="text-sm text-[var(--rin-text)] whitespace-pre-wrap">{{ m.contentMd }}</p>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <RinButton size="sm" variant="ghost" @click="startEdit(m)">
                <Pencil class="w-3.5 h-3.5" />
              </RinButton>
              <RinButton size="sm" variant="ghost" @click="remove(m.id)">
                <Trash2 class="w-3.5 h-3.5 text-[var(--rin-danger)]" />
              </RinButton>
            </div>
          </div>
        </RinCard>
      </div>
    </div>
  </AdminShell>
</template>
