import * as v from "./validate.ts";

export const ROLES = ["admin", "author", "member"] as const;
export type Role = (typeof ROLES)[number];

export const RoleSchema = v.picklist(ROLES);

export type Permission =
  | "site:manage"
  | "users:manage"
  | "modules:manage"
  | "entries:manage:any"
  | "entries:manage:own"
  | "comments:moderate"
  | "comments:create"
  | "friends:manage"
  | "friends:apply"
  | "moments:manage:any"
  | "moments:manage:own"
  | "media:upload";

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  admin: [
    "site:manage",
    "users:manage",
    "modules:manage",
    "entries:manage:any",
    "entries:manage:own",
    "comments:moderate",
    "comments:create",
    "friends:manage",
    "friends:apply",
    "moments:manage:any",
    "moments:manage:own",
    "media:upload",
  ],
  author: [
    "entries:manage:own",
    "comments:create",
    "friends:apply",
    "moments:manage:own",
    "media:upload",
  ],
  member: ["comments:create", "friends:apply"],
};
