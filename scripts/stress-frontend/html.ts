import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface ClientManifestAssets {
  enhancerJs: string;
  mainCss: string;
  themeClassicCss: string;
  entriesCss?: string;
}

interface ViteManifestEntry {
  file: string;
  isEntry?: boolean;
  src?: string;
}

const VALID_BLURHASH = "LEHV6nWB2yk8pyo0adR*.7kCMdnj";

export function loadClientManifestAssets(webClientDir: string): ClientManifestAssets {
  const manifestPath = resolve(webClientDir, ".vite/manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing built client manifest at ${manifestPath}. Run "bun run build" first.`);
  }
  const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, ViteManifestEntry>;
  const findByKey = (key: string): string | undefined => {
    const entry = raw[key];
    return entry?.file ? `/${entry.file}` : undefined;
  };
  const enhancerJs = findByKey("generated/enhancer.ts");
  const mainCss = findByKey("generated/main.less");
  const themeClassicCss = findByKey("generated/styles/theme-classic.less");
  const entriesCss = findByKey("generated/styles/plugin-entries.less");
  if (!enhancerJs || !mainCss || !themeClassicCss) {
    throw new Error(
      `Client manifest missing required entries (enhancer=${enhancerJs}, main=${mainCss}, themeClassic=${themeClassicCss})`,
    );
  }
  return { enhancerJs, mainCss, themeClassicCss, ...(entriesCss ? { entriesCss } : {}) };
}

function buildProseParagraph(index: number): string {
  return `<p>Section ${index}: Modern edge-rendered publishing architectures must balance rich authoring ergonomics against strict byte budgets on the critical rendering path. When a long-form technical monograph embeds dozens of high-resolution diagrams, syntax-highlighted code listings, typeset mathematical derivations, and interactive architecture graphs, eager client hydration quickly degrades First Contentful Paint and wastes hundreds of megabytes of mobile bandwidth. By pairing declarative server-side markup with responsive <code>srcset</code> descriptors, native lazy image decoding, deterministic BlurHash placeholders, and viewport-scoped <code>IntersectionObserver</code> chunk loaders, the initial viewport delivers immediate reading clarity while deferring heavy runtime modules until a reader genuinely scrolls toward them. Every paragraph here models realistic multi-sentence prose density, punctuation cadence, inline <code>code-span</code> styling, and vertical layout rhythm across a 1280&times;720 desktop reading column so Chromium applies authentic lazy-load distance thresholds during automated stress verification.</p>`;
}

function buildGiantImageFigure(index: number): string {
  const rawUrl = `/stress-media/giant-200mb-${index}.png`;
  return `<figure class="rin-stress-figure" style="margin:2rem 0;">
  <img
    src="${rawUrl}"
    srcset="${rawUrl}?w=480 480w, ${rawUrl}?w=768 768w, ${rawUrl}?w=1200 1200w"
    sizes="(max-width: 768px) 100vw, 768px"
    width="1200"
    height="800"
    loading="lazy"
    decoding="async"
    alt="High-resolution plate ${index} backed by a 200 MiB master asset"
    data-rin-original-src="${rawUrl}"
    data-rin-blurhash="${VALID_BLURHASH}"
    style="display:block;width:100%;max-width:768px;height:auto;aspect-ratio:3/2;object-fit:cover;border-radius:8px;"
  />
  <figcaption>Plate ${index} — 200 MiB raw master guarded by responsive <code>srcset</code> variants.</figcaption>
</figure>`;
}

function buildCodeBlocksSection(): string {
  const tsCode = `export async function computeAdaptiveBudget(bytes: number, viewportWidth: number): Promise&lt;number&gt; {
  const factor = viewportWidth &lt;= 768 ? 0.5 : 1.0;
  const clamped = Math.max(40_960, Math.min(153_600, Math.round(bytes * factor)));
  return clamped;
}`;
  const pyCode = `def select_variant(width: int, available: list[int]) -&gt; int:
    candidates = [w for w in available if w &gt;= width]
    return min(candidates) if candidates else max(available)`;
  const sqlCode = `SELECT id, slug, media_key, width, height
FROM entry_media
WHERE status = 'ready' AND width &gt; 0
ORDER BY updated_at DESC
LIMIT 50;`;
  return `<section>
  <h2>Below-the-Fold Syntax Highlighting (Shiki)</h2>
  <pre data-language="ts"><code class="language-ts">${tsCode}</code></pre>
  <pre data-language="python"><code class="language-python">${pyCode}</code></pre>
  <pre data-language="sql"><code class="language-sql">${sqlCode}</code></pre>
</section>`;
}

function buildMathSection(): string {
  return `<section>
  <h2>Below-the-Fold Typeset Mathematics (KaTeX)</h2>
  <p>The amortized transfer ratio for an article containing <span data-rin-math="inline" class="rin-math-inline">N = 15</span> responsive assets is bounded by <span data-rin-math="inline" class="rin-math-inline">\\eta = \\frac{\\sum_{i=1}^{N} v_i}{\\sum_{i=1}^{N} r_i} \\ll 10^{-3}</span>.</p>
  <div data-rin-math="block" class="rin-math-block">\\mathcal{L}(\\text{scroll}) = \\sum_{k=1}^{M} \\mathbf{1}[y_k \\le y_{\\text{max}} + \\delta] \\cdot b_k</div>
</section>`;
}

function buildMermaidSection(): string {
  return `<section>
  <h2>Below-the-Fold Architecture Diagram (Mermaid)</h2>
  <pre data-language="mermaid"><code class="language-mermaid">flowchart LR
  A[SSR HTML] --&gt; B[Core Enhancer]
  B --&gt; C{In Viewport?}
  C --&gt;|Yes| D[BlurHash Canvas]
  C --&gt;|On Scroll| E[Shiki + KaTeX + Mermaid]
  C --&gt;|srcset| F[Responsive Image Variant]</code></pre>
</section>`;
}

