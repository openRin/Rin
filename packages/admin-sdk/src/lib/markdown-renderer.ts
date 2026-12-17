/// <reference types="vite/client" />
import { type CompiledMarkdownResult, renderMarkdownBrowser } from "@openrin/markdown/browser";
import type { HighlighterCore, LanguageRegistration } from "shiki/core";

const COMMON_LANG_LOADERS: Record<string, () => Promise<{ default: LanguageRegistration[] }>> = {
  javascript: () => import("@shikijs/langs/javascript"),
  js: () => import("@shikijs/langs/javascript"),
  typescript: () => import("@shikijs/langs/typescript"),
  ts: () => import("@shikijs/langs/typescript"),
  jsx: () => import("@shikijs/langs/jsx"),
  tsx: () => import("@shikijs/langs/tsx"),
  vue: () => import("@shikijs/langs/vue"),
  astro: () => import("@shikijs/langs/astro"),
  html: () => import("@shikijs/langs/html"),
  css: () => import("@shikijs/langs/css"),
  json: () => import("@shikijs/langs/json"),
  yaml: () => import("@shikijs/langs/yaml"),
  yml: () => import("@shikijs/langs/yaml"),
  markdown: () => import("@shikijs/langs/markdown"),
  md: () => import("@shikijs/langs/markdown"),
  bash: () => import("@shikijs/langs/shellscript"),
  sh: () => import("@shikijs/langs/shellscript"),
  shell: () => import("@shikijs/langs/shellscript"),
  shellscript: () => import("@shikijs/langs/shellscript"),
  python: () => import("@shikijs/langs/python"),
  py: () => import("@shikijs/langs/python"),
  rust: () => import("@shikijs/langs/rust"),
  rs: () => import("@shikijs/langs/rust"),
  go: () => import("@shikijs/langs/go"),
  sql: () => import("@shikijs/langs/sql"),
  diff: () => import("@shikijs/langs/diff"),
  toml: () => import("@shikijs/langs/toml"),
  dockerfile: () => import("@shikijs/langs/dockerfile"),
  docker: () => import("@shikijs/langs/dockerfile"),
  xml: () => import("@shikijs/langs/xml"),
  c: () => import("@shikijs/langs/c"),
  cpp: () => import("@shikijs/langs/cpp"),
  "c++": () => import("@shikijs/langs/cpp"),
  csharp: () => import("@shikijs/langs/csharp"),
  cs: () => import("@shikijs/langs/csharp"),
  java: () => import("@shikijs/langs/java"),
  kotlin: () => import("@shikijs/langs/kotlin"),
  kt: () => import("@shikijs/langs/kotlin"),
  swift: () => import("@shikijs/langs/swift"),
  php: () => import("@shikijs/langs/php"),
  ruby: () => import("@shikijs/langs/ruby"),
  rb: () => import("@shikijs/langs/ruby"),
  lua: () => import("@shikijs/langs/lua"),
  nginx: () => import("@shikijs/langs/nginx"),
  ini: () => import("@shikijs/langs/ini"),
  powershell: () => import("@shikijs/langs/powershell"),
  ps1: () => import("@shikijs/langs/powershell"),
  graphql: () => import("@shikijs/langs/graphql"),
  gql: () => import("@shikijs/langs/graphql"),
  scss: () => import("@shikijs/langs/scss"),
  less: () => import("@shikijs/langs/less"),
  svelte: () => import("@shikijs/langs/svelte"),
  nix: () => import("@shikijs/langs/nix"),
  zig: () => import("@shikijs/langs/zig"),
  makefile: () => import("@shikijs/langs/makefile"),
  make: () => import("@shikijs/langs/makefile"),
  cmake: () => import("@shikijs/langs/cmake"),
  http: () => import("@shikijs/langs/http"),
  prisma: () => import("@shikijs/langs/prisma"),
  hcl: () => import("@shikijs/langs/hcl"),
  dart: () => import("@shikijs/langs/dart"),
  scala: () => import("@shikijs/langs/scala"),
  r: () => import("@shikijs/langs/r"),
  perl: () => import("@shikijs/langs/perl"),
  latex: () => import("@shikijs/langs/latex"),
  tex: () => import("@shikijs/langs/latex"),
  csv: () => import("@shikijs/langs/csv"),
};

