/// <reference types="bun" />
import { afterEach, describe, expect, test } from "bun:test";
import { copyToClipboard } from "../clipboard.ts";

const originalNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
const originalDocumentDesc = Object.getOwnPropertyDescriptor(globalThis, "document");

function restoreGlobals() {
  if (originalNavigatorDesc) {
    Object.defineProperty(globalThis, "navigator", originalNavigatorDesc);
  } else {
    delete (globalThis as Record<string, unknown>).navigator;
  }
  if (originalDocumentDesc) {
    Object.defineProperty(globalThis, "document", originalDocumentDesc);
  } else {
    delete (globalThis as Record<string, unknown>).document;
  }
}

function mockDocumentWithExecCommand(execResult: boolean) {
  const appended: unknown[] = [];
  let copiedValue = "";
  const fakeTextarea = {
    value: "",
    style: {} as Record<string, string>,
    setAttribute() {},
    focus() {},
    select() {
      copiedValue = this.value;
    },
    setSelectionRange() {},
    remove() {},
  };

  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      activeElement: null,
      body: {
        appendChild(el: unknown) {
          appended.push(el);
        },
      },
      getSelection() {
        return null;
      },
      createElement() {
        return fakeTextarea;
      },
      execCommand(cmd: string) {
        return cmd === "copy" ? execResult : false;
      },
    },
  });

  return {
    getCopiedValue: () => copiedValue,
    getAppendedCount: () => appended.length,
  };
}

describe("copyToClipboard", () => {
  afterEach(restoreGlobals);

  test("uses navigator.clipboard.writeText and invokes onSuccess", async () => {
    let written = "";
    let succeeded = false;
    let errored = false;

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        clipboard: {
          async writeText(text: string) {
            written = text;
          },
        },
      },
    });

    const ok = await copyToClipboard("hello-rin", {
      onSuccess: () => {
        succeeded = true;
      },
      onError: () => {
        errored = true;
      },
    });

    expect(ok).toBe(true);
    expect(written).toBe("hello-rin");
    expect(succeeded).toBe(true);
    expect(errored).toBe(false);
  });

  test("falls back to execCommand when navigator.clipboard is undefined (HTTP origin)", async () => {
    let succeeded = false;
    const dom = mockDocumentWithExecCommand(true);

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {},
    });

    const ok = await copyToClipboard("![](https://rin.example/a.png)", {
      onSuccess: () => {
        succeeded = true;
      },
    });

    expect(ok).toBe(true);
    expect(succeeded).toBe(true);
    expect(dom.getAppendedCount()).toBe(1);
    expect(dom.getCopiedValue()).toBe("![](https://rin.example/a.png)");
  });

  test("falls back to execCommand when writeText rejects", async () => {
    let succeeded = false;
    const dom = mockDocumentWithExecCommand(true);

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        clipboard: {
          async writeText() {
            throw new Error("NotAllowedError");
          },
        },
      },
    });

    const ok = await copyToClipboard("secret-token", {
      onSuccess: () => {
        succeeded = true;
      },
    });

    expect(ok).toBe(true);
    expect(succeeded).toBe(true);
    expect(dom.getCopiedValue()).toBe("secret-token");
  });

  test("invokes onError and returns false when both clipboard API and fallback fail", async () => {
    let capturedError: unknown = null;
    mockDocumentWithExecCommand(false);

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {},
    });

    const ok = await copyToClipboard("fail-text", {
      onError: (err) => {
        capturedError = err;
      },
    });

    expect(ok).toBe(false);
    expect(capturedError).toBeInstanceOf(Error);
  });
});
