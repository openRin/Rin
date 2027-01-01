import { afterEach, beforeAll, describe, expect, type Mock, mock, spyOn, test } from "bun:test";
import type { CommentDTO } from "@openrin/blog-core/contracts";
import type { UserDTO } from "@openrin/contracts/lite";
import * as uiDom from "@openrin/ui/dom";
import { loadCommentsPublicTranslator } from "../i18n/island-async.ts";
import type { CommentDrawerOptions } from "../island/comment-drawer.ts";
import * as drawerModule from "../island/comment-drawer.ts";
import * as highlightModule from "../island/comment-highlight.ts";
import type { CommentPopoverHandle } from "../island/comment-popover.ts";
import * as popoverModule from "../island/comment-popover.ts";
import type { CommentSortOrder } from "../island/comment-sort.ts";
import * as sortModule from "../island/comment-sort.ts";
import * as draftModule from "../island/draft-storage.ts";
import {
  legacyDraftStorageKey,
  loadCommentDraft,
  saveCommentDraft,
} from "../island/draft-storage.ts";
import {
  COMMENT_GUEST_PROFILE_KEY,
  loadGuestProfile,
  saveGuestProfile,
} from "../island/guest-profile-storage.ts";
import * as islandDomModule from "../island/island-dom.ts";
import type { PendingCommentRecord } from "../island/pending-storage.ts";
import * as pendingModule from "../island/pending-storage.ts";
import defaultMountCommentsIsland, {
  type CommentsIslandProps,
  mountCommentsIsland,
} from "../island.ts";

type Listener = (event: Event) => unknown;
type Translator = Awaited<ReturnType<typeof loadCommentsPublicTranslator>>;
type DelegationHandlers = Parameters<typeof highlightModule.bindCommentsDelegation>[0];
type FetchHandler = (url: string, init?: RequestInit) => Promise<Response>;

interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

interface CreatedEl {
  tag: string;
  attrs: Record<string, unknown> | null | undefined;
  node: MiniElement;
}

interface TurnstileInstance {
  siteKey: string;
  element: MiniElement;
  reset: Mock<() => void>;
  destroy: Mock<() => void>;
  ensureRendered: Mock<() => void>;
  emitToken: (token: string) => void;
}

