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

function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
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
          out[k] = v;
        });
        return out;
      },
      header(name?: string): any {
        if (name !== undefined) return request.headers.get(name) ?? undefined;
        const out: Record<string, string> = {};
        request.headers.forEach((v, k) => {
          out[k] = v;
        });
        return out;
      },
      json: <T = any>() => request.json() as Promise<T>,
      text: () => request.text(),
      async parseBody() {
        const fd = await request.formData();
        const out: Record<string, string | File> = {};
        fd.forEach((v, k) => {
          out[k] = v;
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

const EMPTY_PARAMS: Record<string, string> = Object.freeze({});

function splitSegments(path: string): string[] {
  const out: string[] = [];
  let start = 0;
  const len = path.length;
  for (let i = 0; i <= len; i++) {
    if (i === len || path.charCodeAt(i) === 47) {
      if (i > start) {
        out.push(path.slice(start, i));
      }
      start = i + 1;
    }
  }
  return out;
}

function stripTrailingSlashes(p: string): string {
  if (p === "/") return "/";
  let end = p.length;
  while (end > 1 && p.charCodeAt(end - 1) === 47) end--;
  return end === p.length ? p : p.slice(0, end);
}

interface CompiledPattern {
  match: (path: string, preSplit?: readonly string[]) => Record<string, string> | null;
}

function compilePattern(pattern: string): CompiledPattern {
  const norm = stripTrailingSlashes(pattern);
  if (norm === "*" || norm === "/*") {
    return { match: () => EMPTY_PARAMS };
  }
  if (!norm.includes(":") && !norm.includes("*")) {
    const normLen = norm.length;
    return {
      match: (path) => {
        if (path === norm) return EMPTY_PARAMS;
        if (normLen > 1 && path.length > normLen && path.charCodeAt(normLen) === 47) {
          return stripTrailingSlashes(path) === norm ? EMPTY_PARAMS : null;
        }
        if (normLen === 1 && path.length > 1 && stripTrailingSlashes(path) === "/") {
          return EMPTY_PARAMS;
        }
        return null;
      },
    };
  }
  const segs = splitSegments(norm);
  const segCount = segs.length;
  let hasWildcard = false;
  const paramNames: Array<string | null> = new Array(segCount);
  const staticChecks: Array<{ index: number; value: string }> = [];
  const paramIndices: number[] = [];

  for (let i = 0; i < segCount; i++) {
    const s = segs[i]!;
    if (s === "*") {
      hasWildcard = true;
      paramNames[i] = null;
      break;
    }
    if (s.charCodeAt(0) === 58) {
      paramNames[i] = s.slice(1);
      paramIndices.push(i);
    } else {
      paramNames[i] = null;
      staticChecks.push({ index: i, value: s });
    }
  }

  return {
    match: (path, preSplit) => {
      const pSegs = preSplit ?? splitSegments(path);
      if (hasWildcard) {
        if (pSegs.length < segCount - 1) return null;
      } else if (pSegs.length !== segCount) {
        return null;
      }
      for (let i = 0; i < staticChecks.length; i++) {
        const chk = staticChecks[i]!;
        if (pSegs[chk.index] !== chk.value) return null;
      }
      if (paramIndices.length === 0) return EMPTY_PARAMS;
      const params: Record<string, string> = {};
      for (let i = 0; i < paramIndices.length; i++) {
        const idx = paramIndices[i]!;
        const val = pSegs[idx]!;
        const key = paramNames[idx]!;
        if (val.indexOf("%") !== -1) {
          try {
            params[key] = decodeURIComponent(val);
          } catch {
            params[key] = val;
          }
        } else {
          params[key] = val;
        }
      }
      return params;
    },
  };
}

type Layer<E extends EnvSpec> =
  | {
      kind: "mw";
      matcher: CompiledPattern;
      handlers: Handler<E>[];
    }
  | {
      kind: "route";
      methods: Set<string>;
      matcher: CompiledPattern;
      handlers: Handler<E>[];
    }
  | {
      kind: "mount";
      prefix: string;
      sub?: Router<E>;
      loader?: () => Promise<Router<E>>;
      loaded?: Promise<Router<E>>;
    };

type ResolvedMatch<E extends EnvSpec> =
  | {
      kind: "route";
      handlers: Handler<E>[];
      params: Record<string, string>;
    }
  | {
      kind: "mount";
      sub: Router<E>;
      subPath: string;
      childMatch: ResolvedMatch<E>;
    };

function matchPrefix(path: string, prefix: string): string | null {
  if (prefix === "" || prefix === "/") return path;
  const len = prefix.length;
  if (!path.startsWith(prefix)) return null;
  if (path.length === len) return "/";
  if (path.charCodeAt(len) === 47) return path.slice(len);
  return null;
}

export class Router<E extends EnvSpec = any> {
  private readonly layers: Layer<E>[] = [];
  private readonly _beforeDispatch: Array<(c: RouterContext<E>) => Promise<void> | void> = [];
  private readonly _beforeDispatchRan = new WeakSet<RouterContext<E>>();
  private _notFound: Handler<E> = (c) => c.text("404 Not Found", 404);
  private _onError?: ErrorHandler<E>;

  beforeDispatch(hook: (c: RouterContext<E>) => Promise<void> | void): this {
    this._beforeDispatch.push(hook);
    return this;
  }

  _runBeforeDispatch(c: RouterContext<E>): Promise<void> | undefined {
    if (this._beforeDispatch.length === 0 || this._beforeDispatchRan.has(c)) return undefined;
    this._beforeDispatchRan.add(c);
    for (let i = 0; i < this._beforeDispatch.length; i++) {
      const res = this._beforeDispatch[i]!(c);
      if (res && typeof (res as PromiseLike<void>).then === "function") {
        const startIdx = i + 1;
        return (async () => {
          await res;
          for (let j = startIdx; j < this._beforeDispatch.length; j++) {
            await this._beforeDispatch[j]!(c);
          }
        })();
      }
    }
    return undefined;
  }

  use(pathOrHandler: string | MiddlewareHandler<E>, ...handlers: MiddlewareHandler<E>[]): this {
    if (typeof pathOrHandler === "function") {
      this.layers.push({
        kind: "mw",
        matcher: compilePattern("*"),
        handlers: [pathOrHandler, ...handlers],
      });
    } else {
      this.layers.push({ kind: "mw", matcher: compilePattern(pathOrHandler), handlers });
    }
    return this;
  }

  useDisposable(
    pathOrHandler: string | MiddlewareHandler<E>,
    ...handlers: MiddlewareHandler<E>[]
  ): () => void {
    const layer: Layer<E> =
      typeof pathOrHandler === "function"
        ? {
            kind: "mw",
            matcher: compilePattern("*"),
            handlers: [pathOrHandler, ...handlers],
          }
        : { kind: "mw", matcher: compilePattern(pathOrHandler), handlers };
    const firstRouteIdx = this.layers.findIndex((l) => l.kind !== "mw");
    if (firstRouteIdx === -1) {
      this.layers.push(layer);
    } else {
      this.layers.splice(firstRouteIdx, 0, layer);
    }
    return () => this.removeLayer(layer);
  }

  on(methods: string | string[], path: string, ...handlers: Handler<E>[]): this {
    const list = (Array.isArray(methods) ? methods : [methods]).map((m) => m.toUpperCase());
    this.layers.push({
      kind: "route",
      methods: new Set(list),
      matcher: compilePattern(path),
      handlers,
    });
    return this;
  }

  get = (path: string, ...h: Handler<E>[]) => this.on("GET", path, ...h);
  post = (path: string, ...h: Handler<E>[]) => this.on("POST", path, ...h);
  put = (path: string, ...h: Handler<E>[]) => this.on("PUT", path, ...h);
  patch = (path: string, ...h: Handler<E>[]) => this.on("PATCH", path, ...h);
  delete = (path: string, ...h: Handler<E>[]) => this.on("DELETE", path, ...h);
  options = (path: string, ...h: Handler<E>[]) => this.on("OPTIONS", path, ...h);
  all = (path: string, ...h: Handler<E>[]) =>
    this.on(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"], path, ...h);

  route(prefix: string, sub: Router<E>): this {
    const norm = prefix === "/" ? "" : prefix.replace(/\/+$/, "");
    this.layers.push({ kind: "mount", prefix: norm, sub });
    return this;
  }

  routeDisposable(prefix: string, sub: Router<E>): () => void {
    const norm = prefix === "/" ? "" : prefix.replace(/\/+$/, "");
    const layer: Layer<E> = { kind: "mount", prefix: norm, sub };
    this.layers.push(layer);
    return () => this.removeLayer(layer);
  }

  lazy(prefix: string, loader: () => Promise<Router<E>>): this {
    const norm = prefix === "/" ? "" : prefix.replace(/\/+$/, "");
    this.layers.push({ kind: "mount", prefix: norm, loader });
    return this;
  }

  lazyDisposable(prefix: string, loader: () => Promise<Router<E>>): () => void {
    const norm = prefix === "/" ? "" : prefix.replace(/\/+$/, "");
    const layer: Layer<E> = { kind: "mount", prefix: norm, loader };
    this.layers.push(layer);
    return () => this.removeLayer(layer);
  }

  private removeLayer(layer: Layer<E>): void {
    const idx = this.layers.indexOf(layer);
    if (idx !== -1) {
      this.layers.splice(idx, 1);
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

  async _resolve(
    path: string,
    method: string,
    c: RouterContext<E>,
  ): Promise<ResolvedMatch<E> | null> {
    const pendingBd = this._runBeforeDispatch(c);
    if (pendingBd) await pendingBd;

    let segs: string[] | undefined;
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i]!;
      if (layer.kind === "route") {
        if (layer.methods.has(method) || (method === "HEAD" && layer.methods.has("GET"))) {
          segs ??= splitSegments(path);
          const params = layer.matcher.match(path, segs);
          if (params !== null && layer.handlers.length > 0) {
            return { kind: "route", handlers: layer.handlers, params };
          }
        }
      } else if (layer.kind === "mount") {
        const subPath = matchPrefix(path, layer.prefix);
        if (subPath !== null) {
          if (!layer.sub && layer.loader) {
            layer.loaded ??= layer.loader();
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

  async _dispatch(
    c: RouterContext<E>,
    path: string,
    preResolved?: ResolvedMatch<E>,
  ): Promise<boolean> {
    const pendingBd = this._runBeforeDispatch(c);
    if (pendingBd) await pendingBd;

    const method = c.req.method;
    const mws: Handler<E>[] = [];
    let resolved: ResolvedMatch<E> | null = preResolved ?? null;
    let segs: string[] | undefined;

    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i]!;
      if (layer.kind === "mw") {
        segs ??= splitSegments(path);
        if (layer.matcher.match(path, segs) !== null) {
          for (let j = 0; j < layer.handlers.length; j++) {
            mws.push(layer.handlers[j]!);
          }
        }
        continue;
      }
      if (resolved !== null) continue;
      if (layer.kind === "route") {
        if (layer.methods.has(method) || (method === "HEAD" && layer.methods.has("GET"))) {
          segs ??= splitSegments(path);
          const params = layer.matcher.match(path, segs);
          if (params !== null && layer.handlers.length > 0) {
            resolved = { kind: "route", handlers: layer.handlers, params };
          }
        }
        continue;
      }
      if (layer.kind === "mount") {
        const subPath = matchPrefix(path, layer.prefix);
        if (subPath !== null) {
          if (!layer.sub && layer.loader) {
            layer.loaded ??= layer.loader();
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
        if (nf instanceof Response) c.res = nf;
        return;
      }
      if (resolved.kind === "route") {
        const chain = resolved.handlers;
        let idx = 0;
        const step = async (): Promise<void> => {
          if (idx >= chain.length) return;
          const fn = chain[idx++]!;
          const res = await fn(c, step);
          if (res instanceof Response) c.res = res;
        };
        await step();
        return;
      }
      const prevPath = c._path;
      c._path = resolved.subPath;
      try {
        await resolved.sub._dispatch(c, resolved.subPath, resolved.childMatch);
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
            c.res = res;
            if (c._headers) {
              c._headers.forEach((v, k) => {
                if (!c._res!.headers.has(k)) c.header(k, v);
              });
            }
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
