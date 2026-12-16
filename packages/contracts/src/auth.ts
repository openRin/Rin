import { SupportedLocaleSchema } from "./locales.ts";
import type { Role } from "./roles.ts";
import * as v from "./validate.ts";

export interface UserDTO {
  id: number;
  username: string;
  displayName: string;
  email: string | null;
  avatarUrl: string | null;
  role: Role;
  status: "active" | "disabled";
  createdAt: string;
}

export interface AuthMeResponse {
  user: UserDTO;
  authMode: "cookie" | "bearer" | "pat";
}

export interface AuthTokenResponse {
  user: UserDTO;
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
}

export const SetupInitialAdminSchema = v.object({
  siteName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  siteDescription: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240)), ""),
  defaultLocale: SupportedLocaleSchema,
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
  displayName: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(64))),
  email: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.email())), null),
  password: v.pipe(v.string(), v.minLength(8), v.maxLength(128)),
  mode: v.optional(v.picklist(["cookie", "token"]), "cookie"),
});

export const LoginSchema = v.object({
  username: v.pipe(v.string(), v.trim(), v.minLength(1)),
  password: v.pipe(v.string(), v.minLength(1)),
  mode: v.optional(v.picklist(["cookie", "token"]), "cookie"),
});

export const RefreshTokenSchema = v.object({
  refreshToken: v.pipe(v.string(), v.minLength(16)),
});

export const CreatePatSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64)),
  scopes: v.optional(v.array(v.string()), ["*"]),
  expiresInDays: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(3650))),
});

export const UpdateProfileSchema = v.object({
  displayName: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64))),
  email: v.optional(v.nullable(v.union([v.literal(""), v.pipe(v.string(), v.trim(), v.email())]))),
  avatarUrl: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(512)))),
  currentPassword: v.optional(v.string()),
  newPassword: v.optional(v.pipe(v.string(), v.minLength(8), v.maxLength(128))),
});

export const TOKEN_BATCH_ACTIONS = ["delete"] as const;
export type TokenBatchAction = (typeof TOKEN_BATCH_ACTIONS)[number];

export const BatchTokensSchema = v.object({
  ids: v.pipe(
    v.array(v.pipe(v.number(), v.integer(), v.minValue(1))),
    v.minLength(1),
    v.maxLength(200),
  ),
  action: v.picklist(TOKEN_BATCH_ACTIONS),
});

export interface BatchTokensResponse {
  ok: boolean;
  action: TokenBatchAction;
  affectedCount: number;
  affectedIds: number[];
}

export type SetupInitialAdminInput = v.InferInput<typeof SetupInitialAdminSchema>;
export type LoginInput = v.InferInput<typeof LoginSchema>;
export type RefreshTokenInput = v.InferInput<typeof RefreshTokenSchema>;
export type CreatePatInput = v.InferInput<typeof CreatePatSchema>;
export type BatchTokensInput = v.InferInput<typeof BatchTokensSchema>;
export type UpdateProfileInput = v.InferInput<typeof UpdateProfileSchema>;