function renderStylesLinks(assets: ClientManifestAssets): string {
  const links = [
    `<link rel="stylesheet" href="${assets.mainCss}" />`,
    `<link rel="stylesheet" href="${assets.themeClassicCss}" />`,
  ];
  if (assets.entriesCss) {
    links.push(`<link rel="stylesheet" href="${assets.entriesCss}" />`);
  }
  return links.join("\n  ");
}

export function renderMegaArticleHtml(assets: ClientManifestAssets): string {
  // Put 26 rich paragraphs (~24 KiB HTML, >3600px tall at 1280x720) before the
  // first lazy image so Chromium's 1250px–2500px lazy-load distance threshold
  // NEVER triggers on initial first screen (scrollY = 0).
  const leadParagraphs = Array.from({ length: 26 }, (_, i) => buildProseParagraph(i + 1)).join(
    "\n",
  );
  // Add 15 giant-source figures interspersed with 2 paragraphs each (total prose > 50 KiB).
  const mediaSections = Array.from({ length: 15 }, (_, i) => {
    const pA = buildProseParagraph(27 + i * 2);
    const pB = buildProseParagraph(28 + i * 2);
    return `${buildGiantImageFigure(i + 1)}\n${pA}\n${pB}`;
  }).join("\n");

  const unvariedFigure = `<figure class="rin-stress-figure" style="margin:2rem 0;">
  <img
    src="/stress-media/unvaried-lazy-20mb.png"
    width="1200"
    height="800"
    loading="lazy"
    decoding="async"
    alt="Un-varied 20 MiB lazy image expected to load only on scroll"
    style="display:block;width:100%;max-width:768px;height:auto;aspect-ratio:3/2;object-fit:cover;border-radius:8px;"
  />
  <figcaption>Un-varied 20 MiB master — must stay unloaded on first screen and stream once on scroll.</figcaption>
</figure>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Mega Article Stress Test — Rin</title>
  <link rel="icon" href="data:," />
  ${renderStylesLinks(assets)}
</head>
<body class="classic-body">
  <header class="classic-desktop-bar" style="padding:1rem 1.5rem;border-bottom:1px solid var(--rin-border,#e5e7eb);">
    <a href="/stress/home" style="font-weight:600;text-decoration:none;color:inherit;">Rin Stress Fixture</a>
  </header>
  <main style="max-width:768px;margin:0 auto;padding:1.5rem;">
    <article>
      <h1>Mega Article Frontend Stress Fixture</h1>
      <div style="position:relative;width:100%;aspect-ratio:16/9;overflow:hidden;border-radius:10px;margin:1rem 0 2rem;">
        <img
          src="/stress-media/hero-cover.png"
          width="1280"
          height="720"
          alt="Above-the-fold hero cover"
          data-rin-blurhash="${VALID_BLURHASH}"
          data-rin-blurhash-mode="cover"
          style="display:block;width:100%;height:100%;object-fit:cover;"
        />
      </div>
      <div
        class="rin-prose"
        data-rin-prose-enhance
        data-has-code
        data-has-math
        data-has-mermaid
        data-has-images
        data-copy-label="Copy"
        data-copied-label="Copied"
      >
        ${leadParagraphs}
        ${buildCodeBlocksSection()}
        ${buildMathSection()}
        ${buildMermaidSection()}
        ${mediaSections}
        ${unvariedFigure}
      </div>
    </article>
  </main>
  <script type="module" src="${assets.enhancerJs}"></script>
</body>
</html>`;
}

export function renderHomeSsrHtml(assets: ClientManifestAssets): string {
  const cards = Array.from({ length: 10 }, (_, i) => {
    const n = i + 1;
    const eager = n <= 3 ? 'fetchpriority="high"' : 'loading="lazy"';
    return `<article class="classic-entry-card" style="display:grid;grid-template-columns:220px 1fr;gap:1rem;padding:1rem 0;border-bottom:1px solid var(--rin-border,#e5e7eb);">
  <div style="position:relative;aspect-ratio:16/10;overflow:hidden;border-radius:8px;">
    <img
      src="/stress-media/hero-cover.png?card=${n}"
      width="440"
      height="275"
      alt="Article ${n} cover"
      data-rin-blurhash="${VALID_BLURHASH}"
      data-rin-blurhash-mode="cover"
      ${eager}
      style="display:block;width:100%;height:100%;object-fit:cover;"
    />
  </div>
  <div>
    <h2 style="margin:0 0 0.5rem;font-size:1.15rem;"><a href="/stress/mega-article" style="color:inherit;text-decoration:none;">Edge Rendering Field Note #${n}</a></h2>
    <p style="margin:0;color:var(--rin-text-muted,#6b7280);">Measuring cold-load asset transfer, BlurHash hydration, and responsive image variant selection on a compact SSR home feed.</p>
  </div>
</article>`;
  }).join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Home SSR Stress Test — Rin</title>
  <link rel="icon" href="data:," />
  ${renderStylesLinks(assets)}
</head>
<body class="classic-body">
  <header class="classic-desktop-bar" style="padding:1rem 1.5rem;border-bottom:1px solid var(--rin-border,#e5e7eb);">
    <span style="font-weight:600;">Rin Home Fixture</span>
  </header>
  <main style="max-width:860px;margin:0 auto;padding:1.5rem;">
    ${cards}
  </main>
  <script type="module" src="${assets.enhancerJs}"></script>
</body>
</html>`;
}
