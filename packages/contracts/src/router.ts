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

export class RouterContext<E extends EnvSpec = any> {
  readonly env: E["Bindings"];
  readonly executionCtx: RouterExecutionContext | undefined;
  readonly _vars = new Map<string, unknown>();
  readonly _headers = new Headers();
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
    const urlObj = new URL(request.url);
    this._url = urlObj;
    this._path = urlObj.pathname;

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
        const sp = ctx._url!.searchParams;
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
      if (opts?.append) this._res.headers.append(name, value);
      else this._res.headers.set(name, value);
      return;
    }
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
    this._res = new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  private mergeHeaders(extra?: Record<string, string>): Headers {
    const h = new Headers(this._headers);
    if (extra) {
      for (const [k, v] of Object.entries(extra)) h.set(k, v);
    }
    return h;
  }

  json(data: unknown, status = this._status, headers?: Record<string, string>): Response {
    const h = this.mergeHeaders(headers);
    if (!h.has("Content-Type")) h.set("Content-Type", "application/json; charset=UTF-8");
    return new Response(JSON.stringify(data), { status, headers: h });
  }

  text(body: string, status = this._status, headers?: Record<string, string>): Response {
    const h = this.mergeHeaders(headers);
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

interface CompiledPattern {
  match: (path: string) => Record<string, string> | null;
}

function compilePattern(pattern: string): CompiledPattern {
  const norm = pattern === "/" ? "/" : pattern.replace(/\/+$/, "");
  if (norm === "*" || norm === "/*") {
    return { match: () => ({}) };
  }
  if (!norm.includes(":") && !norm.includes("*")) {
    return {
      match: (path) => {
        const p = path === "/" ? "/" : path.replace(/\/+$/, "");
        return p === norm ? {} : null;
      },
    };
  }
  const segs = norm.split("/").filter(Boolean);
  return {
    match: (path) => {
      const pSegs = path.split("/").filter(Boolean);
      const params: Record<string, string> = {};
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i]!;
        if (s === "*") return params;
        const val = pSegs[i];
        if (val === undefined) return null;
        if (s.startsWith(":")) {
          try {
            params[s.slice(1)] = decodeURIComponent(val);
          } catch {
            params[s.slice(1)] = val;
          }
        } else if (s !== val) {
          return null;
        }
      }
      return pSegs.length === segs.length ? params : null;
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

function matchPrefix(path: string, prefix: string): string | null {
  if (prefix === "" || prefix === "/") return path;
  if (path === prefix) return "/";
  if (path.startsWith(`${prefix}/`)) return path.slice(prefix.length);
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

  async _runBeforeDispatch(c: RouterContext<E>): Promise<void> {
    if (this._beforeDispatch.length === 0 || this._beforeDispatchRan.has(c)) return;
    this._beforeDispatchRan.add(c);
    for (let i = 0; i < this._beforeDispatch.length; i++) {
      await this._beforeDispatch[i]!(c);
    }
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

  async _dispatch(c: RouterContext<E>, path: string): Promise<boolean> {
    await this._runBeforeDispatch(c);
    const method = c.req.method;
    const mws: Handler<E>[] = [];
    let matchedHandler: Handler<E> | null = null;
    let matchedParams: Record<string, string> = {};

    for (const layer of this.layers) {
      if (layer.kind === "mw") {
        if (layer.matcher.match(path) !== null) {
          mws.push(...layer.handlers);
        }
        continue;
      }
      if (layer.kind === "route") {
        if (layer.methods.has(method) || (method === "HEAD" && layer.methods.has("GET"))) {
          const params = layer.matcher.match(path);
          if (params !== null && layer.handlers.length > 0) {
            matchedParams = params;
            const chain = layer.handlers;
            matchedHandler = async (ctx) => {
              let idx = 0;
              const step = async (): Promise<void> => {
                if (idx >= chain.length) return;
                const fn = chain[idx++]!;
                const res = await fn(ctx, step);
                if (res instanceof Response) ctx.res = res;
              };
              await step();
              return ctx._res;
            };
            break;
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
            const sub = layer.sub;
            await sub._runBeforeDispatch(c);
            const subMatched = await sub._hasMatch(subPath, method);
            if (subMatched) {
              matchedHandler = async (ctx) => {
                const prevPath = ctx._path;
                ctx._path = subPath;
                try {
                  await sub._dispatch(ctx, subPath);
                } finally {
                  ctx._path = prevPath;
                }
                return ctx._res;
              };
              break;
            }
          }
        }
      }
    }

    if (!matchedHandler && mws.length === 0) return false;

    const prevParams = c._params;
    c._params = { ...prevParams, ...matchedParams };
    let idx = 0;
    const next: Next = async () => {
      try {
        if (idx < mws.length) {
          const mw = mws[idx++]!;
          const res = await mw(c, next);
          if (res instanceof Response) {
            c.res = res;
            c._headers.forEach((v, k) => {
              if (!c._res!.headers.has(k)) c._res!.headers.set(k, v);
            });
          }
        } else if (matchedHandler) {
          const res = await matchedHandler(c, async () => {});
          if (res instanceof Response) c.res = res;
        } else {
          const nf = await this._notFound(c, async () => {});
          if (nf instanceof Response) c.res = nf;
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

  private async _hasMatch(path: string, method: string): Promise<boolean> {
    if (this._beforeDispatch.length > 0 && this.layers.length === 0) {
      return true;
    }
    for (const layer of this.layers) {
      if (layer.kind === "route") {
        if (
          (layer.methods.has(method) || (method === "HEAD" && layer.methods.has("GET"))) &&
          layer.matcher.match(path) !== null
        ) {
          return true;
        }
      } else if (layer.kind === "mount") {
        const subPath = matchPrefix(path, layer.prefix);
        if (subPath !== null) {
          if (!layer.sub && layer.loader) {
            layer.loaded ??= layer.loader();
            layer.sub = await layer.loaded;
          }
          if (layer.sub && (await layer.sub._hasMatch(subPath, method))) return true;
        }
      }
    }
    return false;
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
