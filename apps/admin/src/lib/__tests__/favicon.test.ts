import { describe, expect, test } from "bun:test";
import { FAVICON_STORAGE_KEY, syncDocumentFavicon } from "../favicon.ts";

interface MockLink {
  rel: string;
  href: string | null;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, value: string) => void;
  remove: () => void;
}

describe("syncDocumentFavicon", () => {
  test("sets link[rel=icon], persists to localStorage, and removes it without /favicon.png fallback when cleared", () => {
    const storage = new Map<string, string>();
    let currentLink: MockLink | null = null;
    const getLink = (): MockLink | null => currentLink;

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
          appendChild: (el: typeof currentLink) => {
            currentLink = el;
            return el;
          },
        },
        querySelector: (selector: string) => (selector === 'link[rel="icon"]' ? currentLink : null),
        createElement: () => {
          const el = {
            rel: "",
            href: null as string | null,
            getAttribute: (name: string) => (name === "href" ? el.href : null),
            setAttribute: (name: string, value: string) => {
              if (name === "href") el.href = value;
            },
            remove: () => {
              currentLink = null;
            },
          };
          return el;
        },
      },
    });

    try {
      syncDocumentFavicon("  https://cdn.example/icon.webp  ");
      expect(storage.get(FAVICON_STORAGE_KEY)).toBe("https://cdn.example/icon.webp");
      expect(getLink()?.getAttribute("href")).toBe("https://cdn.example/icon.webp");

      syncDocumentFavicon("/blob/site-favicon.png", true);
      expect(storage.get(FAVICON_STORAGE_KEY)).toBe("/blob/site-favicon.png");
      expect(getLink()?.getAttribute("href")).toMatch(/^\/blob\/site-favicon\.png\?v=\d+$/);

      syncDocumentFavicon("");
      expect(storage.has(FAVICON_STORAGE_KEY)).toBe(false);
      expect(getLink()).toBeNull();
    } finally {
      Object.defineProperty(globalThis, "document", { configurable: true, value: origDoc });
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: origStorage });
    }
  });
});
