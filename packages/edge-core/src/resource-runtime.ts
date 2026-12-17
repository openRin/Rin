import { type MiddlewareHandler, Router } from "@openrin/contracts/router";
import type { Disposer } from "@openrin/plugin-kernel";
import {
  type PluginConfigSchema,
  serializePluginConfigSchema,
  validatePluginConfig,
} from "@openrin/plugin-kernel/schema";
import type { EdgeD1Driver } from "./drivers/d1-driver.ts";
import {
  type D1ResourceSourceConfig,
  deleteD1ResourceRow,
  insertD1ResourceRow,
  queryD1ResourceList,
  updateD1ResourceRow,
} from "./resource-d1.ts";

export interface ResourceListQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly q?: string;
  readonly sort?: string;
  readonly dir?: "asc" | "desc";
  readonly filters: Record<string, string>;
}

export interface ResourceColumnSpec {
  readonly key: string;
  readonly label: string;
  readonly type?: "text" | "badge" | "date" | "boolean" | "url" | "number";
  readonly badgeTones?: Record<string, "success" | "warning" | "danger" | "muted" | "accent">;
  readonly sortable?: boolean;
  readonly searchable?: boolean;
  readonly width?: string;
}

export interface ResourceFilterSpec {
  readonly key: string;
  readonly label: string;
  readonly options: ReadonlyArray<{ readonly label: string; readonly value: string }>;
}

export interface ResourceActionSpec {
  readonly id: string;
  readonly label: string;
  readonly scope: "row" | "batch" | "both";
  readonly tone?: "default" | "danger";
  readonly confirm?: string;
  readonly handler: (ctx: {
    ids: readonly string[];
    db: EdgeD1Driver;
  }) => Promise<{ updated?: number; message?: string } | undefined>;
  readonly invalidateTags?: readonly string[] | ((ids: readonly string[]) => readonly string[]);
}

export type ResourceSourceSpec<TRow extends Record<string, unknown> = Record<string, unknown>> =
  | D1ResourceSourceConfig
  | {
      readonly kind: "adapter";
      readonly list: (q: ResourceListQuery) => Promise<{ items: TRow[]; total: number }>;
      readonly get?: (id: string) => Promise<TRow | null>;
      readonly create?: (data: Record<string, unknown>) => Promise<TRow>;
      readonly update?: (id: string, data: Record<string, unknown>) => Promise<TRow | null>;
      readonly remove?: (id: string) => Promise<boolean | undefined>;
    };

export interface AdminResourceSpec<TRow extends Record<string, unknown> = Record<string, unknown>> {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly navOrder?: number;
  readonly permission: string;
  readonly source: ResourceSourceSpec<TRow>;
  readonly columns: readonly ResourceColumnSpec[];
  readonly filters?: readonly ResourceFilterSpec[];
  readonly form?: {
    readonly create?: boolean;
    readonly edit?: boolean;
    readonly delete?: boolean;
    readonly fields: PluginConfigSchema;
  };
  readonly actions?: readonly ResourceActionSpec[];
  readonly invalidateTags?: readonly string[] | ((row: Partial<TRow>) => readonly string[]);
}

export interface ResourceUiManifest {
  readonly pluginId: string;
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly navOrder: number;
  readonly permission: string;
  readonly primaryKey: string;
  readonly columns: readonly ResourceColumnSpec[];
  readonly filters: readonly ResourceFilterSpec[];
  readonly form?: {
    readonly create: boolean;
    readonly edit: boolean;
    readonly delete: boolean;
    readonly fields: unknown[];
  };
  readonly actions: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly scope: "row" | "batch" | "both";
    readonly tone?: "default" | "danger";
    readonly confirm?: string;
  }>;
}

interface RegisteredResource {
  readonly pluginId: string;
  readonly spec: AdminResourceSpec<Record<string, unknown>>;
  readonly allowedSelectCols: readonly string[];
  readonly searchableCols: readonly string[];
  readonly allowedFilterCols: ReadonlySet<string>;
  readonly allowedWriteCols: ReadonlySet<string>;
  readonly actionsById: ReadonlyMap<string, ResourceActionSpec>;
}

function collectFormKeys(fields: PluginConfigSchema): Set<string> {
  const keys = new Set<string>();
  for (const field of fields) {
    if (field.type === "group") {
      for (const child of collectFormKeys(field.fields)) keys.add(child);
    } else {
      keys.add(field.key);
    }
  }
  return keys;
}

export class ResourceRuntimeService {
  private readonly resources = new Map<string, RegisteredResource>();
  private cachedManifest: ResourceUiManifest[] | null = null;

  private key(pluginId: string, resourceId: string): string {
    return `${pluginId}:${resourceId}`;
  }

