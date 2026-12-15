<script setup lang="ts">
import type { CommentDTO, SupportedLocale } from "@rin/contracts";
import { createTranslator } from "@rin/i18n";
import { RinBadge, RinButton, RinCard, RinInput } from "@rin/ui";
import { MessageSquare, Reply } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";

const props = defineProps<{
  entryId: number;
  locale: SupportedLocale;
}>();

const t = createTranslator(props.locale);

const comments = ref<CommentDTO[]>([]);
const loading = ref(true);
const submitting = ref(false);
const errorMsg = ref("");
const statusMsg = ref("");

const guestName = ref("");
const guestEmail = ref("");
const guestWebsite = ref("");
const content = ref("");
const replyTo = ref<CommentDTO | null>(null);

const topLevelComments = computed(() => comments.value.filter((c) => c.parentId === null));

function getReplies(parentId: number): CommentDTO[] {
  return comments.value.filter((c) => c.parentId === parentId);
}

async function fetchComments() {
  loading.value = true;
  try {
    const res = await fetch(`/api/v1/comments?entryId=${props.entryId}`);
    if (res.ok) {
      const data = (await res.json()) as { items: CommentDTO[] };
      comments.value = data.items;
    }
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void fetchComments();
});

async function submitComment() {
  errorMsg.value = "";
  statusMsg.value = "";
  if (!content.value.trim()) return;

  submitting.value = true;
  try {
    const res = await fetch("/api/v1/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        entryId: props.entryId,
        parentId: replyTo.value?.id ?? null,
        guestName: guestName.value.trim(),
        guestEmail: guestEmail.value.trim(),
        guestWebsite: guestWebsite.value.trim(),
        content: content.value.trim(),
      }),
    });

    const data = (await res.json()) as {
      comment?: CommentDTO;
      error?: { message?: string };
    };

    if (!res.ok) {
      errorMsg.value = data.error?.message ?? t("common.error");
      return;
    }

    content.value = "";
    replyTo.value = null;
    if (data.comment?.status === "pending") {
      statusMsg.value = t("comments.pendingNotice");
    } else {
      statusMsg.value = t("comments.approvedNotice");
      await fetchComments();
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : t("common.error");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <section class="space-y-6">
    <div class="flex items-center gap-2">
      <MessageSquare class="w-4 h-4 text-[var(--rin-text-muted)]" />
      <h2 class="text-base font-semibold text-[var(--rin-text)]">
        {{ t("comments.title") }} ({{ comments.length }})
      </h2>
    </div>

    <RinCard variant="flat" padding="md">
      <form class="space-y-3" @submit.prevent="submitComment">
        <div
          v-if="replyTo"
          class="flex items-center justify-between text-xs bg-[var(--rin-surface)] px-3 py-2 rounded-[var(--rin-radius-sm)] border border-[var(--rin-border)]"
        >
          <span>{{ t("comments.replyingTo", { name: replyTo.authorName }) }}</span>
          <button
            type="button"
            class="underline text-[var(--rin-text-muted)] hover:text-[var(--rin-text)]"
            @click="replyTo = null"
          >
            {{ t("comments.cancelReply") }}
          </button>
        </div>

        <div class="grid gap-3 sm:grid-cols-3">
          <RinInput v-model="guestName" :placeholder="t('comments.nameLabel')" />
          <RinInput v-model="guestEmail" type="email" :placeholder="t('comments.emailLabel')" />
          <RinInput v-model="guestWebsite" type="url" :placeholder="t('comments.websiteLabel')" />
        </div>

        <textarea
          v-model="content"
          rows="3"
          required
          :placeholder="t('comments.contentPlaceholder')"
          class="w-full rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-bg)] px-3 py-2 text-sm text-[var(--rin-text)] focus:outline-none focus:border-[var(--rin-accent)]"
        />

        <div v-if="errorMsg" class="text-xs text-[var(--rin-danger)]">{{ errorMsg }}</div>
        <div v-if="statusMsg" class="text-xs text-[var(--rin-success)]">{{ statusMsg }}</div>

        <div class="flex justify-end">
          <RinButton type="submit" size="sm" :disabled="submitting">
            {{ submitting ? t("comments.submitting") : t("comments.submit") }}
          </RinButton>
        </div>
      </form>
    </RinCard>

    <div v-if="loading" class="text-xs text-[var(--rin-text-muted)]">
      {{ t("common.loading") }}
    </div>

    <div v-else-if="comments.length === 0" class="text-xs text-[var(--rin-text-muted)]">
      {{ t("comments.empty") }}
    </div>

    <div v-else class="space-y-4">
      <RinCard v-for="item in topLevelComments" :key="item.id" variant="elevated" padding="md">
        <div class="flex items-center justify-between gap-2 text-xs">
          <div class="flex items-center gap-2 font-medium text-[var(--rin-text)]">
            <a
              v-if="item.authorWebsite"
              :href="item.authorWebsite"
              target="_blank"
              rel="noopener noreferrer"
              class="hover:underline"
            >
              {{ item.authorName }}
            </a>
            <span v-else>{{ item.authorName }}</span>
            <RinBadge v-if="item.isRegisteredUser" tone="accent">Author</RinBadge>
          </div>
          <div class="flex items-center gap-3 text-[var(--rin-text-muted)]">
            <time>{{ item.createdAt.slice(0, 16).replace("T", " ") }}</time>
            <button
              type="button"
              class="inline-flex items-center gap-1 hover:text-[var(--rin-text)]"
              @click="replyTo = item"
            >
              <Reply class="w-3 h-3" />
              <span>{{ t("comments.reply") }}</span>
            </button>
          </div>
        </div>
        <p class="mt-2 text-sm text-[var(--rin-text)] whitespace-pre-wrap break-words">{{ item.content }}</p>

        <div
          v-if="getReplies(item.id).length > 0"
          class="mt-3 pl-4 border-l-2 border-[var(--rin-border)] space-y-3"
        >
          <div v-for="reply in getReplies(item.id)" :key="reply.id" class="text-sm">
            <div class="flex items-center justify-between text-xs text-[var(--rin-text-muted)]">
              <span class="font-medium text-[var(--rin-text)]">{{ reply.authorName }}</span>
              <time>{{ reply.createdAt.slice(0, 16).replace("T", " ") }}</time>
            </div>
            <p class="mt-1 text-sm text-[var(--rin-text)] whitespace-pre-wrap break-words">{{ reply.content }}</p>
          </div>
        </div>
      </RinCard>
    </div>
  </section>
</template>
