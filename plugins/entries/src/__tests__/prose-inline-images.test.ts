import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const styles = readFileSync(resolve(import.meta.dir, "../styles.less"), "utf8").replace(
  /\s+/g,
  " ",
);

describe("prose multi-image layout (#637, #736)", () => {
  test("keeps sibling images inline with specificity above theme prose rules and no nested :has()", () => {
    expect(styles).toContain(".rin-prose[class] :is(p, li, td, th)");
    expect(styles).toContain("> img:has(+ img)");
    expect(styles).toContain("> img + img");
    expect(styles).toContain("> .rin-blurhash-wrap + .rin-blurhash-wrap");
    expect(styles).toContain("display: inline-block; margin: 0.25rem; vertical-align: middle;");
    expect(styles).not.toMatch(/:has\([^)]*:has\(/);
  });

  test("also keeps linked, mixed, and blurhash-wrapped linked sibling images inline without inner margins", () => {
    expect(styles).toContain("> img + a:has(> img)");
    expect(styles).toContain("> .rin-blurhash-wrap + a:has(> img)");
    expect(styles).toContain("> a:has(> img):has(+ a > img)");
    expect(styles).toContain("> a:has(> img) + a:has(> img)");
    expect(styles).toContain("> a:has(> .rin-blurhash-wrap) + a:has(> .rin-blurhash-wrap)");
    expect(styles).toContain("> img + a:has(> .rin-blurhash-wrap)");
    expect(styles).toContain("> img + a:has(> img) > img");
    expect(styles).toContain("> :is(.rin-blurhash-wrap, .rin-blurhash-wrap > img)");
    expect(styles).toContain("display: inline-block; margin: 0; vertical-align: middle;");
    expect(styles).not.toMatch(/:has\([^)]*:has\(/);
  });
});
