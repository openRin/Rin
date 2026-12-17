export interface RouterExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

export type EnvSpec = {
  Bindings?: Record<string, any>;
  Variables?: Record<string, any>;
};

export type Next = () => Promise<void>;
export type Handler<E extends EnvSpec = any> = (
  c: RouterContext<E>,
  next: Next,
) => Response | Promise<Response | undefined> | Promise<void> | void;
export type MiddlewareHandler<E extends EnvSpec = any> = Handler<E>;
export type ErrorHandler<E extends EnvSpec = any> = (
  err: Error,
  c: RouterContext<E>,
) => Response | Promise<Response>;
export type ContentfulStatusCode = number;

export interface CookieOptions {
  path?: string;
  domain?: string;
  maxAge?: number;
  expires?: Date;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "Strict" | "Lax" | "None";
}

function setSafeRecord(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      setSafeRecord(out, k, decodeURIComponent(v));
    } catch {
      setSafeRecord(out, k, v);
    }
  }
  return out;
}

export function getCookie(c: RouterContext<any>, name: string): string | undefined {
  return parseCookies(c.req.header("cookie") ?? null)[name];
}

export function setCookie(
  c: RouterContext<any>,
  name: string,
  value: string,
  opts: CookieOptions = {},
): void {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  if (opts.path) parts.push(`Path=${opts.path}`);
  if (opts.domain) parts.push(`Domain=${opts.domain}`);
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(opts.maxAge)}`);
  if (opts.expires) parts.push(`Expires=${opts.expires.toUTCString()}`);
  if (opts.httpOnly) parts.push("HttpOnly");
  if (opts.secure) parts.push("Secure");
  if (opts.sameSite) parts.push(`SameSite=${opts.sameSite}`);
  c.header("Set-Cookie", parts.join("; "), { append: true });
}

export function deleteCookie(
  c: RouterContext<any>,
  name: string,
  opts: Pick<CookieOptions, "path" | "domain"> = {},
): void {
  setCookie(c, name, "", { ...opts, maxAge: 0, expires: new Date(0) });
}

function extractPathname(url: string): string {
  const schemeEnd = url.indexOf("://");
  const searchStart = schemeEnd !== -1 ? schemeEnd + 3 : 0;
  const pathStart = url.indexOf("/", searchStart);
  if (pathStart === -1) return "/";
  const qIdx = url.indexOf("?", pathStart);
  const hIdx = url.indexOf("#", pathStart);
  const end =
    qIdx === -1 ? (hIdx === -1 ? url.length : hIdx) : hIdx === -1 ? qIdx : Math.min(qIdx, hIdx);
  return url.slice(pathStart, end);
}

export class RouterContext<E extends EnvSpec = any> {
  readonly env: E["Bindings"];
  readonly executionCtx: RouterExecutionContext | undefined;
  readonly _vars = new Map<string, unknown>();
  _headers: Headers | undefined = undefined;
  readonly _valid: Record<string, unknown> = {};
  _params: Record<string, string> = {};
  _path: string;
  _res: Response | undefined;
  private _status = 200;
  private _url: URL | undefined;
  readonly req: {
    readonly raw: Request;
    readonly method: string;
    readonly url: string;
    readonly path: string;
    param(): Record<string, string>;
    param(name: string): string;
    query(): Record<string, string>;
    query(name: string): string | undefined;
    header(): Record<string, string>;
    header(name: string): string | undefined;
    json<T = any>(): Promise<T>;
    text(): Promise<string>;
    parseBody(): Promise<Record<string, string | File>>;
    valid<T = any>(target: "json" | "query"): T;
  };

  constructor(request: Request, env: E["Bindings"], executionCtx?: RouterExecutionContext) {
    this.env = env;
    this.executionCtx = executionCtx;
    this._url = undefined;
    this._path = extractPathname(request.url);

    const ctx = this;
    this.req = {
      raw: request,
      method: request.method.toUpperCase(),
      url: request.url,
      get path() {
        return ctx._path;
      },
      param(name?: string): any {
        return name === undefined ? ctx._params : (ctx._params[name] ?? "");
      },
      query(name?: string): any {
        ctx._url ??= new URL(request.url);
        const sp = ctx._url.searchParams;
        if (name !== undefined) return sp.get(name) ?? undefined;
        const out: Record<string, string> = {};
        sp.forEach((v, k) => {
          setSafeRecord(out, k, v);
        });
        return out;
      },
      header(name?: string): any {
        if (name !== undefined) return request.headers.get(name) ?? undefined;
        const out: Record<string, string> = {};
        request.headers.forEach((v, k) => {
          setSafeRecord(out, k, v);
        });
        return out;
      },
      json: <T = any>() => request.json() as Promise<T>,
      text: () => request.text(),
      async parseBody() {
        const fd = await request.formData();
        const out: Record<string, string | File> = {};
        fd.forEach((v, k) => {
          setSafeRecord(out, k, v);
        });
        return out;
      },
      valid: <T = any>(target: "json" | "query") => ctx._valid[target] as T,
    };
  }

  get<K extends keyof E["Variables"] & string>(key: K): E["Variables"][K] {
    return this._vars.get(key) as E["Variables"][K];
  }

  set<K extends keyof E["Variables"] & string>(key: K, value: E["Variables"][K]): void {
    this._vars.set(key, value);
  }

  status(code: number): void {
    this._status = code;
  }

  header(name: string, value: string, opts?: { append?: boolean }): void {
    if (this._res) {
      try {
        if (opts?.append) this._res.headers.append(name, value);
        else this._res.headers.set(name, value);
        return;
      } catch {
        this._res = new Response(this._res.body, {
          status: this._res.status,
          statusText: this._res.statusText,
          headers: new Headers(this._res.headers),
        });
        if (opts?.append) this._res.headers.append(name, value);
        else this._res.headers.set(name, value);
        return;
      }
    }
    this._headers ??= new Headers();
    if (opts?.append) this._headers.append(name, value);
    else this._headers.set(name, value);
  }

  get res(): Response {
    if (!this._res) {
      this._res = new Response(null, { status: this._status, headers: this._headers });
    }
    return this._res;
  }

  set res(response: Response) {
    this._res = response;
  }

  private mergeHeaders(
    extra?: Record<string, string>,
  ): Headers | Record<string, string> | undefined {
    if (!this._headers) {
      return extra;
    }
    const h = new Headers(this._headers);
    if (extra) {
      for (const [k, v] of Object.entries(extra)) h.set(k, v);
    }
    return h;
  }

  json(data: unknown, status = this._status, headers?: Record<string, string>): Response {
    const merged = this.mergeHeaders(headers);
    if (!merged) {
      return new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json; charset=UTF-8" },
      });
    }
    const h = merged instanceof Headers ? merged : new Headers(merged);
    if (!h.has("Content-Type")) h.set("Content-Type", "application/json; charset=UTF-8");
    return new Response(JSON.stringify(data), { status, headers: h });
  }

  text(body: string, status = this._status, headers?: Record<string, string>): Response {
    const merged = this.mergeHeaders(headers);
    if (!merged) {
      return new Response(body, {
        status,
        headers: { "Content-Type": "text/plain; charset=UTF-8" },
      });
    }
    const h = merged instanceof Headers ? merged : new Headers(merged);
    if (!h.has("Content-Type")) h.set("Content-Type", "text/plain; charset=UTF-8");
    return new Response(body, { status, headers: h });
  }

  body(data: BodyInit | null, status = this._status, headers?: Record<string, string>): Response {
    return new Response(data, { status, headers: this.mergeHeaders(headers) });
  }

  redirect(location: string, status = 302): Response {
    const h = this.mergeHeaders({ Location: location });
    return new Response(null, { status, headers: h });
  }
}

import {
  classifyPattern,
  EMPTY_PARAMS,
  matchPattern,
  matchPrefix,
  normalizePrefix,
  type PatternKind,
  stripTrailingSlashes,
} from "./router-match.ts";

interface MwLayer<E extends EnvSpec> {
  kind: "mw";
  pattern: string;
  patternKind: PatternKind;
  handlers: Handler<E>[];
}

interface RouteLayer<E extends EnvSpec> {
  kind: "route";
  method: string | null;
  methods: readonly string[] | null;
  pattern: string;
  patternKind: PatternKind;
  handlers: Handler<E>[];
}

interface MountLayer<E extends EnvSpec> {
  kind: "mount";
  prefix: string;
  sub?: Router<E>;
  loader?: () => Promise<Router<E>>;
  loaded?: Promise<Router<E>>;
}

type Layer<E extends EnvSpec> = MwLayer<E> | RouteLayer<E> | MountLayer<E>;

interface WarmIndex<E extends EnvSpec> {
  staticRoutes: Map<string, Handler<E>[]>;
  anyStaticRoutes: Map<string, Handler<E>[]>;
  fallbackLayers: Layer<E>[];
  mws: MwLayer<E>[];
}

function mergeStagedHeaders<E extends EnvSpec>(c: RouterContext<E>, res: Response): Response {
  if (!c._headers) return res;
  let out = res;
  const apply = (headers: Headers) => {
    c._headers!.forEach((val, key) => {
      if (key === "set-cookie") {
        headers.append(key, val);
      } else if (!headers.has(key)) {
        headers.set(key, val);
      }
    });
  };
  try {
    apply(out.headers);
  } catch {
    out = new Response(out.body, {
      status: out.status,
      statusText: out.statusText,
      headers: new Headers(out.headers),
    });
    apply(out.headers);
  }
  return out;
}

type ResolvedMatch<E extends EnvSpec> =
  | {
      kind: "route";
      handlers: Handler<E>[];
      params: Record<string, string>;
      mws?: Handler<E>[];
    }
  | {
      kind: "mount";
      sub: Router<E>;
      subPath: string;
      childMatch: ResolvedMatch<E>;
      mws?: Handler<E>[];
    };

function matchesMethod<E extends EnvSpec>(layer: RouteLayer<E>, method: string): boolean {
  if (layer.method !== null) {
    return (
      layer.method === "*" ||
      layer.method === method ||
      (method === "HEAD" && layer.method === "GET")
    );
  }
  const list = layer.methods!;
  for (let i = 0; i < list.length; i++) {
    const m = list[i]!;
    if (m === method || (method === "HEAD" && m === "GET")) return true;
  }
  return false;
}

function methodsOverlap<E extends EnvSpec>(a: RouteLayer<E>, b: RouteLayer<E>): boolean {
  if (a.method === "*" || b.method === "*") return true;
  if (b.method !== null) {
    return matchesMethod(a, b.method) || (b.method === "GET" && matchesMethod(a, "HEAD"));
  }
  const list = b.methods!;
  for (let i = 0; i < list.length; i++) {
    const m = list[i]!;
    if (matchesMethod(a, m) || (m === "GET" && matchesMethod(a, "HEAD"))) return true;
  }
  return false;
}

function setStaticRoute<E extends EnvSpec>(
  map: Map<string, Handler<E>[]>,
  method: string,
  pattern: string,
  handlers: Handler<E>[],
): void {
  const key = `${method}\0${pattern}`;
  if (!map.has(key)) map.set(key, handlers);
  if (method === "GET") {
    const headKey = `HEAD\0${pattern}`;
    if (!map.has(headKey)) map.set(headKey, handlers);
  }
}

export class Router<E extends EnvSpec = any> {
  private readonly layers: Layer<E>[] = [];
  private readonly _beforeDispatch: Array<
    (c: RouterContext<E>, path: string) => Promise<void> | void
  > = [];
  private readonly _beforeDispatchRan = new WeakSet<RouterContext<E>>();
  private _notFound: Handler<E> = (c) => c.text("404 Not Found", 404);
  private _onError?: ErrorHandler<E>;
  private mwCount = 0;
  private hitCount = 0;
  private warmIndex: WarmIndex<E> | null = null;

  beforeDispatch(hook: (c: RouterContext<E>, path: string) => Promise<void> | void): this {
    this._beforeDispatch.push(hook);
    return this;
  }

  _runBeforeDispatch(c: RouterContext<E>, path: string): Promise<void> | undefined {
    if (this._beforeDispatch.length === 0 || this._beforeDispatchRan.has(c)) return undefined;
    this._beforeDispatchRan.add(c);
    for (let i = 0; i < this._beforeDispatch.length; i++) {
      const res = this._beforeDispatch[i]!(c, path);
      if (res && typeof (res as PromiseLike<void>).then === "function") {
        const startIdx = i + 1;
        return (async () => {
          await res;
          for (let j = startIdx; j < this._beforeDispatch.length; j++) {
            await this._beforeDispatch[j]!(c, path);
          }
        })();
      }
    }
    return undefined;
  }

  private createMwLayer(
    pathOrHandler: string | MiddlewareHandler<E>,
    handlers: MiddlewareHandler<E>[],
  ): MwLayer<E> {
    if (typeof pathOrHandler === "function") {
      return {
        kind: "mw",
        pattern: "*",
        patternKind: "all",
        handlers: [pathOrHandler, ...handlers],
      };
    }
    const { norm, kind } = classifyPattern(pathOrHandler);
    return { kind: "mw", pattern: norm, patternKind: kind, handlers };
  }

  use(pathOrHandler: string | MiddlewareHandler<E>, ...handlers: MiddlewareHandler<E>[]): this {
    this.layers.push(this.createMwLayer(pathOrHandler, handlers));
    this.mwCount += 1;
    this.warmIndex = null;
    return this;
  }

  useDisposable(
    pathOrHandler: string | MiddlewareHandler<E>,
    ...handlers: MiddlewareHandler<E>[]
  ): () => void {
    const layer = this.createMwLayer(pathOrHandler, handlers);
    const firstRouteIdx = this.layers.findIndex((l) => l.kind !== "mw");
    if (firstRouteIdx === -1) {
      this.layers.push(layer);
    } else {
      this.layers.splice(firstRouteIdx, 0, layer);
    }
    this.mwCount += 1;
    this.warmIndex = null;
    return () => this.removeLayer(layer);
  }

  on(methods: string | string[], path: string, ...handlers: Handler<E>[]): this {
    const { norm, kind } = classifyPattern(path);
    let method: string | null = null;
    let methodList: readonly string[] | null = null;
    if (typeof methods === "string") {
      method = methods.toUpperCase();
    } else if (methods.length === 1) {
      method = methods[0]!.toUpperCase();
    } else {
      methodList = methods.map((m) => m.toUpperCase());
    }
    this.layers.push({
      kind: "route",
      method,
      methods: methodList,
      pattern: norm,
      patternKind: kind,
      handlers,
    });
    this.warmIndex = null;
    return this;
  }

  get(path: string, ...h: Handler<E>[]): this {
    return this.on("GET", path, ...h);
  }
  post(path: string, ...h: Handler<E>[]): this {
    return this.on("POST", path, ...h);
  }
  put(path: string, ...h: Handler<E>[]): this {
    return this.on("PUT", path, ...h);
  }
  patch(path: string, ...h: Handler<E>[]): this {
    return this.on("PATCH", path, ...h);
  }
  delete(path: string, ...h: Handler<E>[]): this {
    return this.on("DELETE", path, ...h);
  }
  options(path: string, ...h: Handler<E>[]): this {
    return this.on("OPTIONS", path, ...h);
  }
  all(path: string, ...h: Handler<E>[]): this {
    const { norm, kind } = classifyPattern(path);
    this.layers.push({
      kind: "route",
      method: "*",
      methods: null,
      pattern: norm,
      patternKind: kind,
      handlers: h,
    });
    this.warmIndex = null;
    return this;
  }

  route(prefix: string, sub: Router<E>): this {
    this.layers.push({ kind: "mount", prefix: normalizePrefix(prefix), sub });
    this.warmIndex = null;
    return this;
  }

  routeDisposable(prefix: string, sub: Router<E>): () => void {
    const layer: Layer<E> = { kind: "mount", prefix: normalizePrefix(prefix), sub };
    this.layers.push(layer);
    this.warmIndex = null;
    return () => this.removeLayer(layer);
  }

  lazy(prefix: string, loader: () => Promise<Router<E>>): this {
    this.layers.push({ kind: "mount", prefix: normalizePrefix(prefix), loader });
    this.warmIndex = null;
    return this;
  }

  lazyDisposable(prefix: string, loader: () => Promise<Router<E>>): () => void {
    const layer: Layer<E> = { kind: "mount", prefix: normalizePrefix(prefix), loader };
    this.layers.push(layer);
    this.warmIndex = null;
    return () => this.removeLayer(layer);
  }

  private removeLayer(layer: Layer<E>): void {
    const idx = this.layers.indexOf(layer);
    if (idx !== -1) {
      this.layers.splice(idx, 1);
      if (layer.kind === "mw") {
        this.mwCount = Math.max(0, this.mwCount - 1);
      }
      this.warmIndex = null;
    }
  }

  notFound(handler: Handler<E>): this {
    this._notFound = handler;
    return this;
  }

  onError(handler: ErrorHandler<E>): this {
    this._onError = handler;
    return this;
  }

  private buildWarmIndex(): WarmIndex<E> {
    const staticRoutes = new Map<string, Handler<E>[]>();
    const anyStaticRoutes = new Map<string, Handler<E>[]>();
    const fallbackLayers: Layer<E>[] = [];
    const mws: MwLayer<E>[] = [];
    const earlierDynamicRoutes: RouteLayer<E>[] = [];
    const earlierMountPrefixes: string[] = [];

    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i]!;
      if (layer.kind === "mw") {
        mws.push(layer);
        continue;
      }

      if (layer.kind === "mount") {
        earlierMountPrefixes.push(layer.prefix);
        fallbackLayers.push(layer);
        continue;
      }

      let shadowed = layer.patternKind !== "static" || layer.handlers.length === 0;
      if (!shadowed) {
        for (let m = 0; m < earlierMountPrefixes.length; m++) {
          if (matchPrefix(layer.pattern, earlierMountPrefixes[m]!) !== null) {
            shadowed = true;
            break;
          }
        }
      }
      if (!shadowed) {
        for (let d = 0; d < earlierDynamicRoutes.length; d++) {
          const dyn = earlierDynamicRoutes[d]!;
          if (
            methodsOverlap(dyn, layer) &&
            matchPattern(dyn.pattern, dyn.patternKind, layer.pattern) !== null
          ) {
            shadowed = true;
            break;
          }
        }
      }

      if (!shadowed) {
        if (layer.method === "*") {
          if (!anyStaticRoutes.has(layer.pattern)) {
            anyStaticRoutes.set(layer.pattern, layer.handlers);
          }
        } else if (!anyStaticRoutes.has(layer.pattern)) {
          if (layer.method !== null) {
            setStaticRoute(staticRoutes, layer.method, layer.pattern, layer.handlers);
          } else {
            const list = layer.methods!;
            for (let k = 0; k < list.length; k++) {
              setStaticRoute(staticRoutes, list[k]!, layer.pattern, layer.handlers);
            }
          }
        }
      } else {
        if (layer.patternKind !== "static") {
          earlierDynamicRoutes.push(layer);
        }
        fallbackLayers.push(layer);
      }
    }

    const index: WarmIndex<E> = { staticRoutes, anyStaticRoutes, fallbackLayers, mws };
    this.warmIndex = index;
    return index;
  }

  private getWarmIndex(): WarmIndex<E> | null {
    this.hitCount += 1;
    if (this.hitCount < 2) return null;
    return this.warmIndex ?? this.buildWarmIndex();
  }

  private collectWarmMws(warm: WarmIndex<E>, path: string): Handler<E>[] {
    const out: Handler<E>[] = [];
    for (let i = 0; i < warm.mws.length; i++) {
      const mw = warm.mws[i]!;
      if (mw.patternKind === "all" || matchPattern(mw.pattern, mw.patternKind, path) !== null) {
        for (let j = 0; j < mw.handlers.length; j++) {
          out.push(mw.handlers[j]!);
        }
      }
    }
    return out;
  }

  private async resolveLayerList(
    layers: Layer<E>[],
    path: string,
    method: string,
    c: RouterContext<E>,
  ): Promise<ResolvedMatch<E> | null> {
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i]!;
      if (layer.kind === "route") {
        if (layer.handlers.length > 0 && matchesMethod(layer, method)) {
          const params = matchPattern(layer.pattern, layer.patternKind, path);
          if (params !== null) {
            return { kind: "route", handlers: layer.handlers, params };
          }
        }
      } else if (layer.kind === "mount") {
        const subPath = matchPrefix(path, layer.prefix);
        if (subPath !== null) {
          if (!layer.sub && layer.loader) {
            layer.loaded ??= layer.loader().catch((err) => {
              layer.loaded = undefined;
              throw err;
            });
            layer.sub = await layer.loaded;
          }
          if (layer.sub) {
            const childMatch = await layer.sub._resolve(subPath, method, c);
            if (childMatch) {
              return { kind: "mount", sub: layer.sub, subPath, childMatch };
            }
          }
        }
      }
    }
    return null;
  }

  async _resolve(
    path: string,
    method: string,
    c: RouterContext<E>,
  ): Promise<ResolvedMatch<E> | null> {
    const pendingBd = this._runBeforeDispatch(c, path);
    if (pendingBd) await pendingBd;

    const warm = this.getWarmIndex();
    if (warm) {
      const normPath =
        path.length > 1 && path.charCodeAt(path.length - 1) === 47
          ? stripTrailingSlashes(path)
          : path;
      const staticHandlers =
        warm.staticRoutes.get(`${method}\0${normPath}`) ?? warm.anyStaticRoutes.get(normPath);
      if (staticHandlers) {
        const mws = this.mwCount > 0 ? this.collectWarmMws(warm, path) : undefined;
        return { kind: "route", handlers: staticHandlers, params: EMPTY_PARAMS, mws };
      }
      const match = await this.resolveLayerList(warm.fallbackLayers, path, method, c);
      if (!match) return null;
      if (this.mwCount > 0) {
        match.mws = this.collectWarmMws(warm, path);
      }
      return match;
    }

    const mws: Handler<E>[] = [];
    let resolved: ResolvedMatch<E> | null = null;
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i]!;
      if (layer.kind === "mw") {
        if (matchPattern(layer.pattern, layer.patternKind, path) !== null) {
          for (let j = 0; j < layer.handlers.length; j++) {
            mws.push(layer.handlers[j]!);
          }
        }
        continue;
      }
      if (resolved !== null) continue;
      if (layer.kind === "route") {
        if (layer.handlers.length > 0 && matchesMethod(layer, method)) {
          const params = matchPattern(layer.pattern, layer.patternKind, path);
          if (params !== null) {
            resolved = { kind: "route", handlers: layer.handlers, params };
          }
        }
      } else if (layer.kind === "mount") {
        const subPath = matchPrefix(path, layer.prefix);
        if (subPath !== null) {
          if (!layer.sub && layer.loader) {
            layer.loaded ??= layer.loader().catch((err) => {
              layer.loaded = undefined;
              throw err;
            });
            layer.sub = await layer.loaded;
          }
          if (layer.sub) {
            const childMatch = await layer.sub._resolve(subPath, method, c);
            if (childMatch) {
              resolved = { kind: "mount", sub: layer.sub, subPath, childMatch };
            }
          }
        }
      }
    }
    if (!resolved) return null;
    if (mws.length > 0) resolved.mws = mws;
    return resolved;
  }

  async _dispatch(
    c: RouterContext<E>,
    path: string,
    preResolved?: ResolvedMatch<E>,
    preResolvedMws?: Handler<E>[],
  ): Promise<boolean> {
    const pendingBd = this._runBeforeDispatch(c, path);
    if (pendingBd) await pendingBd;

    const method = c.req.method;
    let mws: Handler<E>[] = preResolvedMws ?? [];
    let resolved: ResolvedMatch<E> | null = preResolved ?? null;

    if (!preResolved) {
      const warm = this.getWarmIndex();
      if (warm) {
        if (this.mwCount > 0) {
          mws = this.collectWarmMws(warm, path);
        }
        const normPath =
          path.length > 1 && path.charCodeAt(path.length - 1) === 47
            ? stripTrailingSlashes(path)
            : path;
        const staticHandlers =
          warm.staticRoutes.get(`${method}\0${normPath}`) ?? warm.anyStaticRoutes.get(normPath);
        if (staticHandlers) {
          resolved = { kind: "route", handlers: staticHandlers, params: EMPTY_PARAMS };
        } else {
          resolved = await this.resolveLayerList(warm.fallbackLayers, path, method, c);
        }
      } else {
        for (let i = 0; i < this.layers.length; i++) {
          const layer = this.layers[i]!;
          if (layer.kind === "mw") {
            if (matchPattern(layer.pattern, layer.patternKind, path) !== null) {
              for (let j = 0; j < layer.handlers.length; j++) {
                mws.push(layer.handlers[j]!);
              }
            }
            continue;
          }
          if (resolved !== null) continue;
          if (layer.kind === "route") {
            if (layer.handlers.length > 0 && matchesMethod(layer, method)) {
              const params = matchPattern(layer.pattern, layer.patternKind, path);
              if (params !== null) {
                resolved = { kind: "route", handlers: layer.handlers, params };
              }
            }
            continue;
          }
          if (layer.kind === "mount") {
            const subPath = matchPrefix(path, layer.prefix);
            if (subPath !== null) {
              if (!layer.sub && layer.loader) {
                layer.loaded ??= layer.loader().catch((err) => {
                  layer.loaded = undefined;
                  throw err;
                });
                layer.sub = await layer.loaded;
              }
              if (layer.sub) {
                const childMatch = await layer.sub._resolve(subPath, method, c);
                if (childMatch) {
                  resolved = { kind: "mount", sub: layer.sub, subPath, childMatch };
                }
              }
            }
          }
        }
      }
    }

    if (!resolved && mws.length === 0) return false;

    const prevParams = c._params;
    const matchedParams = resolved?.kind === "route" ? resolved.params : EMPTY_PARAMS;
    if (matchedParams !== EMPTY_PARAMS) {
      c._params =
        Object.keys(prevParams).length === 0 ? matchedParams : { ...prevParams, ...matchedParams };
    }

    const executeResolved = async (): Promise<void> => {
      if (!resolved) {
        const nf = await this._notFound(c, async () => {});
        if (nf instanceof Response) c.res = mergeStagedHeaders(c, nf);
        return;
      }
      if (resolved.kind === "route") {
        const chain = resolved.handlers;
        let idx = 0;
        const step = async (): Promise<void> => {
          if (idx >= chain.length) return;
          const fn = chain[idx++]!;
          const res = await fn(c, step);
          if (res instanceof Response) c.res = mergeStagedHeaders(c, res);
        };
        await step();
        return;
      }
      const prevPath = c._path;
      c._path = resolved.subPath;
      try {
        await resolved.sub._dispatch(
          c,
          resolved.subPath,
          resolved.childMatch,
          resolved.childMatch.mws,
        );
      } finally {
        c._path = prevPath;
      }
    };

    let mwIdx = 0;
    const next: Next = async () => {
      try {
        if (mwIdx < mws.length) {
          const mw = mws[mwIdx++]!;
          const res = await mw(c, next);
          if (res instanceof Response) {
            c.res = mergeStagedHeaders(c, res);
          }
        } else {
          await executeResolved();
        }
      } catch (err) {
        if (!this._onError) throw err;
        const error = err instanceof Error ? err : new Error(String(err));
        c.res = await this._onError(error, c);
      }
    };
    await next();
    c._params = prevParams;
    return true;
  }

  fetch = async (
    request: Request,
    env: E["Bindings"] = {} as E["Bindings"],
    executionCtx?: RouterExecutionContext,
  ): Promise<Response> => {
    const c = new RouterContext<E>(request, env, executionCtx);
    try {
      const handled = await this._dispatch(c, c._path);
      if (!handled || !c._res) {
        const nf = await this._notFound(c, async () => {});
        if (nf instanceof Response) c.res = nf;
      }
      return c.res;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      return this._onError
        ? await this._onError(error, c)
        : c.text(error.message || "Internal Server Error", 500);
    }
  };

  request(input: string | Request, init?: RequestInit, env?: E["Bindings"]): Promise<Response> {
    const req =
      input instanceof Request
        ? input
        : new Request(input.startsWith("http") ? input : `http://localhost${input}`, init);
    return this.fetch(req, env);
  }
}