interface HarnessOptions {
  props?: Partial<CommentsIslandProps>;
  sortOrder?: CommentSortOrder;
  hash?: string;
  withCommentsRoot?: boolean;
  rootTimezone?: string;
  commentsTimezone?: string;
  commentsRect?: Partial<Rect>;
  drawerInitiallyOpen?: boolean;
  storage?: MemoryStorage;
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

class MiniNode {
  parentElement: MiniElement | null = null;
  get textContent(): string {
    return "";
  }
  set textContent(_value: string) {}
}

class MiniText extends MiniNode {
  private text: string;
  constructor(text: string) {
    super();
    this.text = text;
  }
  override get textContent(): string {
    return this.text;
  }
  override set textContent(value: string) {
    this.text = value;
  }
}

const realEl = uiDom.el;
const activeSpies: Array<{ mockRestore: () => void }> = [];
const savedGlobalDescriptors = new Map<string, PropertyDescriptor | undefined>();

function trackSpy<T extends { mockRestore: () => void }>(spy: T): T {
  activeSpies.push(spy);
  return spy;
}

function installGlobal(name: string, value: unknown): void {
  if (!savedGlobalDescriptors.has(name)) {
    savedGlobalDescriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  }
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

function toCamelDataKey(attr: string): string {
  return attr.slice(5).replace(/-([a-z])/g, (_m, ch: string) => ch.toUpperCase());
}

function matchesSimple(el: MiniElement, rawSelector: string): boolean {
  let selector = rawSelector.trim();
  const attrBlocks = [...selector.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1] ?? "");
  selector = selector.replace(/\[[^\]]+\]/g, "");
  const idMatch = selector.match(/#([\w-]+)/);
  if (idMatch?.[1] && el.id !== idMatch[1]) return false;
  const classes = [...selector.matchAll(/\.([\w-]+)/g)].map((m) => m[1] ?? "");
  for (const cls of classes) {
    if (!el.className.split(/\s+/).includes(cls)) return false;
  }
  const tag = selector
    .replace(/#[\w-]+/g, "")
    .replace(/\.[\w-]+/g, "")
    .trim()
    .toUpperCase();
  if (tag && el.tagName !== tag) return false;
  for (const block of attrBlocks) {
    const [rawKey, rawValue] = block.split("=").map((part) => part.trim());
    if (!rawKey) return false;
    const value = el.getAttribute(rawKey);
    if (value === null) return false;
    if (rawValue !== undefined && value !== rawValue.replace(/^["']|["']$/g, "")) return false;
  }
  return true;
}

class MiniElement extends MiniNode {
  readonly tagName: string;
  id = "";
  className = "";
  hidden = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  childNodes: MiniNode[] = [];
  value = "";
  required = false;
  disabled = false;
  placeholder = "";
  rows = 0;
  tabIndex = 0;
  offsetWidth = 360;
  offsetHeight = 260;
  selectionStart = 0;
  selectionEnd = 0;
  rect: Rect = { left: 20, right: 200, top: 120, bottom: 160, width: 180, height: 40 };
  private listeners = new Map<string, Listener[]>();

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  classList = {
    add: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const name of names) set.add(name);
      this.className = [...set].join(" ");
    },
    remove: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const name of names) set.delete(name);
      this.className = [...set].join(" ");
    },
    contains: (name: string) => this.className.split(/\s+/).includes(name),
  };

  get children(): MiniElement[] {
    return this.childNodes.filter((node): node is MiniElement => node instanceof MiniElement);
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }

  get isConnected(): boolean {
    let cur: MiniElement | null = this;
    while (cur) {
      if (cur.tagName === "BODY") return true;
      cur = cur.parentElement;
    }
    return false;
  }

  get offsetParent(): MiniElement | null {
    return this.hidden ? null : this.parentElement;
  }

  override get textContent(): string {
    return this.childNodes.map((node) => node.textContent).join("");
  }

  override set textContent(value: string) {
    for (const node of this.childNodes) node.parentElement = null;
    this.childNodes = value ? [new MiniText(value)] : [];
  }

  appendChild<T extends MiniElement>(node: T): T {
    this.append(node);
    return node;
  }

  append(...nodes: Array<MiniNode | string>): void {
    for (const raw of nodes) {
      const node = typeof raw === "string" ? new MiniText(raw) : raw;
      node.parentElement?.removeChildNode(node);
      node.parentElement = this;
      this.childNodes.push(node);
    }
  }

  removeChildNode(node: MiniNode): void {
    this.childNodes = this.childNodes.filter((child) => child !== node);
    if (node.parentElement === this) node.parentElement = null;
  }

  insertBefore(node: MiniElement, ref: MiniNode | null): MiniElement {
    node.parentElement?.removeChildNode(node);
    node.parentElement = this;
    const index = ref ? this.childNodes.indexOf(ref) : -1;
    if (index < 0) this.childNodes.push(node);
    else this.childNodes.splice(index, 0, node);
    return node;
  }

  replaceChildren(...nodes: Array<MiniNode | string>): void {
    for (const node of this.childNodes) node.parentElement = null;
    this.childNodes = [];
    this.append(...nodes);
  }

  remove(): void {
    this.parentElement?.removeChildNode(this);
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((child) => child.contains(target));
  }

  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === "id") this.id = str;
    if (name === "class") this.className = str;
    if (name.startsWith("data-")) this.dataset[toCamelDataKey(name)] = str;
  }

  getAttribute(name: string): string | null {
    if (this.attributes.has(name)) return this.attributes.get(name) ?? null;
    if (name.startsWith("data-")) return this.dataset[toCamelDataKey(name)] ?? null;
    return null;
  }

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name.startsWith("data-")) delete this.dataset[toCamelDataKey(name)];
  }

  matchesSelector(selector: string): boolean {
    return selector.split(",").some((part) => matchesSimple(this, part));
  }

  allMatches(selector: string, includeSelf = false): MiniElement[] {
    const out: MiniElement[] = [];
    if (includeSelf && this.matchesSelector(selector)) out.push(this);
    for (const child of this.children) out.push(...child.allMatches(selector, true));
    return out;
  }

  querySelector(selector: string): MiniElement | null {
    return this.allMatches(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): MiniElement[] {
    return this.allMatches(selector);
  }

  findById(id: string): MiniElement | null {
    if (this.id === id) return this;
    for (const child of this.children) {
      const hit = child.findById(id);
      if (hit) return hit;
    }
    return null;
  }

  closest(selector: string): MiniElement | null {
    let cur: MiniElement | null = this;
    while (cur) {
      if (cur.matchesSelector(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((fnItem) => fnItem !== fn),
    );
  }

  async trigger(type: string, extra: Record<string, unknown> = {}): Promise<void> {
    const event = {
      type,
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
      ...extra,
    } as unknown as Event;
    const pending = (this.listeners.get(type) ?? []).map((fn) => fn(event));
    await Promise.all(pending);
  }

  getBoundingClientRect(): Rect {
    return { ...this.rect };
  }

  focus = mock((_opts?: FocusOptions) => {});
  setSelectionRange = mock((start: number, end: number) => {
    this.selectionStart = start;
    this.selectionEnd = end;
  });
  scrollIntoView = mock((_opts?: unknown) => {});
}

function jsonResponse(body: unknown, ok = true, status?: number): Response {
  return {
    ok,
    status: status ?? (ok ? 200 : 400),
    json: async () => body,
  } as unknown as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushAsync(ticks = 12): Promise<void> {
  for (let i = 0; i < ticks; i++) await Promise.resolve();
}

function makeComment(overrides: Partial<CommentDTO> = {}): CommentDTO {
  return {
    id: 101,
    entryId: 7,
    parentId: null,
    authorName: "Alice",
    authorAvatar: null,
    authorWebsite: null,
    isRegisteredUser: false,
    content: "A comment body",
    status: "approved",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeUser(overrides: Partial<UserDTO> = {}): UserDTO {
  return {
    id: 1,
    username: "member",
    displayName: "Member",
    email: "member@example.com",
    avatarUrl: null,
    role: "member",
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

let t: Translator;
beforeAll(async () => {
  t = await loadCommentsPublicTranslator("en");
});

afterEach(() => {
  for (const spy of activeSpies.splice(0).reverse()) spy.mockRestore();
  for (const [name, descriptor] of savedGlobalDescriptors) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  savedGlobalDescriptors.clear();
});

function createHarness(options: HarnessOptions = {}) {
  const entryId = options.props?.entryId ?? 7;
  const locale = options.props?.locale ?? "en";
  const props: CommentsIslandProps = { entryId, locale, ...options.props };
  const storage = options.storage ?? new MemoryStorage();
  const body = new MiniElement("body");
  const head = new MiniElement("head");
  const documentElement = new MiniElement("html");
  documentElement.append(head, body);
  const root = new MiniElement("div");
  body.appendChild(root);

  const list = new MiniElement("ol");
  list.dataset.rinStaticComments = "";
  const sortBtn = new MiniElement("button");
  sortBtn.dataset.rinCommentsSortBtn = "";

  let commentsRoot: MiniElement | null = null;
  if (options.withCommentsRoot !== false) {
    commentsRoot = new MiniElement("div");
    commentsRoot.dataset.rinCommentsRoot = "";
    commentsRoot.dataset.rinTimezone = options.commentsTimezone ?? "";
    if (!options.commentsTimezone) delete commentsRoot.dataset.rinTimezone;
    root.dataset.rinTimezone = options.rootTimezone ?? "UTC";
    if (options.rootTimezone === undefined) root.dataset.rinTimezone = "UTC";
    const defaultRect: Rect = {
      left: 0,
      right: 800,
      top: 700,
      bottom: 900,
      width: 800,
      height: 200,
    };
    commentsRoot.rect = { ...defaultRect, ...options.commentsRect };
    commentsRoot.append(list, sortBtn);
    body.appendChild(commentsRoot);
  } else {
    root.dataset.rinTimezone = options.rootTimezone ?? "UTC";
    root.append(list, sortBtn);
  }

  const winListeners = new Map<string, Listener[]>();
  const docListeners = new Map<string, Listener[]>();
  const fakeWindow: Record<string, unknown> = {
    innerWidth: 1024,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    localStorage: storage,
    location: { hash: options.hash ?? "" },
    addEventListener: (type: string, fn: Listener) => {
      winListeners.set(type, [...(winListeners.get(type) ?? []), fn]);
    },
    removeEventListener: (type: string, fn: Listener) => {
      winListeners.set(
        type,
        (winListeners.get(type) ?? []).filter((item) => item !== fn),
      );
    },
  };

  installGlobal("Node", MiniNode);
  installGlobal("HTMLElement", MiniElement);
  installGlobal("localStorage", storage);
  installGlobal("window", fakeWindow);
  const fakeDocument: Record<string, unknown> = {
    body,
    head,
    documentElement,
    activeElement: null,
    createElement: (tag: string) => new MiniElement(tag),
    createElementNS: (_ns: string, tag: string) => new MiniElement(tag),
    createTextNode: (text: string) => new MiniText(text),
    querySelector: (selector: string) =>
      body.matchesSelector(selector) ? body : body.querySelector(selector),
    querySelectorAll: (selector: string) => body.allMatches(selector, true),
    getElementById: (id: string) => body.findById(id),
    addEventListener: (type: string, fn: Listener) => {
      docListeners.set(type, [...(docListeners.get(type) ?? []), fn]);
    },
    removeEventListener: (type: string, fn: Listener) => {
      docListeners.set(
        type,
        (docListeners.get(type) ?? []).filter((item) => item !== fn),
      );
    },
  };
  installGlobal("document", fakeDocument);

  interface FakeTimer {
    callback: (...args: unknown[]) => void;
    ms: number;
    args: unknown[];
    cancelled: boolean;
    ran: boolean;
  }
  const timers: FakeTimer[] = [];
  installGlobal(
    "setTimeout",
    (callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      timers.push({ callback, ms: ms ?? 0, args, cancelled: false, ran: false });
      return timers.length;
    },
  );
  installGlobal("clearTimeout", (id?: number) => {
    const timer = typeof id === "number" ? timers[id - 1] : undefined;
    if (timer) timer.cancelled = true;
  });

  let rafSeq = 0;
  const rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
  installGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = ++rafSeq;
    rafQueue.push({ id, cb });
    return id;
  });
  installGlobal("cancelAnimationFrame", (id: number) => {
    const index = rafQueue.findIndex((item) => item.id === id);
    if (index >= 0) rafQueue.splice(index, 1);
  });

  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const state = {
    fetchHandler: (async (url: string) => {
      if (url === "/api/v1/auth/me") return jsonResponse({ user: null, authMode: "cookie" });
      return jsonResponse({ comment: makeComment({ id: 900, content: "Default approved" }) });
    }) as FetchHandler,
    pendingToRestore: [] as PendingCommentRecord[],
  };

  installGlobal(
    "fetch",
    mock(async (input: unknown, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : ((input as { url?: string })?.url ?? String(input));
      requests.push({ url, init });
      return state.fetchHandler(url, init);
    }),
  );

  const created: CreatedEl[] = [];
  trackSpy(
    spyOn(uiDom, "el").mockImplementation(((
      tag: string,
      attrs?: Record<string, unknown> | null,
      ...children: unknown[]
    ) => {
      const node = (realEl as unknown as (...args: unknown[]) => MiniElement)(
        tag,
        attrs,
        ...children,
      );
      created.push({ tag, attrs, node });
      return node;
    }) as unknown as typeof uiDom.el),
  );
  trackSpy(
    spyOn(uiDom, "lucideSvg").mockImplementation(
      () => new MiniElement("svg") as unknown as SVGSVGElement,
    ),
  );
  const toastSpy = trackSpy(spyOn(uiDom, "showToast").mockImplementation(() => {}));

  const turnstiles: TurnstileInstance[] = [];
  const turnstileSpy = trackSpy(
    spyOn(uiDom, "createTurnstileWidget").mockImplementation((siteKey, onToken) => {
      const element = new MiniElement("div");
      const reset = mock(() => {});
      const destroy = mock(() => {});
      const ensureRendered = mock(() => {});
      turnstiles.push({
        siteKey,
        element,
        reset,
        destroy,
        ensureRendered,
        emitToken: (token: string) => onToken(token),
      });
      return { element: element as unknown as HTMLDivElement, reset, destroy, ensureRendered };
    }),
  );

  let delegationHandlers: DelegationHandlers | null = null;
  trackSpy(
    spyOn(highlightModule, "bindCommentsDelegation").mockImplementation((handlers) => {
      delegationHandlers = handlers;
    }),
  );
  const scrollAndHighlight = mock((_id: number, _updateHash?: boolean) => {});
  trackSpy(
    spyOn(highlightModule, "createCommentHighlighter").mockImplementation(() => ({
      scrollAndHighlight,
    })),
  );

  const loadSortSpy = trackSpy(
    spyOn(sortModule, "loadCommentSortOrder").mockImplementation(
      () => options.sortOrder ?? "newest",
    ),
  );
  const saveSortSpy = trackSpy(
    spyOn(sortModule, "saveCommentSortOrder").mockImplementation(() => {}),
  );
  const sortListSpy = trackSpy(spyOn(sortModule, "sortCommentList").mockImplementation(() => {}));
  const updateSortBtnSpy = trackSpy(
    spyOn(sortModule, "updateSortButton").mockImplementation(() => {}),
  );

  const appendSpy = trackSpy(
    spyOn(islandDomModule, "appendCommentToThread").mockImplementation(() => true),
  );
  const renderIdentitySpy = trackSpy(
    spyOn(islandDomModule, "renderCommentIdentity").mockImplementation(() => {}),
  );
  const resolveTzSpy = trackSpy(spyOn(islandDomModule, "resolveCommentsTimeZone"));

  const pruneSpy = trackSpy(
    spyOn(pendingModule, "pruneApprovedPendingComments").mockImplementation(
      () => state.pendingToRestore,
    ),
  );
  const savePendingSpy = trackSpy(
    spyOn(pendingModule, "savePendingComment").mockImplementation(() => []),
  );
  const incrementCountSpy = trackSpy(
    spyOn(drawerModule, "incrementCommentsCount").mockImplementation(() => 1),
  );

  let drawerOpen = options.drawerInitiallyOpen ?? false;
  let drawerOptionsRef: CommentDrawerOptions | null = null;
  const drawerOpenMock = mock((_trigger?: HTMLElement | null, _opts?: { focusClose?: boolean }) => {
    drawerOpen = true;
  });
  const drawerCloseMock = mock((_opts?: { restoreFocus?: boolean; immediate?: boolean }) => {
    if (!drawerOpen) return;
    drawerOpen = false;
    drawerOptionsRef?.onBeforeClose?.();
  });
  trackSpy(
    spyOn(drawerModule, "createCommentDrawer").mockImplementation((drawerOpts) => {
      drawerOptionsRef = drawerOpts;
      const handle = {
        backdrop: new MiniElement("div"),
        panel: new MiniElement("aside"),
        body: new MiniElement("div"),
        fabTrigger: new MiniElement("button"),
        tocTrigger: null,
        open: drawerOpenMock,
        close: drawerCloseMock,
        isOpen: () => drawerOpen,
        destroy: () => {},
      };
      return handle as unknown as ReturnType<typeof drawerModule.createCommentDrawer>;
    }),
  );

  const popoverElement = new MiniElement("div");
  let popoverIsOpen = false;
  let popoverAnchor: HTMLElement | null = null;
  let popoverOptionsRef: Parameters<typeof popoverModule.createCommentPopover>[0] | null = null;
  const popoverOpenMock = mock((anchor: HTMLElement) => {
    popoverIsOpen = true;
    popoverAnchor = anchor;
  });
  const popoverCloseMock = mock((opts?: { restoreFocus?: boolean }) => {
    if (!popoverIsOpen) return;
    popoverIsOpen = false;
    const prev = popoverAnchor;
    popoverAnchor = null;
    popoverOptionsRef?.onClose?.();
    if (opts?.restoreFocus) prev?.focus();
  });
  const popoverSetTitleMock = mock((_title: string) => {});
  const popoverRepositionMock = mock(() => {});
  trackSpy(
    spyOn(popoverModule, "createCommentPopover").mockImplementation((popoverOpts) => {
      popoverOptionsRef = popoverOpts;
      const handle: CommentPopoverHandle = {
        element: popoverElement as unknown as HTMLElement,
        open: popoverOpenMock,
        close: popoverCloseMock,
        isOpen: () => popoverIsOpen,
        getAnchor: () => popoverAnchor,
        setTitle: popoverSetTitleMock,
        reposition: popoverRepositionMock,
        destroy: () => {},
      };
      return handle;
    }),
  );

  const findCreated = (pred: (item: CreatedEl) => boolean): MiniElement => {
    const hit = created.find(pred);
    if (!hit) throw new Error("Expected element created via el()");
    return hit.node;
  };
  const fields = {
    get form() {
      return findCreated((item) => item.tag === "form");
    },
    get content() {
      return findCreated((item) => item.tag === "textarea");
    },
    get name() {
      return findCreated((item) => item.tag === "input" && item.attrs?.name === "author");
    },
    get email() {
      return findCreated((item) => item.tag === "input" && item.attrs?.name === "email");
    },
    get website() {
      return findCreated((item) => item.tag === "input" && item.attrs?.name === "url");
    },
    get submitBtn() {
      return findCreated((item) => item.tag === "button" && item.attrs?.type === "submit");
    },
  };

  const requireDelegation = (): DelegationHandlers => {
    if (!delegationHandlers) throw new Error("bindCommentsDelegation was not called");
    return delegationHandlers;
  };

  return {
    props,
    storage,
    body,
    root,
    commentsRoot,
    list,
    sortBtn,
    popoverElement,
    fields,
    state,
    requests,
    turnstiles,
    turnstileSpy,
    toastSpy,
    appendSpy,
    renderIdentitySpy,
    resolveTzSpy,
    pruneSpy,
    savePendingSpy,
    incrementCountSpy,
    loadSortSpy,
    saveSortSpy,
    sortListSpy,
    updateSortBtnSpy,
    scrollAndHighlight,
    popoverOpenMock,
    popoverCloseMock,
    popoverSetTitleMock,
    popoverRepositionMock,
    drawerOpenMock,
    get drawerOptions(): CommentDrawerOptions {
      if (!drawerOptionsRef) throw new Error("createCommentDrawer was not called");
      return drawerOptionsRef;
    },
    get delegation(): DelegationHandlers {
      return requireDelegation();
    },
    get popover(): CommentPopoverHandle {
      return {
        element: popoverElement as unknown as HTMLElement,
        open: popoverOpenMock,
        close: popoverCloseMock,
        isOpen: () => popoverIsOpen,
        getAnchor: () => popoverAnchor,
        setTitle: popoverSetTitleMock,
        reposition: popoverRepositionMock,
        destroy: () => {},
      };
    },
    get isDrawerOpen() {
      return drawerOpen;
    },
    async mount() {
      await mountCommentsIsland(root as unknown as HTMLElement, props);
    },
    async openNew(anchor: MiniElement) {
      requireDelegation().onNewComment(anchor as unknown as HTMLElement);
      await flushAsync();
    },
    async openReply(anchor: MiniElement, id: number, authorName: string) {
      requireDelegation().onReply(anchor as unknown as HTMLElement, { id, authorName });
      await flushAsync();
    },
    async submitForm() {
      await fields.form.trigger("submit");
    },
    runTimeouts(ms = 800) {
      const matching = timers.filter((item) => item.ms === ms && !item.cancelled && !item.ran);
      for (const item of matching) {
        item.ran = true;
        item.callback(...item.args);
      }
      return matching.length;
    },
    timers,
    flushRaf() {
      const batch = rafQueue.splice(0);
      for (const item of batch) item.cb(0);
      return batch.length;
    },
    rafQueue,
    setHash(hash: string) {
      (fakeWindow.location as { hash: string }).hash = hash;
    },
    emitWindow(type: string) {
      const event = { type, preventDefault() {} } as unknown as Event;
      for (const fn of [...(winListeners.get(type) ?? [])]) fn(event);
    },
  };
}

describe("mountCommentsIsland black-box invariants", () => {
  test("(1) oldest sort order applies initial sort and button update; toggles persist true", async () => {
    const h = createHarness({ sortOrder: "oldest" });
    await h.mount();

    expect(h.loadSortSpy).toHaveBeenCalledTimes(1);
    expect(h.sortListSpy).toHaveBeenCalledTimes(1);
    expect(h.sortListSpy).toHaveBeenCalledWith(h.list, "oldest");
    expect(h.updateSortBtnSpy).toHaveBeenCalledTimes(1);
    expect(h.updateSortBtnSpy.mock.calls[0]?.[0]).toBe(h.sortBtn as unknown as HTMLElement);
    expect(h.updateSortBtnSpy.mock.calls[0]?.[1]).toBe("oldest");
    expect(h.saveSortSpy).not.toHaveBeenCalled();

    h.delegation.onToggleSort?.(h.sortBtn as unknown as HTMLElement);
    expect(h.saveSortSpy).toHaveBeenCalledTimes(1);
    expect(h.saveSortSpy).toHaveBeenLastCalledWith("newest");
    expect(h.sortListSpy).toHaveBeenLastCalledWith(h.list, "newest");
    expect(h.updateSortBtnSpy).toHaveBeenLastCalledWith(h.sortBtn, "newest", expect.any(Function));

    h.delegation.onToggleSort?.(h.sortBtn as unknown as HTMLElement);
    expect(h.saveSortSpy).toHaveBeenCalledTimes(2);
    expect(h.saveSortSpy).toHaveBeenLastCalledWith("oldest");
    expect(h.sortListSpy).toHaveBeenLastCalledWith(h.list, "oldest");
  });

  test("(1) newest sort order skips initial re-sort and toggles to persisted oldest", async () => {
    const h = createHarness({ sortOrder: "newest" });
    await h.mount();

    expect(h.sortListSpy).not.toHaveBeenCalled();
    expect(h.updateSortBtnSpy).not.toHaveBeenCalled();
    expect(h.saveSortSpy).not.toHaveBeenCalled();

    h.delegation.onToggleSort?.(h.sortBtn as unknown as HTMLElement);
    expect(h.sortListSpy).toHaveBeenCalledTimes(1);
    expect(h.sortListSpy).toHaveBeenCalledWith(h.list, "oldest");
    expect(h.saveSortSpy).toHaveBeenCalledWith("oldest");
    expect(h.updateSortBtnSpy).toHaveBeenCalledTimes(1);
  });

  test("(2) timezone prefers commentsRoot data-rin-timezone over root and flows to append", async () => {
    const h = createHarness({
      rootTimezone: "America/New_York",
      commentsTimezone: "Asia/Tokyo",
    });
    const comment = makeComment({ id: 301, status: "pending" });
    h.state.pendingToRestore = [{ comment, savedAt: Date.now() }];
    await h.mount();

    expect(h.resolveTzSpy).toHaveBeenCalledTimes(1);
    expect(h.resolveTzSpy.mock.calls[0]?.[0]).toBe(h.commentsRoot as unknown as HTMLElement);
    expect(h.appendSpy).toHaveBeenCalledWith(
      comment,
      expect.any(Function),
      undefined,
      expect.objectContaining({ timezone: "Asia/Tokyo" }),
    );
  });

  test("(2) timezone falls back to root when commentsRoot has no timezone", async () => {
    const h = createHarness({ rootTimezone: "Europe/Paris" });
    await h.mount();
    expect(h.resolveTzSpy.mock.calls[0]?.[0]).toBe(h.root as unknown as HTMLElement);
    const comment = makeComment({ id: 302, status: "pending" });
    h.state.pendingToRestore = [{ comment, savedAt: Date.now() }];
    await h.openNew(new MiniElement("button"));
    expect(h.appendSpy.mock.calls.at(-1)?.[3]?.timezone).toBe("Europe/Paris");
  });

  test("(3) pending restoration prunes approved DOM IDs, appends remaining, and reruns on open", async () => {
    const h = createHarness({ commentsTimezone: "Asia/Seoul" });
    const pendingNode = new MiniElement("li");
    pendingNode.id = "comment-102";
    pendingNode.dataset.rinCommentPending = "true";
    const approvedNode = new MiniElement("li");
    approvedNode.id = "comment-101";
    const falseFlagNode = new MiniElement("li");
    falseFlagNode.id = "comment-103";
    falseFlagNode.dataset.rinCommentPending = "false";
    h.body.append(pendingNode, approvedNode, falseFlagNode);

    const c1 = makeComment({ id: 102, status: "pending", content: "Still pending" });
    const c2 = makeComment({ id: 104, status: "pending", content: "Also pending" });
    h.state.pendingToRestore = [
      { comment: c1, savedAt: Date.now() },
      { comment: c2, replyToName: "Parent Bob", savedAt: Date.now() },
    ];
    await h.mount();

    expect(h.pruneSpy).toHaveBeenCalledTimes(1);
    expect(h.pruneSpy.mock.calls[0]?.[0]).toBe(7);
    const isApproved = h.pruneSpy.mock.calls[0]?.[1];
    expect(isApproved).toBeTypeOf("function");
    expect(isApproved?.(101)).toBe(true);
    expect(isApproved?.(102)).toBe(false);
    expect(isApproved?.(103)).toBe(true);
    expect(isApproved?.(999)).toBe(false);

    expect(h.appendSpy).toHaveBeenCalledTimes(2);
    expect(h.appendSpy).toHaveBeenNthCalledWith(1, c1, expect.any(Function), undefined, {
      pending: true,
      scroll: false,
      timezone: "Asia/Seoul",
    });
    expect(h.appendSpy).toHaveBeenNthCalledWith(2, c2, expect.any(Function), "Parent Bob", {
      pending: true,
      scroll: false,
      timezone: "Asia/Seoul",
    });

    await h.openNew(new MiniElement("button"));
    expect(h.pruneSpy).toHaveBeenCalledTimes(2);
    expect(h.appendSpy).toHaveBeenCalledTimes(4);
  });

  test("(4) guest profile hydrates from localStorage and skips legacy migration if any field set", async () => {
    const storage = new MemoryStorage();
    saveGuestProfile({ guestName: "Saved Name", guestEmail: "", guestWebsite: "" }, storage);
    storage.setItem(
      legacyDraftStorageKey(7),
      JSON.stringify({
        guestName: "Legacy Name",
        guestEmail: "legacy@example.com",
        guestWebsite: "https://legacy.example",
      }),
    );
    const h = createHarness({ storage });
    await h.mount();

    expect(h.fields.name.value).toBe("Saved Name");
    expect(h.fields.email.value).toBe("");
    expect(h.fields.website.value).toBe("");
    expect(loadGuestProfile(storage).guestEmail).toBe("");
  });

  test("(4) legacy guest profile migrates only when all 3 fields are empty and persists", async () => {
    const storage = new MemoryStorage();
    storage.setItem(
      legacyDraftStorageKey(7),
      JSON.stringify({
        guestName: "Legacy Alice",
        guestEmail: "legacy@example.com",
        guestWebsite: "https://legacy.example",
        content: "Keep draft content",
      }),
    );
    const h = createHarness({ storage });
    await h.mount();

    expect(h.fields.name.value).toBe("Legacy Alice");
    expect(h.fields.email.value).toBe("legacy@example.com");
    expect(h.fields.website.value).toBe("https://legacy.example");
    expect(loadGuestProfile(storage)).toEqual({
      guestName: "Legacy Alice",
      guestEmail: "legacy@example.com",
      guestWebsite: "https://legacy.example",
    });
    expect(JSON.parse(storage.getItem(legacyDraftStorageKey(7)) ?? "{}").content).toBe(
      "Keep draft content",
    );
  });

  test("(4) live guest input events persist trimmed profile to localStorage", async () => {
    const h = createHarness();
    await h.mount();

    h.fields.name.value = "  New Guest  ";
    await h.fields.name.trigger("input");
    h.fields.email.value = "  guest@example.com ";
    await h.fields.email.trigger("input");
    h.fields.website.value = " https://guest.example ";
    await h.fields.website.trigger("input");

    expect(loadGuestProfile(h.storage)).toEqual({
      guestName: "New Guest",
      guestEmail: "guest@example.com",
      guestWebsite: "https://guest.example",
    });
    expect(h.storage.getItem(COMMENT_GUEST_PROFILE_KEY)).toContain("New Guest");
  });

  test("(5) drafts isolate root vs reply, save on input and cross-target switch, onClose and submit", async () => {
    const storage = new MemoryStorage();
    saveCommentDraft(7, null, "root draft", storage);
    saveCommentDraft(7, 5, "five draft", storage);
    const h = createHarness({ storage });
    await h.mount();
    const saveDraftSpy = trackSpy(spyOn(draftModule, "saveCommentDraft"));

    const rootAnchorA = new MiniElement("button");
    const rootAnchorB = new MiniElement("button");
    const replyAnchor = new MiniElement("button");

    await h.openNew(rootAnchorA);
    expect(h.fields.content.value).toBe("root draft");

    saveDraftSpy.mockClear();
    h.fields.content.value = "unsaved same-target change";
    await h.openNew(rootAnchorB);
    expect(saveDraftSpy).not.toHaveBeenCalled();

    h.fields.content.value = "persisted before switching";
    await h.openReply(replyAnchor, 5, "Bob");
    expect(saveDraftSpy).toHaveBeenCalledWith(7, null, "persisted before switching");
    expect(loadCommentDraft(7, null, storage)).toBe("persisted before switching");
    expect(h.fields.content.value).toBe("five draft");

    saveDraftSpy.mockClear();
    h.fields.content.value = "five input edit";
    await h.fields.content.trigger("input");
    expect(saveDraftSpy).toHaveBeenCalledWith(7, 5, "five input edit");
    expect(loadCommentDraft(7, 5, storage)).toBe("five input edit");

    saveDraftSpy.mockClear();
    h.fields.content.value = "saved on close";
    h.popover.close({ restoreFocus: false });
    expect(saveDraftSpy).toHaveBeenCalledWith(7, 5, "saved on close");
    expect(loadCommentDraft(7, 5, storage)).toBe("saved on close");

    await h.openReply(replyAnchor, 5, "Bob");
    expect(h.fields.content.value).toBe("saved on close");
    await h.submitForm();
    expect(loadCommentDraft(7, 5, storage)).toBe("");
    expect(loadCommentDraft(7, null, storage)).toBe("persisted before switching");
    expect(h.fields.content.value).toBe("");
  });

  test("(6) checkSessionOnce is single-flight across repeated opens and closes", async () => {
    const h = createHarness();
    await h.mount();

    const a1 = new MiniElement("button");
    const a2 = new MiniElement("button");
    const a3 = new MiniElement("button");
    await h.openNew(a1);
    h.popover.close({ restoreFocus: false });
    await h.openNew(a2);
    h.popover.close({ restoreFocus: false });
    await h.openReply(a3, 8, "Eight");

    const authCalls = h.requests.filter((req) => req.url === "/api/v1/auth/me");
    expect(authCalls).toHaveLength(1);
    expect(authCalls[0]?.init?.credentials).toBe("include");
    expect(h.renderIdentitySpy.mock.calls.at(-1)?.[1]).toBeNull();
  });

  test("(6) 800ms auth race timeout opens popover without waiting for hung auth fetch", async () => {
    const h = createHarness();
    const authGate = deferred<Response>();
    h.state.fetchHandler = async (url) => {
      if (url === "/api/v1/auth/me") return authGate.promise;
      return jsonResponse({});
    };
    await h.mount();

    const anchor = new MiniElement("button");
    h.delegation.onNewComment(anchor as unknown as HTMLElement);
    await flushAsync();

    expect(h.timers.some((timer) => timer.ms === 800)).toBe(true);
    expect(h.popoverOpenMock).not.toHaveBeenCalled();

    expect(h.runTimeouts(800)).toBe(1);
    await flushAsync();
    expect(h.popoverOpenMock).toHaveBeenCalledTimes(1);
    expect(h.popoverOpenMock).toHaveBeenCalledWith(anchor);

    authGate.resolve(jsonResponse({ user: null, authMode: "cookie" }));
    await flushAsync();
  });

  test("(6) openSeq cancels stale rapid double open so earlier open never clobbers later target", async () => {
    const storage = new MemoryStorage();
    saveCommentDraft(7, null, "root draft", storage);
    saveCommentDraft(7, 9, "nine draft", storage);
    const h = createHarness({ storage });
    const authGate = deferred<Response>();
    h.state.fetchHandler = async (url) => {
      if (url === "/api/v1/auth/me") return authGate.promise;
      return jsonResponse({});
    };
    await h.mount();

    const anchorA = new MiniElement("button");
    const anchorB = new MiniElement("button");
    h.delegation.onNewComment(anchorA as unknown as HTMLElement);
    h.delegation.onReply(anchorB as unknown as HTMLElement, { id: 9, authorName: "Nine" });
    await flushAsync();

    expect(h.requests.filter((req) => req.url === "/api/v1/auth/me")).toHaveLength(1);
    expect(h.popoverOpenMock).not.toHaveBeenCalled();

    authGate.resolve(jsonResponse({ user: null, authMode: "cookie" }));
    await flushAsync();

    expect(h.popoverOpenMock).toHaveBeenCalledTimes(1);
    expect(h.popoverOpenMock).toHaveBeenCalledWith(anchorB);
    expect(h.popover.getAnchor()).toBe(anchorB as unknown as HTMLElement);
    expect(h.fields.content.value).toBe("nine draft");
    expect(h.popoverSetTitleMock.mock.calls.at(-1)?.[0]).toBe(
      t("comments.replyingTo", { name: "Nine" }),
    );
  });

  test("(6) late auth resolution while popover is open re-renders identity and repositions", async () => {
    const h = createHarness();
    const authGate = deferred<Response>();
    h.state.fetchHandler = async (url) => {
      if (url === "/api/v1/auth/me") return authGate.promise;
      return jsonResponse({});
    };
    await h.mount();

    h.delegation.onNewComment(new MiniElement("button") as unknown as HTMLElement);
    await flushAsync();
    h.runTimeouts(800);
    await flushAsync();
    expect(h.popover.isOpen()).toBe(true);
    expect(h.renderIdentitySpy.mock.calls.at(-1)?.[1]).toBeNull();

    h.renderIdentitySpy.mockClear();
    h.popoverRepositionMock.mockClear();
    const user = makeUser({ id: 42, role: "author", displayName: "Late User" });
    authGate.resolve(jsonResponse({ user, authMode: "cookie" }));
    await flushAsync();

    expect(h.renderIdentitySpy).toHaveBeenCalledTimes(1);
    expect(h.renderIdentitySpy.mock.calls[0]?.[1]).toBe(user);
    expect(h.popoverRepositionMock).toHaveBeenCalledTimes(1);
  });

  test("(6) /api/v1/auth/me network rejection falls back to guest and marks auth resolved", async () => {
    const h = createHarness();
    h.state.fetchHandler = async (url) => {
      if (url === "/api/v1/auth/me") throw new Error("Auth network down");
      return jsonResponse({});
    };
    await h.mount();

    const anchor = new MiniElement("button");
    await h.openNew(anchor);
    expect(h.popover.isOpen()).toBe(true);
    expect(h.renderIdentitySpy.mock.calls.at(-1)?.[1]).toBeNull();

    h.popover.close({ restoreFocus: false });
    await h.openNew(anchor);
    expect(h.requests.filter((req) => req.url === "/api/v1/auth/me")).toHaveLength(1);
  });

  test("(7) opening same anchor while open toggles closed with restoreFocus:true; different anchor switches", async () => {
    const h = createHarness();
    await h.mount();
    const anchorA = new MiniElement("button");
    const anchorB = new MiniElement("button");

    await h.openNew(anchorA);
    expect(h.popover.isOpen()).toBe(true);
    await h.openNew(anchorA);
    expect(h.popoverCloseMock).toHaveBeenCalledTimes(1);
    expect(h.popoverCloseMock).toHaveBeenCalledWith({ restoreFocus: true });
    expect(h.popover.isOpen()).toBe(false);
    expect(h.popoverOpenMock).toHaveBeenCalledTimes(1);
    expect(anchorA.focus).toHaveBeenCalled();

    await h.openNew(anchorA);
    expect(h.popover.isOpen()).toBe(true);
    h.popoverCloseMock.mockClear();
    await h.openNew(anchorB);
    expect(h.popoverCloseMock).not.toHaveBeenCalled();
    expect(h.popoverOpenMock).toHaveBeenLastCalledWith(anchorB);
  });

  test("(7) scrollIntoView fires outside [12, vh-12] and stays idle inside inclusive bounds", async () => {
    const h = createHarness();
    await h.mount();
    const setRect = (top: number, bottom: number) => {
      h.popoverElement.rect = {
        left: 10,
        right: 400,
        top,
        bottom,
        width: 390,
        height: bottom - top,
      };
    };

    setRect(12, 788);
    await h.openNew(new MiniElement("button"));
    expect(h.popoverElement.scrollIntoView).not.toHaveBeenCalled();

    setRect(11, 300);
    await h.openNew(new MiniElement("button"));
    expect(h.popoverElement.scrollIntoView).toHaveBeenCalledTimes(1);

    setRect(50, 789);
    await h.openNew(new MiniElement("button"));
    expect(h.popoverElement.scrollIntoView).toHaveBeenCalledTimes(2);
    expect(h.popoverElement.scrollIntoView).toHaveBeenLastCalledWith({
      behavior: "smooth",
      block: "nearest",
    });

    setRect(100, 500);
    await h.openNew(new MiniElement("button"));
    expect(h.popoverElement.scrollIntoView).toHaveBeenCalledTimes(2);
  });

  test("(7) cursor moves to end of restored draft with UTF-16 length and focus preventScroll", async () => {
    const draft = "Hello 🚀 island";
    const storage = new MemoryStorage();
    saveCommentDraft(7, null, draft, storage);
    const h = createHarness({ storage });
    await h.mount();
    await h.openNew(new MiniElement("button"));

    expect(h.fields.content.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(h.fields.content.setSelectionRange).toHaveBeenCalledWith(draft.length, draft.length);
    expect(h.fields.content.selectionStart).toBe(draft.length);
    expect(h.fields.content.selectionEnd).toBe(draft.length);
  });

  test("(7) drawer onBeforeClose closes popover with restoreFocus:false and tracks popover state", async () => {
    const h = createHarness();
    await h.mount();
    expect(h.drawerOptions.isPopoverOpen?.()).toBe(false);

    await h.openNew(new MiniElement("button"));
    expect(h.drawerOptions.isPopoverOpen?.()).toBe(true);
    h.drawerOptions.onBeforeClose?.();
    expect(h.popoverCloseMock).toHaveBeenLastCalledWith({ restoreFocus: false });
    expect(h.popover.isOpen()).toBe(false);
  });

  test("(8) turnstile renders once for guest when siteKey set and blocks empty-token submit", async () => {
    const h = createHarness({ props: { turnstileSiteKey: "site-key-1" } });
    await h.mount();
    const anchor = new MiniElement("button");
    await h.openNew(anchor);

    expect(h.turnstiles).toHaveLength(1);
    expect(h.turnstileSpy).toHaveBeenCalledWith("site-key-1", expect.any(Function));
    h.popover.close({ restoreFocus: false });
    await h.openNew(anchor);
    expect(h.turnstiles).toHaveLength(1);

    h.fields.content.value = "Needs verification";
    await h.submitForm();
    expect(h.toastSpy).toHaveBeenCalledWith(t("comments.turnstileRequired"), "error");
    expect(h.requests.filter((req) => req.url === "/api/v1/comments")).toHaveLength(0);
    expect(h.fields.submitBtn.disabled).toBe(false);
    expect(h.turnstiles[0]?.reset).not.toHaveBeenCalled();
  });

  test("(8) admin role bypasses turnstile check without creating a widget on initial open", async () => {
    const h = createHarness({ props: { turnstileSiteKey: "site-key-1" } });
    const admin = makeUser({ id: 9, role: "admin", username: "admin" });
    h.state.fetchHandler = async (url) => {
      if (url === "/api/v1/auth/me") return jsonResponse({ user: admin, authMode: "cookie" });
      return jsonResponse({ comment: makeComment({ id: 501 }) });
    };
    await h.mount();
    await h.openNew(new MiniElement("button"));

    expect(h.renderIdentitySpy.mock.calls.at(-1)?.[1]).toEqual(admin);
    expect(h.turnstiles).toHaveLength(0);
    h.fields.content.value = "Admin post";
    await h.submitForm();

    expect(h.toastSpy.mock.calls.every(([msg]) => msg !== t("comments.turnstileRequired"))).toBe(
      true,
    );
    const post = h.requests.find((req) => req.url === "/api/v1/comments");
    expect(post).toBeDefined();
    expect(JSON.parse(String(post?.init?.body)).turnstileToken).toBe("");
  });

  test("(8) late admin auth destroys existing non-admin turnstile widget and bypasses check", async () => {
    const h = createHarness({ props: { turnstileSiteKey: "site-key-1" } });
    const authGate = deferred<Response>();
    h.state.fetchHandler = async (url) => {
      if (url === "/api/v1/auth/me") return authGate.promise;
      return jsonResponse({ comment: makeComment({ id: 502 }) });
    };
    await h.mount();
    h.delegation.onNewComment(new MiniElement("button") as unknown as HTMLElement);
    await flushAsync();
    h.runTimeouts(800);
    await flushAsync();
    expect(h.turnstiles).toHaveLength(1);
    const widget = h.turnstiles[0];
    if (!widget) throw new Error("Expected turnstile widget");
    expect(widget.destroy).not.toHaveBeenCalled();

    const admin = makeUser({ role: "admin", username: "boss" });
    authGate.resolve(jsonResponse({ user: admin, authMode: "cookie" }));
    await flushAsync();
    expect(widget.destroy).toHaveBeenCalledTimes(1);

    h.fields.content.value = "Admin bypass after late auth";
    await h.submitForm();
    expect(h.toastSpy.mock.calls.every(([msg]) => msg !== t("comments.turnstileRequired"))).toBe(
      true,
    );
    expect(h.requests.filter((req) => req.url === "/api/v1/comments")).toHaveLength(1);
    expect(widget.reset).not.toHaveBeenCalled();
  });

  test("(8) turnstile resets token and handle.reset on success and on !res.ok", async () => {
    const h = createHarness({ props: { turnstileSiteKey: "site-key-1" } });
    let failNext = false;
    h.state.fetchHandler = async (url) => {
      if (url === "/api/v1/auth/me") return jsonResponse({ user: null, authMode: "cookie" });
      if (failNext) return jsonResponse({ error: { message: "Captcha rejected" } }, false, 403);
      return jsonResponse({ comment: makeComment({ id: 503 }) });
    };
    await h.mount();
    await h.openNew(new MiniElement("button"));
    const widget = h.turnstiles[0];
    if (!widget) throw new Error("Expected turnstile widget");

    widget.emitToken("tok-1");
    h.fields.content.value = "First submit";
    await h.submitForm();
    expect(widget.reset).toHaveBeenCalledTimes(1);
    expect(h.requests.filter((req) => req.url === "/api/v1/comments")).toHaveLength(1);

    h.fields.content.value = "Second submit without fresh token";
    await h.submitForm();
    expect(h.toastSpy).toHaveBeenLastCalledWith(t("comments.turnstileRequired"), "error");
    expect(h.requests.filter((req) => req.url === "/api/v1/comments")).toHaveLength(1);

    failNext = true;
    widget.emitToken("tok-2");
    await h.submitForm();
    expect(h.requests.filter((req) => req.url === "/api/v1/comments")).toHaveLength(2);
    expect(h.toastSpy).toHaveBeenCalledWith("Captcha rejected", "error");
    expect(widget.reset).toHaveBeenCalledTimes(2);

    h.fields.content.value = "Third submit without fresh token";
    await h.submitForm();
    expect(h.toastSpy).toHaveBeenLastCalledWith(t("comments.turnstileRequired"), "error");
    expect(h.requests.filter((req) => req.url === "/api/v1/comments")).toHaveLength(2);
  });

  test("(8) turnstile network rejection calls handle.reset and shows network error toast", async () => {
    const h = createHarness({ props: { turnstileSiteKey: "site-key-1" } });
    h.state.fetchHandler = async (url) => {
      if (url === "/api/v1/auth/me") return jsonResponse({ user: null, authMode: "cookie" });
      throw new Error("Socket disconnected");
    };
    await h.mount();
    await h.openNew(new MiniElement("button"));
    const widget = h.turnstiles[0];
    if (!widget) throw new Error("Expected turnstile widget");

    widget.emitToken("tok-network");
    h.fields.content.value = "Will hit network error";
    await h.submitForm();

    expect(widget.reset).toHaveBeenCalledTimes(1);
    expect(h.toastSpy).toHaveBeenCalledWith("Socket disconnected", "error");
    expect(h.fields.submitBtn.disabled).toBe(false);
    expect(h.fields.submitBtn.textContent).toBe(t("comments.submit"));

    // Fixed old bug: network error must clear turnstileToken so retrying without a fresh token is blocked.
    h.toastSpy.mockClear();
    await h.submitForm();
    expect(h.toastSpy).toHaveBeenLastCalledWith(t("comments.turnstileRequired"), "error");
    expect(h.requests.filter((req) => req.url === "/api/v1/comments")).toHaveLength(1);
  });

  test("(8) reopening popover and submitting without token invokes ensureRendered to recover deferred/failed widgets", async () => {
    const h = createHarness({ props: { turnstileSiteKey: "site-key-1" } });
    await h.mount();
    const anchor = new MiniElement("button");
    await h.openNew(anchor);
    const widget = h.turnstiles[0];
    if (!widget) throw new Error("Expected turnstile widget");
    expect(widget.ensureRendered).not.toHaveBeenCalled();

    h.popover.close({ restoreFocus: false });
    await h.openNew(anchor);
    expect(widget.ensureRendered).toHaveBeenCalledTimes(1);

    h.fields.content.value = "Retry Turnstile check";
    await h.submitForm();
    expect(widget.ensureRendered).toHaveBeenCalledTimes(2);
    expect(h.toastSpy).toHaveBeenLastCalledWith(t("comments.turnstileRequired"), "error");
  });

  test("(9) submit ignores whitespace-only content without toast or fetch", async () => {
    const h = createHarness();
    await h.mount();
    h.fields.content.value = "   \n\t  ";
    await h.submitForm();

    expect(h.requests.filter((req) => req.url === "/api/v1/comments")).toHaveLength(0);
    expect(h.toastSpy).not.toHaveBeenCalled();
    expect(h.fields.submitBtn.disabled).toBe(false);
  });

  test("(9) double-submit while busy is ignored and button disabled/label toggles", async () => {
    const h = createHarness();
    const postGate = deferred<Response>();
    h.state.fetchHandler = async (url) => {
      if (url === "/api/v1/auth/me") return jsonResponse({ user: null, authMode: "cookie" });
      return postGate.promise;
    };
    await h.mount();
    h.fields.content.value = "Busy check";

    const firstSubmit = h.fields.form.trigger("submit");
    expect(h.fields.submitBtn.disabled).toBe(true);
    expect(h.fields.submitBtn.textContent).toBe(t("comments.submitting"));

    await h.submitForm();
    expect(h.requests.filter((req) => req.url === "/api/v1/comments")).toHaveLength(1);

    postGate.resolve(jsonResponse({ comment: makeComment({ id: 601 }) }));
    await firstSubmit;
    expect(h.fields.submitBtn.disabled).toBe(false);
    expect(h.fields.submitBtn.textContent).toBe(t("comments.submit"));
  });

  test("(9) submit trims guest fields and content and sends locale headers with credentials", async () => {
    const h = createHarness({ props: { locale: "en" } });
    await h.mount();
    await h.openNew(new MiniElement("button"));
    h.fields.name.value = "  Alice Liddell  ";
    h.fields.email.value = "  alice@example.com ";
    h.fields.website.value = " https://alice.example ";
    h.fields.content.value = "  Trimmed body \n";

    await h.submitForm();
    const post = h.requests.find((req) => req.url === "/api/v1/comments");
    expect(post).toBeDefined();
    expect(post?.init?.method).toBe("POST");
    expect(post?.init?.credentials).toBe("include");
    const headers = post?.init?.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["Accept-Language"]).toBe("en");
    expect(headers["X-Rin-Locale"]).toBe("en");
    const body = JSON.parse(String(post?.init?.body));
    expect(body).toMatchObject({
      entryId: 7,
      parentId: null,
      guestName: "Alice Liddell",
      guestEmail: "alice@example.com",
      guestWebsite: "https://alice.example",
      content: "Trimmed body",
    });
  });

  test("(9) approved submit shows notice, appends without pending:true, highlights and increments count", async () => {
    const comment = makeComment({ id: 602, status: "approved", content: "Published" });
    const h = createHarness();
    h.state.fetchHandler = async (url) => {
      if (url === "/api/v1/auth/me") return jsonResponse({ user: null, authMode: "cookie" });
      return jsonResponse({ comment });
    };
    await h.mount();
    await h.openNew(new MiniElement("button"));
    h.fields.content.value = "Publish me";
    await h.submitForm();

    expect(h.toastSpy).toHaveBeenCalledWith(t("comments.approvedNotice"), "success");
    expect(h.appendSpy).toHaveBeenCalledTimes(1);
    expect(h.appendSpy).toHaveBeenCalledWith(comment, expect.any(Function), undefined, {
      scroll: false,
      timezone: "UTC",
    });
    const appendOptions = h.appendSpy.mock.calls[0]?.[3] ?? {};
    expect(Boolean(appendOptions.pending)).toBe(false);
    expect(h.scrollAndHighlight).toHaveBeenCalledWith(602, false);
    expect(h.incrementCountSpy).toHaveBeenCalledTimes(1);
    expect(h.popoverCloseMock).toHaveBeenLastCalledWith({ restoreFocus: false });
    expect(h.fields.content.value).toBe("");
    expect(h.savePendingSpy).not.toHaveBeenCalled();
  });

  test("(9) pending reply submit saves pending, appends pending:true, toasts info, skips count increment", async () => {
    const comment = makeComment({
      id: 603,
      parentId: 12,
      status: "pending",
      content: "Moderate me",
    });
    const h = createHarness();
    h.state.fetchHandler = async (url) => {
      if (url === "/api/v1/auth/me") return jsonResponse({ user: null, authMode: "cookie" });
      return jsonResponse({ comment });
    };
    await h.mount();
    await h.openReply(new MiniElement("button"), 12, "Parent Author");
    h.fields.content.value = "Reply pending";
    await h.submitForm();

    expect(h.savePendingSpy).toHaveBeenCalledWith(7, comment, "Parent Author");
    expect(h.appendSpy).toHaveBeenCalledWith(comment, expect.any(Function), "Parent Author", {
      pending: true,
      scroll: false,
      timezone: "UTC",
    });
    expect(h.toastSpy).toHaveBeenCalledWith(t("comments.pendingNotice"), "info");
    expect(h.toastSpy.mock.calls.every(([msg]) => msg !== t("comments.approvedNotice"))).toBe(true);
    expect(h.incrementCountSpy).not.toHaveBeenCalled();
    const post = h.requests.find((req) => req.url === "/api/v1/comments");
    expect(JSON.parse(String(post?.init?.body)).parentId).toBe(12);
  });

  test("(9) !res.ok uses server error.message, falls back to common.error, and keeps draft/content", async () => {
    let mode: "server" | "empty" | "bad-json" = "server";
    const h = createHarness();
    h.state.fetchHandler = async (url) => {
      if (url === "/api/v1/auth/me") return jsonResponse({ user: null, authMode: "cookie" });
      if (mode === "server")
        return jsonResponse({ error: { message: "Too many links" } }, false, 400);
      if (mode === "empty") return jsonResponse({}, false, 400);
      return {
        ok: false,
        status: 502,
        json: async () => {
          throw new SyntaxError("Unexpected end of JSON");
        },
      } as unknown as Response;
    };
    await h.mount();

    h.fields.content.value = "Keep this content";
    await h.fields.content.trigger("input");
    await h.submitForm();
    expect(h.toastSpy).toHaveBeenLastCalledWith("Too many links", "error");

    mode = "empty";
    h.toastSpy.mockClear();
    await h.submitForm();
    expect(h.toastSpy).toHaveBeenLastCalledWith(t("common.error"), "error");

    mode = "bad-json";
    h.toastSpy.mockClear();
    await h.submitForm();
    expect(h.toastSpy).toHaveBeenLastCalledWith(t("common.error"), "error");

    expect(h.appendSpy).not.toHaveBeenCalled();
    expect(h.incrementCountSpy).not.toHaveBeenCalled();
    expect(h.fields.content.value).toBe("Keep this content");
    expect(h.fields.submitBtn.disabled).toBe(false);
    expect(loadCommentDraft(7, null, h.storage)).toBe("Keep this content");
  });

  test("(10) #comments opens drawer when closed and inline comments are not visible", async () => {
    const h = createHarness({
      hash: "#comments",
      commentsRect: { top: 900, bottom: 1100 },
    });
    await h.mount();
    expect(h.drawerOpenMock).toHaveBeenCalledTimes(1);
    expect(h.drawerOpenMock.mock.calls[0]).toEqual([]);
    expect(h.isDrawerOpen).toBe(true);
  });

  test("(10) #comments stays closed when inline visible and opens at exact top threshold", async () => {
    const h = createHarness({
      hash: "#comments",
      commentsRect: { top: 300, bottom: 700 },
    });
    await h.mount();
    expect(h.drawerOpenMock).not.toHaveBeenCalled();

    h.commentsRoot!.rect = { left: 0, right: 800, top: 680, bottom: 1000, width: 800, height: 320 };
    h.setHash("#comments");
    h.emitWindow("hashchange");
    expect(h.drawerOpenMock).toHaveBeenCalledTimes(1);
  });

  test("(10) #comments treats bottom<=0 as hidden and skips drawer when already open", async () => {
    const bottomZero = createHarness({
      hash: "#comments",
      commentsRect: { top: -200, bottom: 0 },
    });
    await bottomZero.mount();
    expect(bottomZero.drawerOpenMock).toHaveBeenCalledTimes(1);

    bottomZero.commentsRoot!.rect = {
      left: 0,
      right: 800,
      top: 900,
      bottom: 1100,
      width: 800,
      height: 200,
    };
    bottomZero.drawerOpenMock.mockClear();
    bottomZero.emitWindow("hashchange");
    expect(bottomZero.drawerOpenMock).not.toHaveBeenCalled();
  });

  test("(10) #comments does not reopen an already-open drawer", async () => {
    const alreadyOpen = createHarness({
      hash: "#comments",
      drawerInitiallyOpen: true,
      commentsRect: { top: 900, bottom: 1100 },
    });
    await alreadyOpen.mount();
    expect(alreadyOpen.drawerOpenMock).not.toHaveBeenCalled();
  });

  test("(10) #comment-<id> with hidden inline opens drawer focusClose:false and highlights on rAF", async () => {
    const h = createHarness({ hash: "#comment-42", commentsRect: { top: 900, bottom: 1100 } });
    await h.mount();

    expect(h.drawerOpenMock).toHaveBeenCalledWith(null, { focusClose: false });
    expect(h.scrollAndHighlight).not.toHaveBeenCalled();
    expect(h.rafQueue).toHaveLength(1);

    expect(h.flushRaf()).toBe(1);
    expect(h.scrollAndHighlight).toHaveBeenCalledTimes(1);
    expect(h.scrollAndHighlight).toHaveBeenCalledWith(42, false);
  });

  test("(10) #comment-<id> highlights directly when inline visible, drawer open, or no drawer", async () => {
    const visible = createHarness({ hash: "#comment-11", commentsRect: { top: 300, bottom: 600 } });
    await visible.mount();
    expect(visible.drawerOpenMock).not.toHaveBeenCalled();
    expect(visible.scrollAndHighlight).toHaveBeenCalledWith(11, false);

    visible.scrollAndHighlight.mockClear();
    visible.setHash("#comment-12");
    visible.emitWindow("hashchange");
    expect(visible.scrollAndHighlight).toHaveBeenCalledWith(12, false);
    expect(visible.rafQueue).toHaveLength(0);
  });

  test("(10) #comment-<id> highlights directly when drawer is already open", async () => {
    const openDrawer = createHarness({
      hash: "#comment-21",
      drawerInitiallyOpen: true,
      commentsRect: { top: 900, bottom: 1100 },
    });
    await openDrawer.mount();
    expect(openDrawer.drawerOpenMock).not.toHaveBeenCalled();
    expect(openDrawer.scrollAndHighlight).toHaveBeenCalledWith(21, false);
  });

  test("(10) #comment-<id> highlights directly when commentsRoot and drawer are missing", async () => {
    const noDrawer = createHarness({ withCommentsRoot: false, hash: "#comment-22" });
    await noDrawer.mount();
    expect(noDrawer.drawerOpenMock).not.toHaveBeenCalled();
    expect(noDrawer.scrollAndHighlight).toHaveBeenCalledWith(22, false);
  });

  test("(10) invalid hashes are ignored and hashchange handles #comments and #comment-<id>", async () => {
    const h = createHarness({ hash: "#comment-abc", commentsRect: { top: 900, bottom: 1100 } });
    await h.mount();
    expect(h.drawerOpenMock).not.toHaveBeenCalled();
    expect(h.scrollAndHighlight).not.toHaveBeenCalled();

    for (const badHash of ["", "#comment-", "#comment-12abc", "#comments/foo", "#other"]) {
      h.setHash(badHash);
      h.emitWindow("hashchange");
    }
    expect(h.drawerOpenMock).not.toHaveBeenCalled();
    expect(h.scrollAndHighlight).not.toHaveBeenCalled();
    expect(h.rafQueue).toHaveLength(0);

    h.setHash("#comments");
    h.emitWindow("hashchange");
    expect(h.drawerOpenMock).toHaveBeenCalledTimes(1);

    h.setHash("#comment-88");
    h.emitWindow("hashchange");
    expect(h.scrollAndHighlight).toHaveBeenCalledWith(88, false);
  });

  test("default export matches mountCommentsIsland and onParentLink delegates scrollAndHighlight(id, true)", async () => {
    expect(defaultMountCommentsIsland).toBe(mountCommentsIsland);
    const h = createHarness();
    await h.mount();
    h.delegation.onParentLink(42);
    expect(h.scrollAndHighlight).toHaveBeenCalledWith(42, true);
  });
});
