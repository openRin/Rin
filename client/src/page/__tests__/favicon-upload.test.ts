import "../../test/setup";
import { expect, it } from "bun:test";
import type { TFunction } from "i18next";
import { uploadFavicon } from "../settings-helpers";

it("refreshes the tab icon only after a successful upload", async () => {
  const icon = document.createElement("link");
  icon.rel = "icon";
  icon.href = "/favicon/original";
  document.head.append(icon);
  const fetchBefore = globalThis.fetch;
  const file = new File(["icon"], "favicon.png", { type: "image/png" });
  const t = ((key: string) => key) as TFunction;
  try {
    for (const status of [500, 200]) {
      globalThis.fetch = (async () => new Response(null, { status })) as typeof fetch;
      await uploadFavicon(file, t, () => {});
      if (status === 500) {
        expect(icon.getAttribute("href")).toBe("/favicon/original");
      } else {
        expect(icon.getAttribute("href")).toMatch(/^\/favicon\/original\?v=\d+$/);
      }
    }
  } finally {
    globalThis.fetch = fetchBefore;
    icon.remove();
  }
});
