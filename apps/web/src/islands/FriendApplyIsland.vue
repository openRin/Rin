<script setup lang="ts">
import type { FriendDTO, SupportedLocale } from "@rin/contracts";
import { createTranslator } from "@rin/i18n";
import { RinAlert, RinButton, RinCard, RinColumn, RinGrid, RinInput, RinRow } from "@rin/ui";
import { ref } from "vue";

const props = defineProps<{
  locale: SupportedLocale;
}>();

const t = createTranslator(props.locale);
const open = ref(false);
const submitting = ref(false);
const errorMsg = ref("");
const successMsg = ref("");

const name = ref("");
const siteUrl = ref("");
const avatarUrl = ref("");
const rssUrl = ref("");
const description = ref("");

async function submitApplication() {
  errorMsg.value = "";
  successMsg.value = "";
  submitting.value = true;
  try {
    const res = await fetch("/api/v1/friends/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: name.value.trim(),
        siteUrl: siteUrl.value.trim(),
        avatarUrl: avatarUrl.value.trim(),
        rssUrl: rssUrl.value.trim() || null,
        description: description.value.trim(),
      }),
    });
    const data = (await res.json()) as { friend?: FriendDTO; error?: { message?: string } };
    if (!res.ok) {
      errorMsg.value = data.error?.message ?? t("common.error");
      return;
    }
    name.value = "";
    siteUrl.value = "";
    avatarUrl.value = "";
    rssUrl.value = "";
    description.value = "";
    successMsg.value =
      data.friend?.status === "approved" ? t("friends.applyApproved") : t("friends.applySuccess");
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : t("common.error");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <RinColumn :gap="4" align="start" class="rin-friend-apply">
    <RinButton variant="secondary" size="sm" @click="open = !open">
      {{ t("friends.applyToggle") }}
    </RinButton>

    <RinCard v-if="open" variant="elevated" padding="md" style="width: 100%;">
      <form @submit.prevent="submitApplication">
        <RinColumn :gap="3">
          <h2 class="rin-text" data-size="sm" data-weight="semibold">{{ t("friends.applyTitle") }}</h2>
          <RinGrid :cols="2" :gap="3">
            <RinInput v-model="name" required :placeholder="t('friends.nameLabel')" />
            <RinInput v-model="siteUrl" type="url" required :placeholder="t('friends.siteUrlLabel')" />
          </RinGrid>
          <RinGrid :cols="2" :gap="3">
            <RinInput v-model="avatarUrl" type="url" required :placeholder="t('friends.avatarUrlLabel')" />
            <RinInput v-model="rssUrl" type="url" :placeholder="t('friends.rssUrlLabel')" />
          </RinGrid>
          <RinInput v-model="description" :placeholder="t('friends.descLabel')" />

          <RinAlert v-if="errorMsg" tone="error">{{ errorMsg }}</RinAlert>
          <RinAlert v-if="successMsg" tone="success">{{ successMsg }}</RinAlert>

          <RinRow justify="end">
            <RinButton type="submit" size="sm" :disabled="submitting">
              {{ t("friends.submitApply") }}
            </RinButton>
          </RinRow>
        </RinColumn>
      </form>
    </RinCard>
  </RinColumn>
</template>
