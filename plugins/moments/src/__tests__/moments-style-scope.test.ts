import { describe, expect, test } from "bun:test";
import { scopeMomentStyleBlocks } from "../lib/scope-styles.ts";

describe("scopeMomentStyleBlocks", () => {
  test("wraps <style> blocks in @scope bound to the moment id and preserves nested @media", () => {
    const input =
      "<style>p { color: red; } @media (min-width: 600px) { .a { content: '}'; } }</style><p>Hi</p>";
    const out = scopeMomentStyleBlocks(input, 42);
    expect(out).toBe(
      `<style>@scope ([data-rin-moment-scope="m-42"]) { p { color: red; } @media (min-width: 600px) { .a { content: '}'; } } }</style><p>Hi</p>`,
    );
  });

  test("returns HTML unchanged when no <style> tag is present", () => {
    const input = "<p>Plain moment</p>";
    expect(scopeMomentStyleBlocks(input, 1)).toBe(input);
  });

  test("drops malformed or unbalanced-brace <style> blocks that could break out of @scope", () => {
    const breakout = "<style>p{color:red}} body{display:none} /*</style><p>Safe</p>";
    expect(scopeMomentStyleBlocks(breakout, 7)).toBe("<p>Safe</p>");
  });
});
