import type { Role } from "@openrin/contracts";
import { hasPermission } from "@openrin/core";

export function canManageEntry(user: { id: number; role: Role }, entryAuthorId: number): boolean {
  if (hasPermission(user.role, "entries:manage:any")) {
    return true;
  }
  return hasPermission(user.role, "entries:manage:own", {
    isOwner: user.id === entryAuthorId,
  });
}
