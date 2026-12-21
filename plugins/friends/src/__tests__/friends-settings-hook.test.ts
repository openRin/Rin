import { describe, expect, test } from "bun:test";
import { friendsSettingsSection } from "../server/settings.ts";
import { friendsServerPlugin } from "../server.ts";

describe("friends settings contracts", () => {
  test("friendsSettingsSection resolves cache scope accurately", () => {
    expect(friendsSettingsSection.resolveCacheScope?.({ noticeMd: "Hello" })).toBe("friends");
    expect(friendsSettingsSection.resolveCacheScope?.({ autoAccept: true })).toBe("none");
  });

  test("settings:before-save sanitizes control chars and trims noticeMd", () => {
    let hook:
      | ((payload: Record<string, unknown>) => Record<string, unknown> | undefined)
      | undefined;
    friendsServerPlugin.apply(
      {
        require: () => ({
          lazy: () => () => {},
          register: () => () => {},
        }),
        inject: () => {},
        provide: () => () => {},
        onDispose: () => {},
        service: () => undefined,
        emit: {} as never,
        on(name: string, fn: typeof hook) {
          if (name === "settings:before-save") hook = fn;
        },
      } as never,
      {},
    );
    expect(hook).toBeDefined();
    const res = hook!({
      sections: { friends: { noticeMd: "  Hello\x00\x07\nWorld\t!  " } },
      env: {},
      reqUrl: "https://rin.example/api/v1/admin/settings",
      prevByKey: new Map(),
    });
    expect((res?.sections as { friends?: { noticeMd?: string } })?.friends?.noticeMd).toBe(
      "Hello\nWorld\t!",
    );
  });
});
