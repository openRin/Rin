<script setup lang="ts">
import type { AuthMeResponse, CommentDTO, SupportedLocale, UserDTO } from "@rin/contracts";
import { createTranslator } from "@rin/i18n";
import {
  RinBadge,
  RinButton,
  RinColumn,
  RinDialog,
  RinGrid,
  RinInput,
  RinRow,
  RinTextarea,
  RinTurnstile,
  toast,
} from "@rin/ui";
import { Send } from "lucide-vue-next";
import { onMounted, onUnmounted, ref, watch } from "vue";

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

function buildCommentElement(
  comment: CommentDTO,
  replyToName?: string,
  showReplyTarget = false,
): HTMLLIElement {
  const li = document.createElement("li");
  li.id = `comment-${comment.id}`;
  li.dataset.rinCommentItem = "";
  li.className = "rin-comment-item";

  const article = document.createElement("article");
  article.className = "rin-surface";
  article.dataset.variant = "bordered";
  article.dataset.padding = "sm";

  const col = document.createElement("div");
  col.className = "rin-column";
  col.dataset.gap = "2";

  const header = document.createElement("div");
  header.className = "rin-row";
  header.dataset.gap = "2";
  header.dataset.align = "center";
  header.dataset.justify = "between";
  header.dataset.wrap = "true";

  const left = document.createElement("div");
  left.className = "rin-row";
  left.dataset.gap = "2";
  left.dataset.align = "center";

  const avatar = document.createElement("span");
  avatar.className = "rin-avatar";
  avatar.dataset.size = "sm";
  if (comment.authorAvatar) {
    const img = document.createElement("img");
    img.src = comment.authorAvatar;
    img.alt = comment.authorName;
    img.loading = "lazy";
    avatar.append(img);
  } else {
    avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = (comment.authorName.trim().slice(0, 1) || "?").toUpperCase();
  }

  const authorMeta = document.createElement("div");
  authorMeta.className = "rin-row";
  authorMeta.dataset.gap = "2";
  authorMeta.dataset.align = "center";

  const nameSpan = document.createElement("span");
  nameSpan.className = "rin-text";
  nameSpan.dataset.tone = "default";
  nameSpan.dataset.size = "xs";
  nameSpan.dataset.weight = "medium";
  nameSpan.dataset.truncate = "true";
  nameSpan.textContent = comment.authorName;

  if (comment.authorWebsite && /^https?:\/\//i.test(comment.authorWebsite)) {
    const authorLink = document.createElement("a");
    authorLink.href = comment.authorWebsite;
    authorLink.target = "_blank";
    authorLink.rel = "noopener noreferrer";
    authorLink.className = "rin-comment-author-link";
    authorLink.append(nameSpan);
    authorMeta.append(authorLink);
  } else {
    authorMeta.append(nameSpan);
  }

  if (comment.isRegisteredUser) {
    const badge = document.createElement("span");
    badge.className = "rin-badge";
    badge.dataset.tone = "accent";
    badge.textContent = t("comments.authorBadge");
    authorMeta.append(badge);
  }

  left.append(avatar, authorMeta);

  const right = document.createElement("div");
  right.className = "rin-row";
  right.dataset.gap = "3";
  right.dataset.align = "center";

  const time = document.createElement("time");
  time.className = "rin-text";
  time.dataset.tone = "muted";
  time.dataset.size = "xs";
  time.textContent = comment.createdAt.slice(0, 16).replace("T", " ");

  const replyBtn = document.createElement("button");
  replyBtn.type = "button";
  replyBtn.className = "rin-comment-reply-btn";
  replyBtn.dataset.rinCommentReplyBtn = "";
  replyBtn.dataset.rinCommentReplyId = String(comment.id);
  replyBtn.dataset.rinCommentReplyName = comment.authorName;
  const replyLabel = document.createElement("span");
  replyLabel.className = "rin-text";
  replyLabel.dataset.tone = "muted";
  replyLabel.dataset.size = "xs";
  replyLabel.textContent = t("comments.reply");
  replyBtn.append(replyLabel);

  right.append(time, replyBtn);
  header.append(left, right);
  col.append(header);

  if (showReplyTarget && comment.parentId !== null && replyToName) {
    const parentLink = document.createElement("a");
    parentLink.href = `#comment-${comment.parentId}`;
    parentLink.className = "rin-comment-parent-link";
    parentLink.textContent = t("comments.repliedTo", { name: replyToName });
    col.append(parentLink);
  }

  const body = document.createElement("p");
  body.className = "rin-text rin-comment-body";
  body.dataset.tone = "default";
  body.dataset.size = "sm";
  body.dataset.rinCommentBody = "";
  body.textContent = comment.content;
  col.append(body);

  article.append(col);
  li.append(article);
  return li;
}

function appendCommentToThread(comment: CommentDTO, replyToName?: string) {
  if (comment.parentId !== null) {
    const parentLi = document.getElementById(`comment-${comment.parentId}`);
    if (parentLi) {
      let parentDepth = 0;
      let ancestor = parentLi.parentElement?.closest("[data-rin-comment-item]") ?? null;
      while (ancestor) {
        parentDepth += 1;
        ancestor = ancestor.parentElement?.closest("[data-rin-comment-item]") ?? null;
      }

      const newNode = buildCommentElement(comment, replyToName, parentDepth >= 1);
      let repliesOl = parentLi.querySelector<HTMLOListElement>(
        ":scope > [data-rin-comment-replies]",
      );
      if (!repliesOl) {
        repliesOl = document.createElement("ol");
        repliesOl.dataset.rinCommentReplies = "";
        repliesOl.dataset.gap = "3";
        repliesOl.className =
          parentDepth >= 1
            ? "rin-column rin-comment-replies rin-comment-replies-flat"
            : "rin-column rin-comment-replies";
        parentLi.append(repliesOl);
      }
      repliesOl.append(newNode);
      newNode.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
  }

  const newNode = buildCommentElement(comment);

  const emptyNode = document.querySelector<HTMLElement>("[data-rin-comments-empty]");
  if (emptyNode) {
    emptyNode.hidden = true;
  }

  let list = document.querySelector<HTMLOListElement>("[data-rin-static-comments]");
  if (!list) {
    const root = document.querySelector<HTMLElement>("[data-rin-comments-root]");
    if (root) {
      list = document.createElement("ol");
      list.dataset.rinStaticComments = "";
      list.dataset.gap = "4";
      list.className = "rin-column rin-comment-list";
      root.append(list);
    }
  }
  if (list) {
    list.append(newNode);
    newNode.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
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
  if (props.turnstileSiteKey && currentUser.value?.role !== "admin" && !turnstileToken.value) {
    toast.error(t("friends.turnstileRequired"));
    return;
  }

  submitting.value = true;
  try {
    const activeReply = replyTo.value;
    const res = await fetch("/api/v1/comments", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept-Language": props.locale,
        "X-Rin-Locale": props.locale,
      },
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
      appendCommentToThread(data.comment, activeReply?.authorName);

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
</template>
