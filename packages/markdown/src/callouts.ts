type CalloutKind = "note" | "tip" | "important" | "warning" | "caution";

interface CalloutMeta {
  title: string;
  iconSvg: string;
}

const CALLOUT_META: Record<CalloutKind, CalloutMeta> = {
  note: {
    title: "Note",
    iconSvg:
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
  },
  tip: {
    title: "Tip",
    iconSvg:
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/></svg>',
  },
  important: {
    title: "Important",
    iconSvg:
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>',
  },
  warning: {
    title: "Warning",
    iconSvg:
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  },
  caution: {
    title: "Caution",
    iconSvg:
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16h.01"/><path d="M12 8v4"/><path d="M15.312 2a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586l-4.688-4.688A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2z"/></svg>',
  },
};

const BLOCKQUOTE_RE = /<blockquote>([\s\S]*?)<\/blockquote>/gi;
const CALLOUT_HEAD_RE =
  /^\s*<p>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]([^\n<]*?)(?:<br\s*\/?>|\n|<\/p>)/i;

/**
 * Converts GitHub-flavored alert blockquotes (`[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`,
 * `[!WARNING]`, `[!CAUTION]`) into semantic `.rin-callout` cards.
 */
export function transformCallouts(html: string): string {
  if (!html.includes("<blockquote>")) {
    return html;
  }

  return html.replace(BLOCKQUOTE_RE, (fullMatch, inner: string) => {
    const match = CALLOUT_HEAD_RE.exec(inner);
    if (!match) {
      return fullMatch;
    }

    const kind = match[1]!.toLowerCase() as CalloutKind;
    const customTitle = match[2]?.trim();
    const meta = CALLOUT_META[kind];
    const title = customTitle || meta.title;

    const restOfFirst = inner.slice(match[0].length);
    const hasClosedFirstP = /<\/p>\s*$/i.test(match[0]);
    const bodyHtml = hasClosedFirstP
      ? restOfFirst.trim()
      : restOfFirst.trim()
        ? `<p>${restOfFirst.trimStart()}`
        : "";

    return (
      `<div class="rin-callout rin-callout-${kind}" data-callout="${kind}" role="note">` +
      `<div class="rin-callout-title">${meta.iconSvg}<span>${title}</span></div>` +
      (bodyHtml ? `<div class="rin-callout-body">${bodyHtml}</div>` : "") +
      `</div>`
    );
  });
}
