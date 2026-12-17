/// <reference types="vite/client" />

interface MermaidTarget {
  container: HTMLElement;
  source: string;
}

const renderedMermaidTargets: MermaidTarget[] = [];
let mermaidCounter = 0;
let lastDarkMode: boolean | null = null;
let themeObserverInstalled = false;

const MERMAID_LIGHT_VARS = {
  background: "transparent",
  mainBkg: "#ffe4e6",
  primaryColor: "#ffe4e6",
  primaryBorderColor: "#f43f5e",
  primaryTextColor: "#18181b",
  secondaryColor: "#e0f2fe",
  secondaryBorderColor: "#0ea5e9",
  secondaryTextColor: "#18181b",
  tertiaryColor: "#ede9fe",
  tertiaryBorderColor: "#8b5cf6",
  tertiaryTextColor: "#18181b",
  textColor: "#18181b",
  nodeTextColor: "#18181b",
  nodeBorder: "#f43f5e",
  lineColor: "#64748b",
  arrowheadColor: "#64748b",
  defaultLinkColor: "#64748b",
  edgeLabelBackground: "#ffffff",
  labelBackgroundColor: "#ffffff",
  clusterBkg: "#f8fafc",
  clusterBorder: "#cbd5e1",
  actorBkg: "#e0f2fe",
  actorBorder: "#0ea5e9",
  actorTextColor: "#18181b",
  actorLineColor: "#94a3b8",
  signalColor: "#475569",
  signalTextColor: "#18181b",
  noteBkgColor: "#fef3c7",
  noteBorderColor: "#f59e0b",
  noteTextColor: "#18181b",
  stateBkg: "#ede9fe",
  stateBorder: "#8b5cf6",
  stateLabelColor: "#18181b",
  transitionColor: "#64748b",
  transitionLabelColor: "#334155",
  borderColorArray: [
    "#f43f5e",
    "#0ea5e9",
    "#8b5cf6",
    "#10b981",
    "#f59e0b",
    "#06b6d4",
    "#6366f1",
    "#d946ef",
    "#f97316",
    "#14b8a6",
    "#3b82f6",
    "#ec4899",
  ],
  bkgColorArray: [
    "#ffe4e6",
    "#e0f2fe",
    "#ede9fe",
    "#d1fae5",
    "#fef3c7",
    "#cffafe",
    "#e0e7ff",
    "#fae8ff",
    "#ffedd5",
    "#ccfbf1",
    "#dbeafe",
    "#fce7f3",
  ],
  dropShadow: "none",
  nodeShadow: false,
  fontFamily: "inherit",
  fontSize: "14px",
};

const MERMAID_DARK_VARS = {
  background: "transparent",
  mainBkg: "#3f1926",
  primaryColor: "#3f1926",
  primaryBorderColor: "#fb7185",
  primaryTextColor: "#f4f4f5",
  secondaryColor: "#133144",
  secondaryBorderColor: "#38bdf8",
  secondaryTextColor: "#f4f4f5",
  tertiaryColor: "#2a204a",
  tertiaryBorderColor: "#a78bfa",
  tertiaryTextColor: "#f4f4f5",
  textColor: "#f4f4f5",
  nodeTextColor: "#f4f4f5",
  nodeBorder: "#fb7185",
  lineColor: "#94a3b8",
  arrowheadColor: "#94a3b8",
  defaultLinkColor: "#94a3b8",
  edgeLabelBackground: "#27272a",
  labelBackgroundColor: "#27272a",
  clusterBkg: "#232328",
  clusterBorder: "#52525b",
  actorBkg: "#133144",
  actorBorder: "#38bdf8",
  actorTextColor: "#f4f4f5",
  actorLineColor: "#64748b",
  signalColor: "#cbd5e1",
  signalTextColor: "#f4f4f5",
  noteBkgColor: "#3d2c12",
  noteBorderColor: "#fbbf24",
  noteTextColor: "#fef3c7",
  stateBkg: "#2a204a",
  stateBorder: "#a78bfa",
  stateLabelColor: "#f4f4f5",
  transitionColor: "#94a3b8",
  transitionLabelColor: "#e4e4e7",
  borderColorArray: [
    "#fb7185",
    "#38bdf8",
    "#a78bfa",
    "#34d399",
    "#fbbf24",
    "#22d3ee",
    "#818cf8",
    "#e879f9",
    "#fb923c",
    "#2dd4bf",
    "#60a5fa",
    "#f472b6",
  ],
  bkgColorArray: [
    "#3f1926",
    "#133144",
    "#2a204a",
    "#11352a",
    "#3d2c12",
    "#11343d",
    "#1f254a",
    "#3b1c45",
    "#3f2414",
    "#113634",
    "#172c4a",
    "#401a30",
  ],
  dropShadow: "none",
  nodeShadow: false,
  fontFamily: "inherit",
  fontSize: "14px",
};

const MERMAID_THEME_CSS =
  ".node rect,.node circle,.node ellipse,.node polygon,.node path,.cluster rect,.label-container,.edgeLabel rect,.edgeLabel .labelBkg,.statediagram-state rect,.actor,.note,.branchLabelBkg{filter:none!important;box-shadow:none!important}.nodeLabel{font-weight:500;line-height:1.45}.edgeLabel .labelBkg{border-radius:6px;padding:2px 6px}.edgeLabel p,.edgeLabel span{font-size:12.5px;font-weight:500}";

function isDarkMode(): boolean {
  const root = document.documentElement;
  return root.classList.contains("dark") || root.dataset.colorMode === "dark";
}

function configureMermaid(mermaid: typeof import("mermaid").default, dark: boolean): void {
  lastDarkMode = dark;
  mermaid.initialize({
    startOnLoad: false,
    theme: dark ? "redux-dark-color" : "redux-color",
    look: "neo",
    themeVariables: dark ? MERMAID_DARK_VARS : MERMAID_LIGHT_VARS,
    themeCSS: MERMAID_THEME_CSS,
    securityLevel: "strict",
    fontFamily: "inherit",
  });
}

function stripMermaidShadows(container: HTMLElement): void {
  for (const el of container.querySelectorAll("filter")) {
    el.remove();
  }
  for (const el of container.querySelectorAll("[filter]")) {
    el.removeAttribute("filter");
  }
}

async function renderDiagram(
  mermaid: typeof import("mermaid").default,
  container: HTMLElement,
  source: string,
): Promise<boolean> {
  mermaidCounter += 1;
  const id = `rin-mmd-${Date.now()}-${mermaidCounter}`;
  try {
    const res = await mermaid.render(id, source);
    container.innerHTML = res.svg;
    stripMermaidShadows(container);
    res.bindFunctions?.(container);
    return true;
  } catch {
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
    return false;
  }
}

function installThemeObserver(mermaid: typeof import("mermaid").default): void {
  if (themeObserverInstalled) return;
  themeObserverInstalled = true;
  const observer = new MutationObserver(() => {
    const dark = isDarkMode();
    if (dark === lastDarkMode) return;
    configureMermaid(mermaid, dark);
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
    configureMermaid(mermaid, dark);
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
