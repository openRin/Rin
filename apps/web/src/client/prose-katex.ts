/// <reference types="vite/client" />
import "katex/dist/katex.min.css";

export async function enhanceMathElements(elements: readonly HTMLElement[]): Promise<void> {
  const katex = (await import("katex")).default;
  for (const el of elements) {
    if (el.dataset.rinMathRendered === "1") continue;
    const expr = el.textContent ?? "";
    const displayMode = el.dataset.rinMath === "block";
    katex.render(expr, el, {
      displayMode,
      throwOnError: false,
      output: "htmlAndMathml",
    });
    el.dataset.rinMathRendered = "1";
  }
}
