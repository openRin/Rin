/// <reference types="vite/client" />

interface MermaidTarget {
  container: HTMLElement;
  source: string;
}

const renderedMermaidTargets: MermaidTarget[] = [];
let mermaidCounter = 0;
let lastDarkMode: boolean | null = null;
let themeObserverInstalled = false;

function isDarkMode(): boolean {
  const root = document.documentElement;
  return root.classList.contains("dark") || root.dataset.colorMode === "dark";
}

async function renderDiagram(
  mermaid: typeof import("mermaid").default,
  container: HTMLElement,
  source: string,
): Promise<boolean> {
  mermaidCounter += 1;
  const id = `rin-mmd-${Date.now()}-${mermaidCounter}`;
  try {
    const { svg } = await mermaid.render(id, source);
    container.innerHTML = svg;
    return true;
  } catch {
    document.getElementById(id)?.remove();
    return false;
  }
}

function installThemeObserver(mermaid: typeof import("mermaid").default): void {
  if (themeObserverInstalled) return;
  themeObserverInstalled = true;
  const observer = new MutationObserver(() => {
    const dark = isDarkMode();
    if (dark === lastDarkMode) return;
    lastDarkMode = dark;
    mermaid.initialize({
      startOnLoad: false,
      theme: dark ? "dark" : "neutral",
      securityLevel: "strict",
    });
    void Promise.all(
      renderedMermaidTargets.map((target) =>
        renderDiagram(mermaid, target.container, target.source),
      ),
    );
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-color-mode"],
  });
}

export async function enhanceMermaidBlocks(pres: readonly HTMLElement[]): Promise<void> {
  const pending = pres.filter((pre) => pre.dataset.rinMermaidRendered !== "1");
  if (pending.length === 0) return;

  const mermaid = (await import("mermaid")).default;
  const dark = isDarkMode();
  if (lastDarkMode !== dark) {
    lastDarkMode = dark;
    mermaid.initialize({
      startOnLoad: false,
      theme: dark ? "dark" : "neutral",
      securityLevel: "strict",
    });
  }
  installThemeObserver(mermaid);

  for (const pre of pending) {
    const source = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
    if (!source.trim()) continue;
    const container = document.createElement("div");
    container.className = "rin-mermaid";
    container.dataset.language = "mermaid";
    const ok = await renderDiagram(mermaid, container, source);
    if (!ok) continue;
    pre.dataset.rinMermaidRendered = "1";
    pre.replaceWith(container);
    renderedMermaidTargets.push({ container, source });
  }
}
