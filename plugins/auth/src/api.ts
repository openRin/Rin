import { cachedGet, mutateJson, patchCache, peekCache } from "@openrin/admin-runtime";
import type {
  BatchTokensInput,
  BatchTokensResponse,
  CreatePatInput,
  CreatePatResponse,
  CreateUserInput,
  PatDTO,
  UpdateUserInput,
  UserDTO,
  UsersListResponse,
} from "@openrin/contracts";

export const authPluginApi = {
  peekUsers(): UsersListResponse | undefined {
    return peekCache<UsersListResponse>("/api/v1/users");
  },

  listUsers(force = false): Promise<UsersListResponse> {
    return cachedGet("/api/v1/users", force);
  },

  async createUser(input: CreateUserInput): Promise<{ user: UserDTO }> {
    const res = await mutateJson<{ user: UserDTO }>("POST", "/api/v1/users", input);
    patchCache<UsersListResponse>("/api/v1/users", (prev) => ({
      ...prev,
      items: [res.user, ...prev.items],
    }));
    return res;
  },

  async updateUser(id: number, input: UpdateUserInput): Promise<{ user: UserDTO }> {
    const res = await mutateJson<{ user: UserDTO }>("PATCH", `/api/v1/users/${id}`, input, [
      "/api/v1/admin/media",
    ]);
    patchCache<UsersListResponse>("/api/v1/users", (prev) => ({
      ...prev,
      items: prev.items.map((u) => (u.id === id ? res.user : u)),
    }));
    return res;
  },

  async deleteUser(id: number): Promise<{ ok: boolean }> {
    const res = await mutateJson<{ ok: boolean }>("DELETE", `/api/v1/users/${id}`, undefined, [
      "/api/v1/admin/media",
    ]);
    patchCache<UsersListResponse>("/api/v1/users", (prev) => ({
      ...prev,
      items: prev.items.filter((u) => u.id !== id),
    }));
    return res;
  },

  peekTokens(): { items: PatDTO[] } | undefined {
    return peekCache<{ items: PatDTO[] }>("/api/v1/tokens");
  },

  listTokens(force = false): Promise<{ items: PatDTO[] }> {
    return cachedGet("/api/v1/tokens", force);
  },

  async createToken(input: CreatePatInput): Promise<CreatePatResponse> {
    const res = await mutateJson<CreatePatResponse>("POST", "/api/v1/tokens", input);
    patchCache<{ items: PatDTO[] }>("/api/v1/tokens", (prev) => ({
      items: [res.pat, ...prev.items.filter((item) => item.id !== res.pat.id)],
    }));
    return res;
  },

  async deleteToken(id: number): Promise<{ ok: boolean }> {
    const res = await mutateJson<{ ok: boolean }>("DELETE", `/api/v1/tokens/${id}`);
    patchCache<{ items: PatDTO[] }>("/api/v1/tokens", (prev) => ({
      items: prev.items.filter((t) => t.id !== id),
    }));
    return res;
  },

  async batchTokens(input: BatchTokensInput): Promise<BatchTokensResponse> {
    const res = await mutateJson<BatchTokensResponse>("POST", "/api/v1/tokens/batch", input);
    const removed = new Set(res.affectedIds.length > 0 ? res.affectedIds : input.ids);
    patchCache<{ items: PatDTO[] }>("/api/v1/tokens", (prev) => ({
      items: prev.items.filter((t) => !removed.has(t.id)),
    }));
    return res;
  },
};
