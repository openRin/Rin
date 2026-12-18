import type { Role } from "@openrin/contracts";
import { hasPermission, registerRolePermissions } from "@openrin/core";

let blogPermissionsRegistered = false;

export function registerBlogPermissions(): void {
  if (blogPermissionsRegistered) return;
  blogPermissionsRegistered = true;
  registerRolePermissions({
    admin: [
      "entries:manage:any",
      "entries:manage:own",
      "comments:moderate",
      "friends:manage",
      "moments:manage:any",
      "moments:manage:own",
      "importer:run",
      "analytics:view",
    ],
    author: ["entries:manage:own", "moments:manage:own", "analytics:view"],
    member: [],
  });
}

registerBlogPermissions();

export function canManageEntry(user: { id: number; role: Role }, entryAuthorId: number): boolean {
  if (hasPermission(user.role, "entries:manage:any")) {
    return true;
  }
  return hasPermission(user.role, "entries:manage:own", {
    isOwner: user.id === entryAuthorId,
  });
}