let shikiPromise: Promise<HighlighterCore> | null = null;
const loadedLangs = new Set<string>();
let katexPromise: Promise<typeof import("katex")> | null = null;
let mermaidPromise: Promise<typeof import("mermaid")> | null = null;
let mermaidInitialized = false;
let mermaidCounter = 0;

async function loadShiki(): Promise<HighlighterCore> {
  if (!shikiPromise) {
    shikiPromise = (async () => {
      const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, lightTheme, darkTheme] =
        await Promise.all([
          import("shiki/core"),
          import("shiki/engine/javascript"),
          import("@shikijs/themes/github-light"),
          import("@shikijs/themes/github-dark"),
        ]);
      return createHighlighterCore({
        themes: [lightTheme.default, darkTheme.default],
        langs: [],
        engine: createJavaScriptRegexEngine(),
      });
    })().catch((err) => {
      shikiPromise = null;
      throw err;
    });
  }
  return shikiPromise;
}

async function highlightWithShiki(code: string, rawLang: string): Promise<string> {
  const highlighter = await loadShiki();
  const normalized = rawLang.trim().toLowerCase();
  const loader = COMMON_LANG_LOADERS[normalized];
  let effectiveLang = "text";

  if (loader) {
    if (!loadedLangs.has(normalized)) {
      try {
        const mod = await loader();
        await highlighter.loadLanguage(mod.default);
        loadedLangs.add(normalized);
        effectiveLang = normalized;
      } catch {
        effectiveLang = "text";
      }
    } else {
      effectiveLang = normalized;
    }
  }

  try {
    return highlighter.codeToHtml(code, {
      lang: effectiveLang,
      themes: { light: "github-light", dark: "github-dark" },
      defaultColor: false,
    });
  } catch {
    return highlighter.codeToHtml(code, {
      lang: "text",
      themes: { light: "github-light", dark: "github-dark" },
      defaultColor: false,
    });
  }
}

function loadKatex() {
  if (!katexPromise) {
    katexPromise = Promise.all([import("katex"), import("katex/dist/katex.min.css")])
      .then(([mod]) => mod)
      .catch((err) => {
        katexPromise = null;
        throw err;
      });
  }
  return katexPromise;
}

async function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").catch((err) => {
      mermaidPromise = null;
      throw err;
    });
  }
  const mod = await mermaidPromise;
  const mermaid = mod.default;
  if (!mermaidInitialized) {
    mermaid.initialize({
      startOnLoad: false,
      theme: "neutral",
      securityLevel: "strict",
    });
    mermaidInitialized = true;
  }
  return mermaid;
}

export async function compileMarkdownInBrowser(markdown: string): Promise<CompiledMarkdownResult> {
  const hasCode = /```/.test(markdown);
  const hasMath = /\$[^$\n]+\$|\$\$[\s\S]+?\$\$/.test(markdown);
  const hasMermaid = /```mermaid\b/i.test(markdown);

  return renderMarkdownBrowser(markdown, {
    highlightCode: hasCode ? highlightWithShiki : undefined,
    renderMath: hasMath
      ? async (expr, displayMode) => {
          const katex = (await loadKatex()).default;
          return katex.renderToString(expr, {
            displayMode,
            throwOnError: false,
            output: "htmlAndMathml",
          });
        }
      : undefined,
    renderMermaid: hasMermaid
      ? async (diagram) => {
          const mermaid = await loadMermaid();
          mermaidCounter += 1;
          const id = `rin-mmd-${Date.now()}-${mermaidCounter}`;
          const { svg } = await mermaid.render(id, diagram);
          return svg;
        }
      : undefined,
  });
}
