import { describe, expect, test } from "bun:test";
import { createTranslator, type TranslationKey } from "@openrin/i18n";
import { BUNDLED_ADMIN_PLUGINS } from "../../../../apps/admin/src/generated/plugins.ts";
import { createAdminPluginHost } from "../lib/admin-kernel.ts";

describe("Bundled admin plugin nav and route i18n keys", () => {
  test("every registered navItem labelKey and route titleKey resolves in zh-CN and en", async () => {
    const host = createAdminPluginHost(BUNDLED_ADMIN_PLUGINS);
    const allEnabled = Object.fromEntries(BUNDLED_ADMIN_PLUGINS.map((p) => [p.id, true]));
    await host.reconcile(allEnabled);

    const routes: Array<{ meta?: Record<string, unknown> }> = [];
    host.attachRouter({
      hasRoute: () => false,
      addRoute: (
        parentOrRoute: string | { meta?: Record<string, unknown> },
        maybeRaw?: { meta?: Record<string, unknown> },
      ) => {
        if (typeof parentOrRoute === "string" && maybeRaw) {
          routes.push(maybeRaw);
        }
      },
      currentRoute: { value: { meta: {}, params: {} } },
      replace: async () => {},
    } as never);

    const navItems = host.navItems.value;
    expect(navItems.length).toBeGreaterThan(0);
    expect(routes.length).toBeGreaterThan(0);

    const zhT = createTranslator("zh-CN");
    const enT = createTranslator("en");

    for (const item of navItems) {
      if (!item.labelKey) continue;
      const key = item.labelKey as TranslationKey;
      expect(zhT(key)).not.toBe(item.labelKey);
      expect(enT(key)).not.toBe(item.labelKey);
    }

    for (const route of routes) {
      const titleKey = route.meta?.titleKey;
      expect(typeof titleKey).toBe("string");
      const key = titleKey as TranslationKey;
      expect(zhT(key)).not.toBe(titleKey);
      expect(enT(key)).not.toBe(titleKey);
    }
  });
});
