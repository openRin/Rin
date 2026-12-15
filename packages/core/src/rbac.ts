import { type Permission, ROLE_PERMISSIONS, type Role } from "@openrin/contracts";

export function isAdmin(role: Role): boolean {
  return role === "admin";
}

export function hasPermission(
  role: Role,
  permission: Permission,
  options?: { isOwner?: boolean },
): boolean {
  const perms = ROLE_PERMISSIONS[role];
  if (!perms) {
    return false;
  }

  if (permission === "entries:manage:own") {
    if (perms.includes("entries:manage:any")) {
      return true;
    }
    return perms.includes("entries:manage:own") && (options?.isOwner ?? true);
  }

  if (permission === "moments:manage:own") {
    if (perms.includes("moments:manage:any")) {
      return true;
    }
    return perms.includes("moments:manage:own") && (options?.isOwner ?? true);
  }

  return perms.includes(permission);
}

export function canManageEntry(user: { id: number; role: Role }, entryAuthorId: number): boolean {
  if (hasPermission(user.role, "entries:manage:any")) {
    return true;
  }
  return hasPermission(user.role, "entries:manage:own", {
    isOwner: user.id === entryAuthorId,
  });
}
