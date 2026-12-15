import type { RinEnv } from "@openrin/server";

export interface WorkerContext {
  request: Request;
  url: URL;
  pathname: string;
  env: RinEnv;
  ctx?: ExecutionContext;
  waitUntil?: (promise: Promise<unknown>) => void;
}

export type RouteMatcher = (ctx: WorkerContext) => boolean;

export interface WorkerRoute {
  readonly name: string;
  readonly match: RouteMatcher;
  readonly handle: (ctx: WorkerContext) => Promise<Response> | Response;
}

export function exact(...paths: readonly string[]): RouteMatcher {
  const set = new Set(paths);
  return ({ pathname }) => set.has(pathname);
}

export function prefix(...prefixes: readonly string[]): RouteMatcher {
  return ({ pathname }) =>
    prefixes.some((p) => {
      if (p.endsWith("/")) {
        return pathname.startsWith(p);
      }
      return pathname === p || pathname.startsWith(`${p}/`);
    });
}

export function pattern(re: RegExp): RouteMatcher {
  return ({ pathname }) => re.test(pathname);
}

export function anyOf(...matchers: readonly RouteMatcher[]): RouteMatcher {
  return (ctx) => matchers.some((m) => m(ctx));
}

export function fallback(): RouteMatcher {
  return () => true;
}

export async function dispatchWorkerRoutes(
  routes: readonly WorkerRoute[],
  ctx: WorkerContext,
): Promise<Response> {
  for (const route of routes) {
    if (route.match(ctx)) {
      return route.handle(ctx);
    }
  }
  return new Response("Not Found", { status: 404 });
}
