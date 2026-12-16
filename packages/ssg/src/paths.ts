import { posix, resolve } from "node:path";

export function normalizeBase(base?: string): string {
  const trimmed = (base ?? "/").trim();
  if (!trimmed || trimmed === "/") return "/";
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

export function normalizeRoutePath(routePath: string): string {
  const trimmed = routePath.trim();
  if (!trimmed || trimmed === "/") return "/";
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const collapsed = withLeading.replace(/\/+/g, "/");
  return collapsed.length > 1 && collapsed.endsWith("/") ? collapsed.slice(0, -1) : collapsed;
}

export function withBase(base: string, pathname: string): string {
  if (
    !pathname ||
    pathname.startsWith("#") ||
    /^[a-z][a-z0-9+.-]*:/i.test(pathname) ||
    pathname.startsWith("//")
  ) {
    return pathname;
  }

  const normBase = normalizeBase(base);
  const cleanPath = pathname.startsWith("/") ? pathname.slice(1) : pathname;
  if (normBase === "/") {
    return `/${cleanPath}`;
  }
  return `${normBase}${cleanPath}`;
}

export function routeToHref(base: string, routePath: string, cleanUrls = true): string {
  const normalized = normalizeRoutePath(routePath);
  if (normalized === "/") {
    return normalizeBase(base);
  }
  if (normalized.endsWith(".html") || !cleanUrls) {
    const filePath = normalized.endsWith(".html") ? normalized : `${normalized}.html`;
    return withBase(base, filePath);
  }
  return withBase(base, `${normalized}/`);
}

export function routeToOutputFile(outDir: string, routePath: string, cleanUrls = true): string {
  const normalized = normalizeRoutePath(routePath);
  if (normalized === "/") {
    return resolve(outDir, "index.html");
  }
  if (normalized === "/404" || normalized === "/404.html") {
    return resolve(outDir, "404.html");
  }
  if (normalized.endsWith(".html")) {
    return resolve(outDir, normalized.slice(1));
  }
  if (cleanUrls) {
    return resolve(outDir, normalized.slice(1), "index.html");
  }
  return resolve(outDir, `${normalized.slice(1)}.html`);
}

function stripMdExtension(slug: string): string {
  const noExt = slug.replace(/\.(md|mdx)$/i, "");
  if (noExt === "index") return "";
  if (noExt.endsWith("/index")) return noExt.slice(0, -"/index".length);
  return noExt;
}

export function rewriteMarkdownLinks(
  markdown: string,
  opts: {
    currentRelativePath: string;
    routePrefix: string;
    base: string;
    cleanUrls?: boolean;
  },
): string {
  const cleanUrls = opts.cleanUrls ?? true;
  const currentDir = posix.dirname(opts.currentRelativePath.replaceAll("\\", "/"));
  const prefix = normalizeRoutePath(opts.routePrefix);

  return markdown.replace(
    /(!?\[[^\]]*\]\()([^)\s]+)(\))/g,
    (full, open: string, rawTarget: string, close: string) => {
      if (
        !rawTarget ||
        rawTarget.startsWith("#") ||
        /^[a-z][a-z0-9+.-]*:/i.test(rawTarget) ||
        rawTarget.startsWith("//")
      ) {
        return full;
      }

      const isImage = open.startsWith("!");
      const hashIdx = rawTarget.indexOf("#");
      const targetPath = hashIdx === -1 ? rawTarget : rawTarget.slice(0, hashIdx);
      const hash = hashIdx === -1 ? "" : rawTarget.slice(hashIdx);

      if (targetPath.startsWith("/")) {
        return `${open}${withBase(opts.base, targetPath)}${close}`;
      }

      if (isImage || !/\.(md|mdx)$/i.test(targetPath)) {
        return full;
      }

      const resolvedRel = posix.normalize(
        currentDir === "." ? targetPath : posix.join(currentDir, targetPath),
      );
      if (resolvedRel.startsWith("..")) {
        return full;
      }

      const slug = stripMdExtension(resolvedRel);
      const route =
        prefix === "/" ? (slug ? `/${slug}` : "/") : slug ? `${prefix}/${slug}` : prefix;

      return `${open}${routeToHref(opts.base, route, cleanUrls)}${hash}${close}`;
    },
  );
}
