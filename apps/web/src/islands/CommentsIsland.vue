<script setup lang="ts">
import type { AuthMeResponse, CommentDTO, SupportedLocale, UserDTO } from "@rin/contracts";
import { createTranslator } from "@rin/i18n";
import {
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinDialog,
  RinGrid,
  RinInput,
  RinRow,
  RinTextarea,
  RinTurnstile,
  toast,
} from "@rin/ui";
import { Reply, Send } from "lucide-vue-next";
import { onMounted, onUnmounted, ref, watch } from "vue";

interface NewCommentItem extends CommentDTO {
  replyToName?: string;
}

const props = defineProps<{
  entryId: number;
  locale: SupportedLocale;
  turnstileSiteKey?: string;
}>();

const t = createTranslator(props.locale);

const dialogOpen = ref(false);
const submitting = ref(false);
const currentUser = ref<UserDTO | null>(null);
const authChecked = ref(false);

const guestName = ref("");
const guestEmail = ref("");
const guestWebsite = ref("");
const content = ref("");
const replyTo = ref<{ id: number; authorName: string } | null>(null);
const turnstileToken = ref("");
const turnstileResetKey = ref(0);
const newComments = ref<NewCommentItem[]>([]);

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

async function checkSessionOnce() {
  if (authChecked.value) return;
  authChecked.value = true;
  try {
    const res = await fetch("/api/v1/auth/me", { credentials: "include" });
    if (res.ok) {
      const data = (await res.json()) as AuthMeResponse;
      currentUser.value = data.user;
    }
  } catch {
    // Guest visitor
  }
}

function openDialog(targetReply: { id: number; authorName: string } | null = null) {
  replyTo.value = targetReply;
  dialogOpen.value = true;
  void checkSessionOnce();
}

function handleDocumentClick(event: Event) {
  const target = event.target as HTMLElement | null;
  if (!target) return;

  if (target.closest("[data-rin-new-comment]")) {
    openDialog(null);
    return;
  }

  const replyTrigger = target.closest<HTMLElement>("[data-rin-comment-reply-id]");
  if (!replyTrigger) return;
  const rawId = replyTrigger.dataset.rinCommentReplyId;
  const parsedId = rawId ? Number.parseInt(rawId, 10) : Number.NaN;
  if (!Number.isFinite(parsedId)) return;

  openDialog({
    id: parsedId,
    authorName: replyTrigger.dataset.rinCommentReplyName ?? "",
  });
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
  document.addEventListener("click", handleDocumentClick);
});

onUnmounted(() => {
  document.removeEventListener("click", handleDocumentClick);
});

watch([guestName, guestEmail, guestWebsite, content], saveDraft);

