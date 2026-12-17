import {
  sessionState,
  setSessionUser,
  toastApiError,
  useAdminI18n,
  useAvatarUpload,
  useCachedList,
} from "@openrin/admin-runtime";
import { ROLES, type Role, type UserDTO } from "@openrin/contracts";
import { confirmDialog, type RinDropdownMenuItem, type RinSelectOption, toast } from "@openrin/ui";
import { Ban, Pencil, Trash2 } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { authPluginApi } from "./api.ts";

export function useUsersPage() {
  const { t } = useAdminI18n();
  const { uploadAvatar, avatarLabels } = useAvatarUpload();
  const currentUser = computed(() => sessionState.user);
  const {
    items: users,
    loading,
    hasLoaded,
    load: loadData,
    optimisticRemove,
  } = useCachedList<UserDTO>({
    peek: () => authPluginApi.peekUsers()?.items,
    fetch: async () => (await authPluginApi.listUsers()).items,
    errorMessage: () => t("adminUsers.loadFailed"),
  });

  onMounted(loadData);

  const dialogOpen = ref(false);
  const editDialogOpen = ref(false);
  const editingUser = ref<UserDTO | null>(null);
  const editDisplayName = ref("");
  const editEmail = ref("");
  const editAvatarUrl = ref("");
  const editPassword = ref("");
  const savingEdit = ref(false);

  const newUsername = ref("");
  const newDisplayName = ref("");
  const newPassword = ref("");
  const newRole = ref<Role>("author");
  const creating = ref(false);

  const roleOptions = computed<RinSelectOption[]>(() =>
    ROLES.map((r) => ({ value: r, label: t(`adminUsers.role_${r}`) })),
  );

  function openEditUser(user: UserDTO) {
    editingUser.value = user;
    editDisplayName.value = user.displayName;
    editEmail.value = user.email ?? "";
    editAvatarUrl.value = user.avatarUrl ?? "";
    editPassword.value = "";
    editDialogOpen.value = true;
  }

  async function handleSaveEdit() {
    if (!editingUser.value || savingEdit.value) return;
    savingEdit.value = true;
    try {
      const res = await authPluginApi.updateUser(editingUser.value.id, {
        displayName: editDisplayName.value.trim(),
        email: editEmail.value.trim() || null,
        avatarUrl: editAvatarUrl.value.trim() || null,
        password: editPassword.value || undefined,
      });
      if (currentUser.value?.id === res.user.id) setSessionUser(res.user);
      const idx = users.value.findIndex((item) => item.id === res.user.id);
      if (idx !== -1) users.value[idx] = res.user;
      editDialogOpen.value = false;
      toast.success(t("adminUsers.userUpdated", { username: res.user.username }));
    } catch (err) {
      toastApiError(err, t("adminUsers.updateFailed"));
    } finally {
      savingEdit.value = false;
    }
  }

  async function handleCreateUser() {
    if (creating.value) return;
    creating.value = true;
    try {
      await authPluginApi.createUser({
        username: newUsername.value,
        displayName: newDisplayName.value || newUsername.value,
        password: newPassword.value,
        role: newRole.value,
      });
      newUsername.value = "";
      newDisplayName.value = "";
      newPassword.value = "";
      dialogOpen.value = false;
      toast.success(t("adminUsers.userCreated"));
      await loadData();
    } catch (err) {
      toastApiError(err, t("adminUsers.createFailed"));
    } finally {
      creating.value = false;
    }
  }

  async function handleRoleChange(user: UserDTO, role: Role) {
    const idx = users.value.findIndex((item) => item.id === user.id);
    const prev = idx !== -1 ? users.value[idx] : null;
    if (idx !== -1 && prev) users.value[idx] = { ...prev, role };
    try {
      await authPluginApi.updateUser(user.id, { role });
      toast.success(t("adminUsers.roleUpdated", { username: user.username }));
    } catch (err) {
      if (idx !== -1 && prev && users.value[idx]?.id === user.id) users.value[idx] = prev;
      toastApiError(err, t("adminUsers.updateFailed"));
    }
  }

  async function handleStatusToggle(user: UserDTO) {
    const idx = users.value.findIndex((item) => item.id === user.id);
    const prev = idx !== -1 ? users.value[idx] : null;
    const nextStatus = user.status === "active" ? "disabled" : "active";
    if (idx !== -1 && prev) users.value[idx] = { ...prev, status: nextStatus };
    try {
      await authPluginApi.updateUser(user.id, { status: nextStatus });
      toast.success(t("adminUsers.statusUpdated", { username: user.username }));
    } catch (err) {
      if (idx !== -1 && prev && users.value[idx]?.id === user.id) users.value[idx] = prev;
      toastApiError(err, t("adminUsers.updateFailed"));
    }
  }

  async function handleDelete(user: UserDTO) {
    const ok = await optimisticRemove(user.id, () => authPluginApi.deleteUser(user.id), {
      fallbackError: t("adminUsers.deleteFailed"),
    });
    if (ok) toast.success(t("adminUsers.userDeleted", { username: user.username }));
  }

  async function confirmDisable(user: UserDTO) {
    const ok = await confirmDialog({
      title: t("adminConfirm.disableUserTitle"),
      description: t("adminConfirm.disableUserDesc", { username: user.username }),
      confirmLabel: t("common.disable"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (ok) await handleStatusToggle(user);
  }

  async function confirmDelete(user: UserDTO) {
    const ok = await confirmDialog({
      title: t("adminConfirm.deleteUserTitle"),
      description: t("adminConfirm.deleteUserDesc", { username: user.username }),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (ok) await handleDelete(user);
  }

  function getUserMenuItems(user: UserDTO): RinDropdownMenuItem[] {
    const isSelf = user.id === currentUser.value?.id;
    const menu: RinDropdownMenuItem[] = [
      { id: "edit", label: t("common.edit"), icon: Pencil, onSelect: () => openEditUser(user) },
    ];
    if (user.status === "active") {
      menu.push({
        id: "disable",
        label: t("common.disable"),
        icon: Ban,
        tone: "danger",
        disabled: isSelf,
        onSelect: () => void confirmDisable(user),
      });
    }
    menu.push({
      id: "delete",
      label: t("common.delete"),
      icon: Trash2,
      tone: "danger",
      disabled: isSelf,
      onSelect: () => void confirmDelete(user),
    });
    return menu;
  }

  return {
    t,
    uploadAvatar,
    avatarLabels,
    users,
    loading,
    hasLoaded,
    dialogOpen,
    editDialogOpen,
    editDisplayName,
    editEmail,
    editAvatarUrl,
    editPassword,
    savingEdit,
    newUsername,
    newDisplayName,
    newPassword,
    newRole,
    creating,
    roleOptions,
    openEditUser,
    handleSaveEdit,
    handleCreateUser,
    handleRoleChange,
    handleStatusToggle,
    getUserMenuItems,
  };
}