  register<TRow extends Record<string, unknown> = Record<string, unknown>>(
    pluginId: string,
    spec: AdminResourceSpec<TRow>,
  ): Disposer {
    const k = this.key(pluginId, spec.id);
    const typedSpec = spec as AdminResourceSpec<Record<string, unknown>>;
    const allowedSelectCols = typedSpec.columns.map((col) => col.key);
    const searchableCols = typedSpec.columns.filter((col) => col.searchable).map((col) => col.key);
    const allowedFilterCols = new Set((typedSpec.filters ?? []).map((f) => f.key));
    const allowedWriteCols = typedSpec.form
      ? collectFormKeys(typedSpec.form.fields)
      : new Set<string>();
    const actionsById = new Map<string, ResourceActionSpec>();
    for (const a of typedSpec.actions ?? []) {
      actionsById.set(a.id, a);
    }

    const entry: RegisteredResource = {
      pluginId,
      spec: typedSpec,
      allowedSelectCols,
      searchableCols,
      allowedFilterCols,
      allowedWriteCols,
      actionsById,
    };
    this.resources.set(k, entry);
    this.cachedManifest = null;
    return () => {
      if (this.resources.get(k) === entry) {
        this.resources.delete(k);
        this.cachedManifest = null;
      }
    };
  }

  getManifest(): ResourceUiManifest[] {
    if (this.cachedManifest) {
      return this.cachedManifest;
    }
    this.cachedManifest = [...this.resources.values()]
      .sort((a, b) => (a.spec.navOrder ?? 100) - (b.spec.navOrder ?? 100))
      .map(({ pluginId, spec }) => ({
        pluginId,
        id: spec.id,
        label: spec.label,
        ...(spec.icon ? { icon: spec.icon } : {}),
        navOrder: spec.navOrder ?? 100,
        permission: spec.permission,
        primaryKey: spec.source.kind === "d1-table" ? (spec.source.primaryKey ?? "id") : "id",
        columns: spec.columns,
        filters: spec.filters ?? [],
        ...(spec.form
          ? {
              form: {
                create: spec.form.create !== false,
                edit: spec.form.edit !== false,
                delete: spec.form.delete !== false,
                fields: serializePluginConfigSchema(spec.form.fields) as unknown[],
              },
            }
          : {}),
        actions: (spec.actions ?? []).map((a) => ({
          id: a.id,
          label: a.label,
          scope: a.scope,
          ...(a.tone ? { tone: a.tone } : {}),
          ...(a.confirm ? { confirm: a.confirm } : {}),
        })),
      }));
    return this.cachedManifest;
  }

