<script setup lang="ts">
import type { FriendDTO, SupportedLocale } from "@rin/contracts";
import { createTranslator } from "@rin/i18n";
import {
  RinButton,
  RinColumn,
  RinDialog,
  RinGrid,
  RinInput,
  RinRow,
  RinTurnstile,
  toast,
} from "@rin/ui";
import { ref } from "vue";

const props = defineProps<{
  locale: SupportedLocale;
  turnstileSiteKey?: string;
}>();

const t = createTranslator(props.locale);
const open = ref(false);
const submitting = ref(false);

const name = ref("");
const siteUrl = ref("");
const avatarUrl = ref("");
const rssUrl = ref("");
const description = ref("");
const turnstileToken = ref("");
const turnstileResetKey = ref(0);

async function submitApplication() {
  submitting.value = true;
  try {
    const res = await fetch("/api/v1/friends/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        name: name.value.trim(),
        siteUrl: siteUrl.value.trim(),
        avatarUrl: avatarUrl.value.trim(),
        rssUrl: rssUrl.value.trim() || null,
        description: description.value.trim(),
        turnstileToken: turnstileToken.value,
      }),
    });
    const data = (await res.json()) as { friend?: FriendDTO; error?: { message?: string } };
    if (!res.ok) {
      toast.error(data.error?.message ?? t("common.error"));
      turnstileResetKey.value += 1;
      return;
    }
    name.value = "";
    siteUrl.value = "";
    avatarUrl.value = "";
    rssUrl.value = "";
    description.value = "";
    turnstileResetKey.value += 1;
    open.value = false;
    toast.success(
      data.friend?.status === "approved" ? t("friends.applyApproved") : t("friends.applySuccess"),
    );
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t("common.error"));
    turnstileResetKey.value += 1;
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <RinColumn :gap="4" align="start" class="rin-friend-apply">
    <RinButton variant="secondary" size="sm" @click="open = true">
      {{ t("friends.applyToggle") }}
    </RinButton>

    <RinDialog v-model:open="open" :title="t('friends.applyTitle')" size="md">
      <form @submit.prevent="submitApplication">
        <RinColumn :gap="3">
          <RinGrid :cols="2" :gap="3">
            <RinInput v-model="name" required :placeholder="t('friends.nameLabel')" />
            <RinInput v-model="siteUrl" type="url" required :placeholder="t('friends.siteUrlLabel')" />
          </RinGrid>
          <RinGrid :cols="2" :gap="3">
            <RinInput v-model="avatarUrl" type="url" required :placeholder="t('friends.avatarUrlLabel')" />
            <RinInput v-model="rssUrl" type="url" :placeholder="t('friends.rssUrlLabel')" />
          </RinGrid>
          <RinInput v-model="description" :placeholder="t('friends.descLabel')" />

          <RinTurnstile
            v-if="turnstileSiteKey"
            v-model="turnstileToken"
            :site-key="turnstileSiteKey"
            :reset-key="turnstileResetKey"
          />

          <RinRow :gap="2" justify="end">
            <RinButton type="button" variant="secondary" size="sm" @click="open = false">
              {{ t("common.cancel") }}
            </RinButton>
            <RinButton type="submit" size="sm" :disabled="submitting">
              {{ t("friends.submitApply") }}
            </RinButton>
          </RinRow>
        </RinColumn>
      </form>
    </RinDialog>
  </RinColumn>
</template>
