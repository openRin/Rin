import type { UserDTO } from "./auth.ts";
import { RoleSchema } from "./roles.ts";
import * as v from "./validate.ts";

export const USER_STATUSES = ["active", "disabled"] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const CreateUserSchema = v.object({
  username: v.pipe(
    v.string(),
    v.trim(),
    v.minLength(3),
    v.maxLength(32),
    v.regex(
      /^[a-zA-Z0-9_-]+$/,
      "Username may only contain letters, numbers, underscores, and hyphens",
    ),
  ),
  displayName: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64))),
  email: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.email())), null),
  avatarUrl: v.optional(v.nullable(v.string()), null),
  password: v.pipe(v.string(), v.minLength(8), v.maxLength(128)),
  role: RoleSchema,
});

export const UpdateUserSchema = v.object({
  displayName: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64))),
  email: v.optional(v.nullable(v.union([v.literal(""), v.pipe(v.string(), v.trim(), v.email())]))),
  avatarUrl: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(512)))),
  password: v.optional(v.pipe(v.string(), v.minLength(8), v.maxLength(128))),
  role: v.optional(RoleSchema),
  status: v.optional(v.picklist(USER_STATUSES)),
});

export interface PatDTO {
  id: number;
  name: string;
  prefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface CreatePatResponse {
  pat: PatDTO;
  token: string;
}

export interface UsersListResponse {
  items: UserDTO[];
}

export type CreateUserInput = v.InferInput<typeof CreateUserSchema>;
export type UpdateUserInput = v.InferInput<typeof UpdateUserSchema>;
