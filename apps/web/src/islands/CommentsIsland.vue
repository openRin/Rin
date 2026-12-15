<script setup lang="ts">
import type { CommentDTO, SupportedLocale } from "@rin/contracts";
import { createTranslator } from "@rin/i18n";
import {
  RinAlert,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinGrid,
  RinInput,
  RinRow,
  RinTextarea,
} from "@rin/ui";
import { onMounted, onUnmounted, ref, watch } from "vue";

const props = defineProps<{
  entryId: number;
  locale: SupportedLocale;
}>();

const t = createTranslator(props.locale);

const submitting = ref(false);
const errorMsg = ref("");
const statusMsg = ref("");

const guestName = ref("");
const guestEmail = ref("");
const guestWebsite = ref("");
const content = ref("");
const replyTo = ref<{ id: number; authorName: string } | null>(null);
const newComments = ref<CommentDTO[]>([]);

const formRef = ref<HTMLFormElement | null>(null);
const textareaWrapRef = ref<HTMLElement | null>(null);

const draftKey = `rin-comment-draft-${props.entryId}`;

function saveDraft() {
  try {
    const payload = {
      guestName: guestName.value,
      guestEmail: guestEmail.value,
      guestWebsite: guestWebsite.value,
      content: content.value,
    };
    if (!payload.guestName && !payload.guestEmail && !payload.guestWebsite && !payload.content) {
      localStorage.removeItem(draftKey);
      return;
    }
    localStorage.setItem(draftKey, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or sandbox restrictions
  }
}

function handleStaticReplyClick(event: Event) {
  const target = event.target as HTMLElement | null;
  const trigger = target?.closest<HTMLElement>("[data-rin-comment-reply-id]");
  if (!trigger) return;

  const rawId = trigger.dataset.rinCommentReplyId;
  const parsedId = rawId ? Number.parseInt(rawId, 10) : Number.NaN;
  if (!Number.isFinite(parsedId)) return;

  replyTo.value = {
    id: parsedId,
    authorName: trigger.dataset.rinCommentReplyName ?? "",
  };
  formRef.value?.scrollIntoView({ behavior: "smooth", block: "center" });
  textareaWrapRef.value?.querySelector("textarea")?.focus();
}

onMounted(() => {
  try {
    const raw = localStorage.getItem(draftKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<string, string>>;
      guestName.value = parsed.guestName ?? "";
      guestEmail.value = parsed.guestEmail ?? "";
      guestWebsite.value = parsed.guestWebsite ?? "";
      content.value = parsed.content ?? "";
    }
  } catch {
    // Ignore corrupted draft data
  }
  document.addEventListener("click", handleStaticReplyClick);
});

onUnmounted(() => {
  document.removeEventListener("click", handleStaticReplyClick);
});

watch([guestName, guestEmail, guestWebsite, content], saveDraft);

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
    try {
      localStorage.removeItem(draftKey);
    } catch {
      // Ignore storage errors
    }

    if (data.comment?.status === "pending") {
      statusMsg.value = t("comments.pendingNotice");
    } else if (data.comment) {
      statusMsg.value = t("comments.approvedNotice");
      newComments.value.push(data.comment);

      const emptyNode = document.querySelector<HTMLElement>("[data-rin-comments-empty]");
      if (emptyNode) {
        emptyNode.hidden = true;
      }
      const countNode = document.querySelector<HTMLElement>("[data-rin-comments-count]");
      if (countNode) {
        const currentCount = Number.parseInt(countNode.textContent ?? "0", 10) || 0;
        countNode.textContent = String(currentCount + 1);
      }
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : t("common.error");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <RinColumn :gap="4" class="rin-comment-form">
    <RinCard variant="flat" padding="md">
      <form ref="formRef" @submit.prevent="submitComment">
        <RinColumn :gap="3">
          <RinRow v-if="replyTo" :gap="2" align="center" justify="between" class="rin-comment-reply-banner">
            <span>{{ t("comments.replyingTo", { name: replyTo.authorName }) }}</span>
            <button type="button" class="rin-comment-cancel-reply" @click="replyTo = null">
              {{ t("comments.cancelReply") }}
            </button>
          </RinRow>

          <RinGrid :cols="3" :gap="3">
            <RinInput v-model="guestName" :placeholder="t('comments.nameLabel')" />
            <RinInput v-model="guestEmail" type="email" :placeholder="t('comments.emailLabel')" />
            <RinInput v-model="guestWebsite" type="url" :placeholder="t('comments.websiteLabel')" />
          </RinGrid>

          <div ref="textareaWrapRef">
            <RinTextarea
              v-model="content"
              :rows="3"
              required
              :placeholder="t('comments.contentPlaceholder')"
            />
          </div>

          <RinAlert v-if="errorMsg" tone="error">{{ errorMsg }}</RinAlert>
          <RinAlert v-if="statusMsg" tone="success">{{ statusMsg }}</RinAlert>

          <RinRow justify="end">
            <RinButton type="submit" size="sm" :disabled="submitting">
              {{ submitting ? t("comments.submitting") : t("comments.submit") }}
            </RinButton>
          </RinRow>
        </RinColumn>
      </form>
    </RinCard>

    <RinColumn v-if="newComments.length > 0" :gap="3">
      <RinCard v-for="item in newComments" :key="item.id" variant="elevated" padding="md">
        <RinColumn :gap="2">
          <RinRow :gap="2" align="center" justify="between">
            <RinRow :gap="2" align="center" class="rin-text" data-size="xs" data-weight="medium">
              <a
                v-if="item.authorWebsite"
                :href="item.authorWebsite"
                target="_blank"
                rel="noopener noreferrer"
                class="rin-comment-author-link"
              >
                {{ item.authorName }}
              </a>
              <span v-else>{{ item.authorName }}</span>
              <RinBadge v-if="item.isRegisteredUser" tone="accent">{{ t("comments.authorBadge") }}</RinBadge>
            </RinRow>
            <time class="rin-text" data-size="xs" data-tone="muted">
              {{ item.createdAt.slice(0, 16).replace("T", " ") }}
            </time>
          </RinRow>
          <p class="rin-text" data-size="sm" style="white-space: pre-wrap; word-break: break-word;">
            {{ item.content }}
          </p>
        </RinColumn>
      </RinCard>
    </RinColumn>
  </RinColumn>
</template>
