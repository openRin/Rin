<script setup lang="ts">
import { clearSession, coreApi, sessionState, useAdminI18n } from "@openrin/admin-runtime";
import {
  confirmDialog,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinImage,
} from "@openrin/ui";
import { LogOut, Pencil } from "lucide-vue-next";
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import ProfileDialog from "./ProfileDialog.vue";

const props = withDefaults(
  defineProps<{
    closeMobileNav?: () => void;
  }>(),
  {
    closeMobileNav: () => {},
  },
);

const router = useRouter();
const { t } = useAdminI18n();

const profileOpen = ref(false);
const user = computed(() => sessionState.user);
const roleLabel = computed(() => (user.value ? t(`adminUsers.role_${user.value.role}`) : ""));

function openProfile() {
  props.closeMobileNav();
  profileOpen.value = true;
}

async function handleLogout() {
  const ok = await confirmDialog({
    title: t("adminConfirm.signOutTitle"),
    description: t("adminConfirm.signOutDesc"),
    confirmLabel: t("auth.signOut"),
    cancelLabel: t("common.cancel"),
    tone: "danger",
  });
  if (!ok) return;
  await coreApi.logout();
  clearSession();
  await router.replace("/login");
}

const userMenuItems = computed<RinDropdownMenuItem[]>(() => [
  {
    id: "profile",
    label: t("adminProfile.title"),
    icon: Pencil,
    onSelect: openProfile,
  },
  {
    id: "logout",
    label: t("auth.signOut"),
    icon: LogOut,
    tone: "danger",
    onSelect: () => {
      void handleLogout();
    },
  },
]);
</script>

<template>
  <template v-if="user">
    <div class="admin-sidebar-footer">
      <button
        type="button"
        class="admin-profile-trigger"
        :title="t('adminProfile.title')"
        @click="openProfile"
      >
        <span class="rin-avatar" data-size="sm">
          <RinImage v-if="user.avatarUrl" :src="user.avatarUrl" :alt="user.displayName" size="xs" />
          <span v-else>{{ (user.displayName || user.username).slice(0, 1).toUpperCase() }}</span>
        </span>
        <RinColumn :gap="0" class="admin-user-meta">
          <span class="rin-text" data-size="xs" data-weight="medium" data-truncate="true">{{ user.displayName }}</span>
          <span class="rin-text" data-size="xs" data-tone="muted" data-truncate="true">@{{ user.username }} · {{ roleLabel }}</span>
        </RinColumn>
        <Pencil :size="13" class="admin-profile-trigger-icon" />
      </button>
      <RinDropdownMenu :items="userMenuItems" align="end" :aria-label="t('common.moreActions')" />
    </div>
    <ProfileDialog v-model:open="profileOpen" />
  </template>
</template>