async function submitComment() {
  if (!content.value.trim()) return;

  submitting.value = true;
  try {
    const activeReply = replyTo.value;
    const res = await fetch("/api/v1/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        entryId: props.entryId,
        parentId: activeReply?.id ?? null,
        guestName: guestName.value.trim(),
        guestEmail: guestEmail.value.trim(),
        guestWebsite: guestWebsite.value.trim(),
        content: content.value.trim(),
        turnstileToken: turnstileToken.value,
      }),
    });

    const data = (await res.json()) as {
      comment?: CommentDTO;
      error?: { message?: string };
    };

    if (!res.ok) {
      toast.error(data.error?.message ?? t("common.error"));
      turnstileResetKey.value += 1;
      return;
    }

    content.value = "";
    replyTo.value = null;
    turnstileResetKey.value += 1;
    dialogOpen.value = false;

    try {
      localStorage.removeItem(draftKey);
    } catch {
      // Ignore storage errors
    }

    if (data.comment?.status === "pending") {
      toast.info(t("comments.pendingNotice"));
    } else if (data.comment) {
      toast.success(t("comments.approvedNotice"));
      newComments.value.push({
        ...data.comment,
        replyToName: activeReply?.authorName,
      });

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
    toast.error(err instanceof Error ? err.message : t("common.error"));
    turnstileResetKey.value += 1;
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="rin-comment-island">
    <RinDialog
      v-model:open="dialogOpen"
      :title="replyTo ? t('comments.replyingTo', { name: replyTo.authorName }) : t('comments.write')"
      size="md"
    >
      <form @submit.prevent="submitComment">
        <RinColumn :gap="3">
          <RinRow v-if="currentUser" :gap="2" align="center" justify="between" class="rin-comment-user-pill">
            <RinRow :gap="2" align="center">
              <span class="rin-avatar" data-size="sm">
                <img v-if="currentUser.avatarUrl" :src="currentUser.avatarUrl" :alt="currentUser.displayName" />
                <span v-else>{{ (currentUser.displayName || currentUser.username).slice(0, 1).toUpperCase() }}</span>
              </span>
              <span class="rin-text" data-size="xs" data-weight="medium">{{ currentUser.displayName }}</span>
              <RinBadge tone="accent">{{ t("comments.authorBadge") }}</RinBadge>
            </RinRow>
            <span class="rin-text" data-size="xs" data-tone="muted">{{ currentUser.email || `@${currentUser.username}` }}</span>
          </RinRow>

          <template v-else>
            <RinGrid :cols="2" :gap="3">
              <RinInput v-model="guestName" :label="t('comments.nameLabel')" required />
              <RinInput v-model="guestEmail" type="email" :label="t('comments.emailLabel')" />
            </RinGrid>
            <RinInput v-model="guestWebsite" type="url" :label="t('comments.websiteLabel')" placeholder="https://" />
          </template>

          <RinTextarea
            v-model="content"
            :rows="4"
            required
            :placeholder="t('comments.contentPlaceholder')"
          />

          <RinTurnstile
            v-if="turnstileSiteKey && currentUser?.role !== 'admin'"
            v-model="turnstileToken"
            :site-key="turnstileSiteKey"
            :reset-key="turnstileResetKey"
          />

          <RinRow :gap="2" justify="end">
            <RinButton type="button" variant="secondary" size="sm" @click="dialogOpen = false">
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton type="submit" size="sm" :disabled="submitting">
              <Send :size="14" />
              <span>{{ submitting ? t("comments.submitting") : t("comments.submit") }}</span>
            </RinButton>
          </RinRow>
        </RinColumn>
      </form>
    </RinDialog>

    <RinColumn v-if="newComments.length > 0" :gap="3" style="margin-bottom: 0.5rem;">
      <RinCard v-for="item in newComments" :key="item.id" variant="bordered" padding="sm">
        <RinColumn :gap="2">
          <RinRow :gap="2" align="center" justify="between" wrap>
            <RinRow :gap="2" align="center">
              <span class="rin-avatar" data-size="sm">
                <img v-if="item.authorAvatar" :src="item.authorAvatar" :alt="item.authorName" />
                <span v-else>{{ item.authorName.slice(0, 1).toUpperCase() }}</span>
              </span>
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
            </RinRow>

            <RinRow :gap="3" align="center">
              <time class="rin-text" data-size="xs" data-tone="muted">
                {{ item.createdAt.slice(0, 16).replace("T", " ") }}
              </time>
              <button
                type="button"
                class="rin-comment-reply-btn"
                @click="openDialog({ id: item.id, authorName: item.authorName })"
              >
                <Reply :size="12" />
                <span class="rin-text" data-size="xs" data-tone="muted">{{ t("comments.reply") }}</span>
              </button>
            </RinRow>
          </RinRow>

          <a
            v-if="item.replyToName && item.parentId"
            :href="`#comment-${item.parentId}`"
            class="rin-comment-parent-link"
          >
            {{ t("comments.replyingTo", { name: item.replyToName }) }}
          </a>

          <p class="rin-text rin-comment-body" data-size="sm">
            {{ item.content }}
          </p>
        </RinColumn>
      </RinCard>
    </RinColumn>
  </div>
</template>
