import {
  coreApi,
  toastApiError,
  useAdminI18n,
  useBatchSelection,
  useCachedList,
} from "@openrin/admin-runtime";
import type { FriendDTO, FriendStatus } from "@openrin/blog-core/contracts";
import { toast } from "@openrin/ui";
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { friendsApi } from "./api.ts";
import {
  extractHostedAvatarPrefixes,
  isExternalAvatarUrl,
  useFriendsActions,
} from "./use-friends-actions.ts";
import { useFriendsReorder } from "./use-friends-reorder.ts";

export const ADMIN_FRIENDS_PAGE_SIZE = 20;

export interface FriendFormState {
  name: string;
  siteUrl: string;
  avatarUrl: string;
  rssUrl: string;
  description: string;
  status: FriendStatus;
}

export function useFriendsPage() {
  const { t } = useAdminI18n();
  const route = useRoute();

  const highlightedId = computed(() => {
    const raw = route.query.highlight;
    const parsed = typeof raw === "string" ? Number.parseInt(raw, 10) : Number.NaN;
    return Number.isFinite(parsed) ? parsed : null;
  });

  const checking = ref(false);
  const localizingAvatars = ref(false);
  const savingFriend = ref(false);
  const dialogOpen = ref(false);
  const editingFriendId = ref<number | null>(null);
  const form = reactive<FriendFormState>({
    name: "",
    siteUrl: "",
    avatarUrl: "",
    rssUrl: "",
    description: "",
    status: "approved",
  });

  const noticeDialogOpen = ref(false);
  const noticeMd = ref("");
  const savingNotice = ref(false);

  const cachedSettings = coreApi.peekAdminSettings();
  const hostedAvatarPrefixes = ref<string[]>(extractHostedAvatarPrefixes(cachedSettings));
  if (cachedSettings) {
    noticeMd.value = String(
      (cachedSettings.sections.friends?.noticeMd as string | undefined) ?? "",
    );
  }

  const { items, loading, hasLoaded, load, optimisticRemove } = useCachedList<FriendDTO>({
    peek: () => friendsApi.peekAdminFriends()?.items,
    fetch: async (force = false) => {
      const [friendsRes, settingsRes] = await Promise.all([
        friendsApi.listAdminFriends(force),
        coreApi.getAdminSettings(),
      ]);
      noticeMd.value = String((settingsRes.sections.friends?.noticeMd as string | undefined) ?? "");
      hostedAvatarPrefixes.value = extractHostedAvatarPrefixes(settingsRes);
      return friendsRes.items;
    },
    errorMessage: () => t("adminFriends.loadFailed"),
  });

  const page = ref(1);
  const totalPages = computed(() =>
    Math.max(1, Math.ceil(items.value.length / ADMIN_FRIENDS_PAGE_SIZE)),
  );
  const pagedItems = computed(() => {
    const start = (page.value - 1) * ADMIN_FRIENDS_PAGE_SIZE;
    return items.value.slice(start, start + ADMIN_FRIENDS_PAGE_SIZE);
  });

  watch(
    () => items.value.length,
    () => {
      if (page.value > totalPages.value) page.value = totalPages.value;
    },
  );

  watch(
    [highlightedId, () => items.value.length],
    async ([id]) => {
      if (!id) return;
      const idx = items.value.findIndex((item) => item.id === id);
      if (idx !== -1) {
        page.value = Math.floor(idx / ADMIN_FRIENDS_PAGE_SIZE) + 1;
      }
      await nextTick();
      document
        .getElementById(`friend-${id}`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    },
    { immediate: true },
  );

  const batch = useBatchSelection(pagedItems, {
    isBusy: () => checking.value || localizingAvatars.value || reorder.reordering.value,
  });

  function goToPage(nextPage: number) {
    const clamped = Math.max(1, Math.min(totalPages.value, Math.floor(nextPage)));
    if (clamped === page.value) return;
    page.value = clamped;
    batch.clearSelection();
  }
  const reorder = useFriendsReorder({
    t,
    items,
    selecting: batch.selecting,
  });
  const canBatchApprove = computed(() =>
    batch.selectedItems.value.some((item) => item.status !== "approved"),
  );
  const canBatchReject = computed(() =>
    batch.selectedItems.value.some((item) => item.status !== "rejected"),
  );
  const canBatchLocalize = computed(() =>
    batch.selectedItems.value.some((item) =>
      isExternalAvatarUrl(item.avatarUrl, hostedAvatarPrefixes.value),
    ),
  );

  onMounted(() => load());

  function openCreateDialog() {
    editingFriendId.value = null;
    form.name = "";
    form.siteUrl = "";
    form.avatarUrl = "";
    form.rssUrl = "";
    form.description = "";
    form.status = "approved";
    dialogOpen.value = true;
  }

  function openEditDialog(f: FriendDTO) {
    editingFriendId.value = f.id;
    form.name = f.name;
    form.siteUrl = f.siteUrl;
    form.avatarUrl = f.avatarUrl;
    form.rssUrl = f.rssUrl ?? "";
    form.description = f.description;
    form.status = f.status;
    dialogOpen.value = true;
  }

  async function saveFriend() {
    if (savingFriend.value) return;
    savingFriend.value = true;
    const targetId = editingFriendId.value;
    try {
      const payload = {
        name: form.name.trim(),
        siteUrl: form.siteUrl.trim(),
        avatarUrl: form.avatarUrl.trim(),
        rssUrl: form.rssUrl.trim() ? form.rssUrl.trim() : null,
        description: form.description.trim(),
      };
      if (targetId !== null) {
        const res = await friendsApi.updateFriend(targetId, { ...payload, status: form.status });
        items.value = items.value.map((item) => (item.id === targetId ? res.friend : item));
        dialogOpen.value = false;
        toast.success(t("adminFriends.updateSuccess"));
      } else {
        await friendsApi.createFriend({ ...payload, status: "approved", sortOrder: 0 });
        dialogOpen.value = false;
        await load(true);
      }
    } catch (err) {
      toastApiError(
        err,
        t(targetId !== null ? "adminFriends.updateFailed" : "adminFriends.createFailed"),
      );
    } finally {
      savingFriend.value = false;
    }
  }

  async function saveNotice() {
    savingNotice.value = true;
    try {
      await coreApi.updateSiteSettings({ sections: { friends: { noticeMd: noticeMd.value } } });
      noticeDialogOpen.value = false;
      toast.success(t("adminFriends.noticeSaved"));
    } catch (err) {
      toastApiError(err, t("adminFriends.noticeSaveFailed"));
    } finally {
      savingNotice.value = false;
    }
  }

  async function setStatus(id: number, status: FriendStatus) {
    const idx = items.value.findIndex((item) => item.id === id);
    if (idx === -1) return;
    const prev = items.value[idx];
    if (!prev) return;
    items.value[idx] = { ...prev, status };
    try {
      await friendsApi.updateFriend(id, { status });
    } catch (err) {
      const currentIdx = items.value.findIndex((item) => item.id === id);
      if (currentIdx !== -1) items.value[currentIdx] = prev;
      toastApiError(err, t("common.error"));
    }
  }

  async function checkAllHealth() {
    checking.value = true;
    try {
      await friendsApi.checkFriendsHealth();
      await load(true);
    } finally {
      checking.value = false;
    }
  }

  const actions = useFriendsActions({
    t,
    items,
    batch,
    localizingAvatars,
    hostedAvatarPrefixes,
    openEditDialog,
    setStatus,
    optimisticRemove,
  });

  return {
    t,
    highlightedId,
    checking,
    localizingAvatars,
    savingFriend,
    dialogOpen,
    editingFriendId,
    form,
    noticeDialogOpen,
    noticeMd,
    savingNotice,
    page,
    totalPages,
    items,
    pagedItems,
    loading,
    hasLoaded,
    batch,
    canBatchApprove,
    canBatchReject,
    canBatchLocalize,
    goToPage,
    openCreateDialog,
    openEditDialog,
    saveFriend,
    saveNotice,
    setStatus,
    checkAllHealth,
    ...reorder,
    ...actions,
  };
}
