import { type CompiledMarkdownResult, renderMarkdownBrowser } from "@rin/markdown/browser";

let shikiPromise: Promise<typeof import("shiki")> | null = null;
let katexPromise: Promise<typeof import("katex")> | null = null;
let mermaidPromise: Promise<typeof import("mermaid")> | null = null;
let mermaidInitialized = false;
let mermaidCounter = 0;

function loadShiki() {
  if (!shikiPromise) {
    shikiPromise = import("shiki");
  }
  return shikiPromise;
}

function loadKatex() {
  if (!katexPromise) {
    katexPromise = import("katex");
  }
  return katexPromise;
}

async function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid");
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
    highlightCode: hasCode
      ? async (code, lang) => {
          const { codeToHtml } = await loadShiki();
          try {
            return await codeToHtml(code, {
              lang: lang || "text",
              themes: { light: "github-light", dark: "github-dark" },
              defaultColor: false,
            });
          } catch {
            return await codeToHtml(code, {
              lang: "text",
              themes: { light: "github-light", dark: "github-dark" },
              defaultColor: false,
            });
          }
        }
      : undefined,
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
