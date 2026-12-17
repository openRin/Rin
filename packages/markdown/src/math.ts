export interface MathSlot {
  id: string;
  expr: string;
  displayMode: boolean;
}

export function escapeMathHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Protects `$...$` and `$$...$$` LaTeX expressions from Markdown parsing while
 * leaving fenced and inline code untouched.
 */
export function preprocessMathPlaceholders(markdown: string): {
  source: string;
  mathSlots: MathSlot[];
} {
  const protectedCode: string[] = [];
  let working = markdown.replace(/```[\s\S]*?```|`[^`\n]+`/g, (match) => {
    const idx = protectedCode.length;
    protectedCode.push(match);
    return `@@RIN_PROTECTED_CODE_${idx}@@`;
  });

  const mathSlots: MathSlot[] = [];

  working = working.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr: string) => {
    const id = `RIN_MATH_SLOT_${mathSlots.length}`;
    mathSlots.push({ id, expr: expr.trim(), displayMode: true });
    return `\n<div data-rin-math="${id}"></div>\n`;
  });

  working = working.replace(
    /(^|[^\\$])\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g,
    (_, prefix: string, expr: string) => {
      const id = `RIN_MATH_SLOT_${mathSlots.length}`;
      mathSlots.push({ id, expr: expr.trim(), displayMode: false });
      return `${prefix}<span data-rin-math="${id}"></span>`;
    },
  );

  working = working.replace(/@@RIN_PROTECTED_CODE_(\d+)@@/g, (_, idxStr: string) => {
    const idx = Number.parseInt(idxStr, 10);
    return protectedCode[idx] ?? "";
  });

  return { source: working, mathSlots };
}

/**
 * Restores math placeholders into sanitized-safe raw LaTeX containers for
 * client-side KaTeX hydration on the reader.
 */
export function restoreMathPlaceholdersAsRaw(html: string, mathSlots: readonly MathSlot[]): string {
  if (mathSlots.length === 0) {
    return html;
  }
  let out = html;
  for (const slot of mathSlots) {
    const marker = slot.displayMode
      ? `<div data-rin-math="${slot.id}"></div>`
      : `<span data-rin-math="${slot.id}"></span>`;
    const replacement = slot.displayMode
      ? `<div class="rin-math-block" data-rin-math="block">${escapeMathHtml(slot.expr)}</div>`
      : `<span class="rin-math-inline" data-rin-math="inline">${escapeMathHtml(slot.expr)}</span>`;
    out = out.replace(marker, () => replacement);
  }
  return out;
}