  createRouter<TEnv extends { Bindings: object; Variables: object }>(options: {
    getDb: (c: Parameters<MiddlewareHandler<TEnv>>[0]) => EdgeD1Driver;
    requireAuth?: MiddlewareHandler<TEnv>;
    checkPermission?: (
      c: Parameters<MiddlewareHandler<TEnv>>[0],
      permission: string,
    ) => Promise<void> | void;
    onInvalidateTags?: (
      tags: readonly string[],
      c: Parameters<MiddlewareHandler<TEnv>>[0],
    ) => Promise<void> | void;
    protectedTables?: ReadonlySet<string>;
  }): Router<TEnv> {
    const app = new Router<TEnv>();
    if (options.requireAuth) {
      app.use("*", options.requireAuth);
    }

    const resolveEntry = async (
      c: Parameters<MiddlewareHandler<TEnv>>[0],
    ): Promise<RegisteredResource | null> => {
      const pluginId = c.req.param("pluginId");
      const resourceId = c.req.param("resourceId");
      const entry = this.resources.get(this.key(pluginId, resourceId));
      if (!entry) {
        return null;
      }
      if (options.checkPermission) {
        await options.checkPermission(c, entry.spec.permission);
      }
      return entry;
    };

    const emitInvalidate = async (
      tagsSpec: AdminResourceSpec["invalidateTags"] | ResourceActionSpec["invalidateTags"],
      arg: unknown,
      c: Parameters<MiddlewareHandler<TEnv>>[0],
    ) => {
      if (!tagsSpec || !options.onInvalidateTags) return;
      const tags = typeof tagsSpec === "function" ? tagsSpec(arg as never) : tagsSpec;
      if (tags.length > 0) {
        await options.onInvalidateTags(tags, c);
      }
    };

    app.get("/manifest", (c) => c.json({ resources: this.getManifest() }));

    app.get("/:pluginId/:resourceId", async (c) => {
      const entry = await resolveEntry(c);
      if (!entry) return c.json({ error: "Resource not found" }, 404);
      const page = Math.max(1, Number(c.req.query("page") ?? "1") || 1);
      const pageSize = Math.min(100, Math.max(1, Number(c.req.query("pageSize") ?? "20") || 20));
      const q = c.req.query("q")?.trim() || undefined;
      const sort = c.req.query("sort")?.trim() || undefined;
      const dirParam = c.req.query("dir");
      const dir = dirParam === "asc" || dirParam === "desc" ? dirParam : undefined;
      const filters: Record<string, string> = {};
      for (const f of entry.spec.filters ?? []) {
        const val = c.req.query(`filter[${f.key}]`) ?? c.req.query(f.key);
        if (val !== undefined && val !== "") filters[f.key] = val;
      }

      if (entry.spec.source.kind === "adapter") {
        const data = await entry.spec.source.list({ page, pageSize, q, sort, dir, filters });
        return c.json({ ...data, page, pageSize });
      }

      const db = options.getDb(c);
      const data = await queryD1ResourceList(
        db,
        entry.pluginId,
        entry.spec.source,
        entry.allowedSelectCols,
        entry.searchableCols,
        entry.allowedFilterCols,
        { page, pageSize, q, sort, dir, filters },
        options.protectedTables,
      );
      return c.json({ ...data, page, pageSize });
    });

    app.post("/:pluginId/:resourceId", async (c) => {
      const entry = await resolveEntry(c);
      if (!entry) return c.json({ error: "Resource not found" }, 404);
      if (entry.spec.form?.create === false) {
        return c.json({ error: "Create not supported" }, 405);
      }
      const rawBody = (await c.req.json()) as Record<string, unknown>;
      const fields = entry.spec.form?.fields ?? [];
      let validated = rawBody;
      if (fields.length > 0) {
        const res = validatePluginConfig(fields, rawBody);
        if (!res.ok) return c.json({ error: res.issues.join("; ") }, 400);
        validated = res.value;
      }

      let created: Record<string, unknown>;
      if (entry.spec.source.kind === "adapter") {
        if (!entry.spec.source.create) return c.json({ error: "Create not supported" }, 405);
        created = await entry.spec.source.create(validated);
      } else {
        created = await insertD1ResourceRow(
          options.getDb(c),
          entry.pluginId,
          entry.spec.source,
          validated,
          entry.allowedWriteCols,
          options.protectedTables,
        );
      }
      await emitInvalidate(entry.spec.invalidateTags, created, c);
      return c.json({ item: created }, 201);
    });

    app.patch("/:pluginId/:resourceId/:rowId", async (c) => {
      const entry = await resolveEntry(c);
      if (!entry) return c.json({ error: "Resource not found" }, 404);
      if (entry.spec.form?.edit === false) {
        return c.json({ error: "Edit not supported" }, 405);
      }
      const rowId = c.req.param("rowId");
      const rawBody = (await c.req.json()) as Record<string, unknown>;
      const allowedKeys = entry.allowedWriteCols;
      if (allowedKeys.size === 0) {
        return c.json({ error: "No writable fields configured" }, 400);
      }
      let filtered: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rawBody)) {
        if (allowedKeys.has(k)) filtered[k] = v;
      }
      const fields = (entry.spec.form?.fields ?? []).filter((f) => Object.hasOwn(filtered, f.key));
      if (fields.length > 0) {
        const res = validatePluginConfig(fields, filtered);
        if (!res.ok) return c.json({ error: res.issues.join("; ") }, 400);
        filtered = res.value;
      }

      let updated: Record<string, unknown> | null;
      if (entry.spec.source.kind === "adapter") {
        if (!entry.spec.source.update) return c.json({ error: "Edit not supported" }, 405);
        updated = await entry.spec.source.update(rowId, filtered);
      } else {
        updated = await updateD1ResourceRow(
          options.getDb(c),
          entry.pluginId,
          entry.spec.source,
          rowId,
          filtered,
          allowedKeys,
          options.protectedTables,
        );
      }
      if (!updated) return c.json({ error: "Not found" }, 404);
      await emitInvalidate(entry.spec.invalidateTags, updated, c);
      return c.json({ item: updated });
    });

    app.delete("/:pluginId/:resourceId/:rowId", async (c) => {
      const entry = await resolveEntry(c);
      if (!entry) return c.json({ error: "Resource not found" }, 404);
      if (entry.spec.form?.delete === false) {
        return c.json({ error: "Delete not supported" }, 405);
      }
      const rowId = c.req.param("rowId");
      if (entry.spec.source.kind === "adapter") {
        if (!entry.spec.source.remove) return c.json({ error: "Delete not supported" }, 405);
        await entry.spec.source.remove(rowId);
      } else {
        const deleted = await deleteD1ResourceRow(
          options.getDb(c),
          entry.pluginId,
          entry.spec.source,
          rowId,
          options.protectedTables,
        );
        if (!deleted) return c.json({ error: "Not found" }, 404);
      }
      await emitInvalidate(entry.spec.invalidateTags, { id: rowId }, c);
      return c.json({ ok: true });
    });

    app.post("/:pluginId/:resourceId/actions/:actionId", async (c) => {
      const entry = await resolveEntry(c);
      if (!entry) return c.json({ error: "Resource not found" }, 404);
      const actionId = c.req.param("actionId");
      const action = entry.actionsById.get(actionId);
      if (!action) return c.json({ error: `Action "${actionId}" not found` }, 404);
      const body = (await c.req.json()) as { ids?: unknown[] };
      const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : [];
      if (ids.length === 0) return c.json({ error: "No ids provided" }, 400);

      const result = await action.handler({ ids, db: options.getDb(c) });
      await emitInvalidate(action.invalidateTags ?? entry.spec.invalidateTags, ids, c);
      return c.json({ ok: true, ...(result ?? {}) });
    });

    return app;
  }
}
