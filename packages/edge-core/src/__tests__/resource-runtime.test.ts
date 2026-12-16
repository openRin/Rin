import { describe, expect, it } from "bun:test";
import { EdgeD1Driver } from "../drivers/d1-driver.ts";
import { ResourceRuntimeService } from "../resource-runtime.ts";
import { createTestEdgeD1 } from "./test-helpers.ts";

describe("ResourceRuntimeService (admin.registerResource)", () => {
  it("performs safe D1-table CRUD, batch actions with tag invalidation, and rejects unowned/core tables", async () => {
    const { sqlite, db } = createTestEdgeD1();
    const d1 = new EdgeD1Driver(db);
    sqlite.exec(`
      CREATE TABLE gb_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        author TEXT NOT NULL,
        content TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending'
      );
    `);
    await d1.registerTable("gb", "gb_messages");

    const invalidated: string[] = [];
    const runtime = new ResourceRuntimeService();
    const dispose = runtime.register("gb", {
      id: "messages",
      label: "Messages",
      permission: "site:manage",
      source: { kind: "d1-table", table: "gb_messages" },
      columns: [
        { key: "author", label: "Author", searchable: true },
        { key: "content", label: "Content", searchable: true },
        { key: "status", label: "Status", type: "badge" },
      ],
      filters: [
        {
          key: "status",
          label: "Status",
          options: [
            { label: "Pending", value: "pending" },
            { label: "Approved", value: "approved" },
          ],
        },
      ],
      form: {
        fields: [
          { key: "author", label: "Author", type: "string", required: true },
          { key: "content", label: "Content", type: "textarea", required: true },
          { key: "status", label: "Status", type: "string", defaultValue: "pending" },
        ],
      },
      actions: [
        {
          id: "approve",
          label: "Approve",
          scope: "both",
          invalidateTags: ["gb:list"],
          async handler({ ids, db: driver }) {
            for (const id of ids) {
              await driver.exec("UPDATE gb_messages SET status = 'approved' WHERE id = ?", [id]);
            }
            return { updated: ids.length };
          },
        },
      ],
      invalidateTags: ["gb:list"],
    });

    const app = runtime.createRouter({
      getDb: () => d1,
      onInvalidateTags(tags) {
        invalidated.push(...tags);
      },
    });

    // Manifest check
    const manRes = await app.request("/manifest");
    const manJson = (await manRes.json()) as { resources: Array<{ id: string }> };
    expect(manJson.resources.map((r) => r.id)).toEqual(["messages"]);

    // Create
    const createRes = await app.request("/gb/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ author: "Alice", content: "Hello!" }),
    });
    expect(createRes.status).toBe(201);
    expect(invalidated).toEqual(["gb:list"]);

    // List + search
    const listRes = await app.request("/gb/messages?q=Alice");
    const listJson = (await listRes.json()) as {
      items: Array<{ id: number; status: string }>;
      total: number;
    };
    expect(listJson.total).toBe(1);
    expect(listJson.items[0]?.status).toBe("pending");

    // Batch approve action
    const actRes = await app.request("/gb/messages/actions/approve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [String(listJson.items[0]!.id)] }),
    });
    expect(actRes.status).toBe(200);
    expect(invalidated).toEqual(["gb:list", "gb:list"]);

    // Unowned table protection
    runtime.register("evil", {
      id: "leak",
      label: "Leak",
      permission: "site:manage",
      source: { kind: "d1-table", table: "gb_messages" },
      columns: [{ key: "author", label: "Author" }],
    });
    const leakRes = await app.request("/evil/leak");
    expect(leakRes.status).toBe(500);

    dispose();
    expect(runtime.getManifest().some((r) => r.pluginId === "gb")).toBe(false);
  });
});
