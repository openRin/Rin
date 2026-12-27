import {
  coreApi,
  toastApiError,
  useAdminI18n,
  useBatchSelection,
  useCachedList,
} from "@openrin/admin-runtime";
import { useAdminPaginatedList } from "@openrin/blog-admin";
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
import { computeFriendPage, useFriendsReorder } from "./use-friends-reorder.ts";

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
  const compressingAvatars = ref(false);
  const compressProgress = ref<{ done: number; total: number } | null>(null);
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

  const moveDialogOpen = ref(false);
  const movingFriendId = ref<number | null>(null);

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

  let clearSelection: () => void = () => {};
  const { page, totalPages, pagedItems, goToPage } = useAdminPaginatedList<FriendDTO>({
    pageSize: ADMIN_FRIENDS_PAGE_SIZE,
    sourceItems: items,
    onPageChange: () => clearSelection(),
  });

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
    isBusy: () =>
      checking.value ||
      localizingAvatars.value ||
      compressingAvatars.value ||
      reorder.reordering.value,
  });
  clearSelection = batch.clearSelection;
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

  const resetForm = (target?: FriendDTO) => {
    editingFriendId.value = target?.id ?? null;
    Object.assign(form, {
      name: target?.name ?? "",
      siteUrl: target?.siteUrl ?? "",
      avatarUrl: target?.avatarUrl ?? "",
      rssUrl: target?.rssUrl ?? "",
      description: target?.description ?? "",
      status: target?.status ?? "approved",
    });
    dialogOpen.value = true;
  };
  const openCreateDialog = () => resetForm();
  const openEditDialog = (f: FriendDTO) => resetForm(f);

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
    if (checking.value) return;
    checking.value = true;
    try {
      const res = await friendsApi.checkFriendsHealth();
      await load(true);
      if (res.checked === 0) {
        toast.info(t("adminFriends.checkHealthNone"));
        return;
      }
      const unreachable = res.results.filter((item) => item.healthStatus !== "healthy").length;
      const healthy = res.checked - unreachable;
      if (unreachable === 0) {
        toast.success(t("adminFriends.checkHealthAllHealthy", { count: res.checked }));
      } else {
        toast.info(
          t("adminFriends.checkHealthSummary", {
            count: res.checked,
            healthy,
            unreachable,
          }),
        );
      }
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      checking.value = false;
    }
  }

  const movingFriendIndex = computed(() =>
    movingFriendId.value === null
      ? -1
      : items.value.findIndex((item) => item.id === movingFriendId.value),
  );
  const movingFriend = computed(() =>
    movingFriendIndex.value === -1 ? null : (items.value[movingFriendIndex.value] ?? null),
  );
  const movingFriendPosition = computed(() =>
    movingFriendIndex.value === -1 ? 1 : movingFriendIndex.value + 1,
  );

  function openMoveDialog(f: FriendDTO) {
    movingFriendId.value = f.id;
    moveDialogOpen.value = true;
  }

  async function moveFriendToIndex(f: FriendDTO, toIndex: number): Promise<boolean> {
    const fromIndex = items.value.findIndex((item) => item.id === f.id);
    if (fromIndex === -1 || fromIndex === toIndex) return false;
    const ok = await reorder.moveFriend(fromIndex, toIndex);
    if (!ok) return false;
    const nextPage = computeFriendPage(toIndex, ADMIN_FRIENDS_PAGE_SIZE);
    if (page.value !== nextPage) goToPage(nextPage);
    toast.success(t("adminFriends.movedToPosition", { position: toIndex + 1 }));
    await nextTick();
    document
      .getElementById(`friend-${f.id}`)
      ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return true;
  }

  async function submitMoveFriend(targetPosition: number) {
    const target = movingFriend.value;
    if (!target) {
      moveDialogOpen.value = false;
      return;
    }
    const ok = await moveFriendToIndex(target, targetPosition - 1);
    if (ok) moveDialogOpen.value = false;
  }

  const actions = useFriendsActions({
    t,
    items,
    batch,
    localizingAvatars,
    compressingAvatars,
    compressProgress,
    hostedAvatarPrefixes,
    reordering: reorder.reordering,
    openEditDialog,
    openMoveDialog,
    moveFriendToIndex,
    setStatus,
    optimisticRemove,
  });

  return {
    t,
    highlightedId,
    checking,
    localizingAvatars,
    compressingAvatars,
    compressProgress,
    savingFriend,
    dialogOpen,
    editingFriendId,
    form,
    noticeDialogOpen,
    noticeMd,
    savingNotice,
    moveDialogOpen,
    movingFriend,
    movingFriendPosition,
    submitMoveFriend,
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
