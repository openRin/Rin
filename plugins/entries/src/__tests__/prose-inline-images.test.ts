import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const styles = readFileSync(resolve(import.meta.dir, "../styles.less"), "utf8").replace(
  /\s+/g,
  " ",
);

describe("prose multi-image layout (#637)", () => {
  test("keeps sibling images in the same paragraph or list item inline so rows wrap naturally", () => {
    expect(styles).toContain(
      ".rin-prose :is(p, li, td, th):has(> img + img) > img { display: inline-block; margin: 0.25rem; vertical-align: middle; }",
    );
  });

  test("also keeps linked and mixed sibling images inline", () => {
    expect(styles).toContain(
      ".rin-prose :is(p, li, td, th):has(> :is(img, a:has(> img)) + :is(img, a:has(> img)))",
    );
    expect(styles).toContain("> a:has(> img) { display: inline-block; margin: 0.25rem;");
    expect(styles).toContain("> a:has(> img) > img { display: inline-block; margin: 0;");
  });
});
