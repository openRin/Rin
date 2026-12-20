import { describe, expect, test } from "bun:test";
import { compileMomentHtml, sanitizeMomentTranslations } from "../server/moments-helpers.ts";

describe("compileMomentHtml parity with entries (openRin/Rin#742)", () => {
  test("preserves safe <style> blocks and strips dangerous CSS rules", async () => {
    const md = [
      '<style>.dl-btn { color: #1d4ed8; behavior: url(x); } @import "https://evil.test/a.css";</style>',
      "",
      '<div class="dl-btn">Download</div>',
    ].join("\n");

    const html = await compileMomentHtml(md);
    expect(html).toContain("<style>");
    expect(html).toContain("color: #1d4ed8");
    expect(html).not.toContain("behavior");
    expect(html).not.toContain("@import");
    expect(html).toContain('class="dl-btn"');
  });

  test("preserves safe <style> blocks when pre-rendered suppliedHtml is provided", async () => {
    const supplied =
      '<style>.card { padding: 8px; } .bad { behavior: url(x); }</style><div class="card">Hi</div><script>alert(1)</script>';
    const html = await compileMomentHtml("fallback", supplied);
    expect(html).toContain("<style>");
    expect(html).toContain("padding: 8px");
    expect(html).not.toContain("behavior");
    expect(html).not.toContain("<script");
  });

  test("forwards markdownHooks to compileMomentHtml and sanitizeMomentTranslations", async () => {
    const hooks = {
      afterRender: [(html: string) => html.replace("TOKEN", "REPLACED")],
    };
    const html = await compileMomentHtml("Hello TOKEN", undefined, hooks);
    expect(html).toContain("REPLACED");

    const translations = await sanitizeMomentTranslations(
      { en: { contentMd: "Body TOKEN" } },
      hooks,
    );
    expect(translations.en?.renderedHtml).toContain("REPLACED");
  });
});
