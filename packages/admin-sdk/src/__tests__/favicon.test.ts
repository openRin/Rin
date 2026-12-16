import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  EMPTY_FAVICON_HREF,
  FAVICON_STORAGE_KEY,
  inferFaviconMimeType,
  syncDocumentFavicon,
} from "../lib/favicon.ts";

interface MockLink {
  rel: string;
  attrs: Record<string, string>;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  remove: () => void;
}

describe("syncDocumentFavicon", () => {
  test("infers MIME types for webp, png, svg, and ico", () => {
    expect(inferFaviconMimeType("/blob/icon.webp?v=1")).toBe("image/webp");
    expect(inferFaviconMimeType("/blob/icon.PNG#hash")).toBe("image/png");
    expect(inferFaviconMimeType("/blob/icon.svg")).toBe("image/svg+xml");
    expect(inferFaviconMimeType("/favicon.ico")).toBe("image/x-icon");
    expect(inferFaviconMimeType("/blob/icon")).toBeUndefined();
  });

  test("sets link[rel=icon], type, apple-touch-icon, persists to localStorage, and resets to data:, when cleared", () => {
    const storage = new Map<string, string>();
    const links = new Map<string, MockLink>();
    const getLink = (rel: string): MockLink | null => links.get(rel) ?? null;

    const origDoc = globalThis.document;
    const origStorage = globalThis.localStorage;

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
    });

    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        head: {
          appendChild: (el: MockLink) => {
            links.set(el.rel, el);
            return el;
          },
        },
        querySelector: (selector: string) => {
          if (selector === 'link[rel="icon"]') return getLink("icon");
          if (selector === 'link[rel="apple-touch-icon"]') return getLink("apple-touch-icon");
          return null;
        },
        createElement: () => {
          const el: MockLink = {
            rel: "",
            attrs: {},
            getAttribute: (name: string) => el.attrs[name] ?? null,
            setAttribute: (name: string, value: string) => {
              el.attrs[name] = value;
            },
            removeAttribute: (name: string) => {
              delete el.attrs[name];
            },
            remove: () => {
              links.delete(el.rel);
            },
          };
          return el;
        },
      },
    });

    try {
      syncDocumentFavicon("  https://cdn.example/icon.webp  ");
      expect(storage.get(FAVICON_STORAGE_KEY)).toBe("https://cdn.example/icon.webp");
      expect(getLink("icon")?.getAttribute("href")).toBe("https://cdn.example/icon.webp");
      expect(getLink("icon")?.getAttribute("type")).toBe("image/webp");
      expect(getLink("apple-touch-icon")?.getAttribute("href")).toBe(
        "https://cdn.example/icon.webp",
      );

      syncDocumentFavicon("/blob/site-favicon.png", true);
      expect(storage.get(FAVICON_STORAGE_KEY)).toBe("/blob/site-favicon.png");
      expect(getLink("icon")?.getAttribute("href")).toMatch(/^\/blob\/site-favicon\.png\?v=\d+$/);
      expect(getLink("icon")?.getAttribute("type")).toBe("image/png");
      expect(getLink("apple-touch-icon")?.getAttribute("href")).toMatch(
        /^\/blob\/site-favicon\.png\?v=\d+$/,
      );

      syncDocumentFavicon("");
      expect(storage.has(FAVICON_STORAGE_KEY)).toBe(false);
      expect(getLink("icon")?.getAttribute("href")).toBe(EMPTY_FAVICON_HREF);
      expect(getLink("icon")?.getAttribute("type")).toBeNull();
      expect(getLink("apple-touch-icon")).toBeNull();
    } finally {
      Object.defineProperty(globalThis, "document", { configurable: true, value: origDoc });
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: origStorage });
    }
  });

  test("admin index.html provides data:, favicon placeholder and Rocket Loader opt-out", () => {
    const html = readFileSync(
      resolve(import.meta.dir, "../../../../apps/admin/index.html"),
      "utf8",
    );
    expect(html).toContain('<link rel="icon" href="data:," />');
    expect(html).toContain('data-cfasync="false"');
  });
});
