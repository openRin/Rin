import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { createSqliteD1Mock } from "./d1-mock.ts";

describe("createSqliteD1Mock", () => {
  test("returns rows for WITH ... SELECT CTE queries instead of misclassifying as DML", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
    sqlite.run("INSERT INTO items (id, name) VALUES (1, 'alpha'), (2, 'beta')");
    const d1 = createSqliteD1Mock(sqlite);

    const res = await d1
      .prepare("WITH ranked AS (SELECT id, name FROM items ORDER BY id ASC) SELECT * FROM ranked")
      .all<{ id: number; name: string }>();

    expect(res.success).toBe(true);
    expect(res.results).toEqual([
      { id: 1, name: "alpha" },
      { id: 2, name: "beta" },
    ]);
    expect(res.meta.rows_read).toBe(2);
    expect(res.meta.rows_written).toBe(0);
  });

  test("handles WITH ... INSERT and WITH ... DELETE as DML", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
    const d1 = createSqliteD1Mock(sqlite);

    const insertRes = await d1
      .prepare("WITH seed(name) AS (SELECT 'gamma') INSERT INTO items (name) SELECT name FROM seed")
      .all();
    expect(insertRes.results).toEqual([]);
    expect(insertRes.meta.changes).toBe(1);

    const selectRes = await d1
      .prepare("WITH update_log AS (SELECT id, name FROM items) SELECT * FROM update_log")
      .all<{ id: number; name: string }>();
    expect(selectRes.results).toEqual([{ id: 1, name: "gamma" }]);
  });
});
