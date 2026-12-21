import { onBeforeUnmount, type Ref } from "vue";

export type MarkdownAnchor =
  | { readonly kind: "heading"; readonly level: number; readonly line: number }
  | { readonly kind: "code"; readonly line: number }
  | { readonly kind: "image"; readonly line: number }
  | { readonly kind: "embed"; readonly line: number };

export interface ScrollAnchorPair {
  readonly editorY: number;
  readonly previewY: number;
}

export interface VisualLineOffsets {
  readonly lineOffsets: readonly number[];
  readonly totalLines: number;
}

export interface EditorScrollSyncOptions {
  textareaRef: Ref<HTMLTextAreaElement | null>;
  previewRef: Ref<HTMLElement | null>;
  getSource: () => string;
  isEnabled: () => boolean;
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const ATX_HEADING_RE = /^ {0,3}(#{1,6})(?:\s+|$)/;
const STANDALONE_IMAGE_RE = /^ {0,3}!\[[^\]]*\]\([^)]+\)\s*$/;
const STANDALONE_EMBED_RE = /^ {0,3}\[\[[a-z][a-z0-9_-]{0,31}:[a-zA-Z0-9._-]{1,128}\]\]\s*$/;
const DRIVER_RELEASE_MS = 140;
const BOTTOM_PIN_THRESHOLD_PX = 36;

export function extractMarkdownAnchors(source: string): MarkdownAnchor[] {
  if (!source) return [];
  const lines = source.split("\n");
  const anchors: MarkdownAnchor[] = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0]!;
        fenceLen = marker.length;
        anchors.push({ kind: "code", line: i });
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim() === marker) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;

    const headingMatch = ATX_HEADING_RE.exec(line);
    if (headingMatch) {
      anchors.push({ kind: "heading", level: headingMatch[1]!.length, line: i });
      continue;
    }

    if (STANDALONE_IMAGE_RE.test(line)) {
      anchors.push({ kind: "image", line: i });
      continue;
    }

    if (STANDALONE_EMBED_RE.test(line)) {
      anchors.push({ kind: "embed", line: i });
    }
  }
  return anchors;
}

function estimateLineUnits(line: string): number {
  let units = 0;
  for (let i = 0; i < line.length; i++) {
    const code = line.charCodeAt(i);
    // Approximate CJK / full-width glyphs as 2 monospace units.
    units += code >= 0x2e80 && code <= 0xffef ? 2 : 1;
  }
  return units;
}

export function estimateVisualLineOffsets(source: string, charsPerLine: number): VisualLineOffsets {
  const safeWidth = Math.max(12, Math.floor(charsPerLine));
  const lines = source ? source.split("\n") : [""];
  const lineOffsets: number[] = new Array(lines.length);
  let cumulative = 0;

  for (let i = 0; i < lines.length; i++) {
    lineOffsets[i] = cumulative;
    const units = estimateLineUnits(lines[i]!);
    cumulative += units === 0 ? 1 : Math.ceil(units / safeWidth);
  }

  return { lineOffsets, totalLines: Math.max(1, cumulative) };
}

export function buildMonotonicAnchors(
  pairs: readonly ScrollAnchorPair[],
  maxEditorScroll: number,
  maxPreviewScroll: number,
): ScrollAnchorPair[] {
  const clampedMaxEditor = Math.max(0, maxEditorScroll);
  const clampedMaxPreview = Math.max(0, maxPreviewScroll);
  const result: ScrollAnchorPair[] = [{ editorY: 0, previewY: 0 }];

  const sorted = [...pairs].sort((a, b) => a.editorY - b.editorY || a.previewY - b.previewY);
  for (const pair of sorted) {
    if (!Number.isFinite(pair.editorY) || !Number.isFinite(pair.previewY)) continue;
    const editorY = Math.max(0, Math.min(clampedMaxEditor, pair.editorY));
    const previewY = Math.max(0, Math.min(clampedMaxPreview, pair.previewY));
    const prev = result[result.length - 1]!;
    if (editorY > prev.editorY && previewY > prev.previewY) {
      result.push({ editorY, previewY });
    }
  }

  const last = result[result.length - 1]!;
  if (clampedMaxEditor > last.editorY || clampedMaxPreview > last.previewY) {
    result.push({ editorY: clampedMaxEditor, previewY: clampedMaxPreview });
  }
  return result;
}

export function interpolateScroll(
  pos: number,
  anchors: readonly ScrollAnchorPair[],
  direction: "editor-to-preview" | "preview-to-editor",
): number {
  if (anchors.length === 0 || !Number.isFinite(pos)) return 0;
  if (anchors.length === 1) {
    return direction === "editor-to-preview" ? anchors[0]!.previewY : anchors[0]!.editorY;
  }

  const getFrom = (p: ScrollAnchorPair) =>
    direction === "editor-to-preview" ? p.editorY : p.previewY;
  const getTo = (p: ScrollAnchorPair) =>
    direction === "editor-to-preview" ? p.previewY : p.editorY;

  const first = anchors[0]!;
  const last = anchors[anchors.length - 1]!;
  if (pos <= getFrom(first)) return getTo(first);
  if (pos >= getFrom(last)) return getTo(last);

  let low = 0;
  let high = anchors.length - 1;
  while (low + 1 < high) {
    const mid = (low + high) >> 1;
    if (getFrom(anchors[mid]!) <= pos) {
      low = mid;
    } else {
      high = mid;
    }
  }

  const start = anchors[low]!;
  const end = anchors[high]!;
  const fromSpan = getFrom(end) - getFrom(start);
  if (fromSpan <= 0) return getTo(start);
  const ratio = (pos - getFrom(start)) / fromSpan;
  return getTo(start) + ratio * (getTo(end) - getTo(start));
}

function measureCharsPerLine(textarea: HTMLTextAreaElement): number {
  const style = window.getComputedStyle(textarea);
  const paddingX =
    (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
  const fontSize = Number.parseFloat(style.fontSize) || 14;
  const contentWidth = Math.max(80, textarea.clientWidth - paddingX);
  return contentWidth / (fontSize * 0.6);
}

export function useEditorScrollSync(options: EditorScrollSyncOptions) {
  let cachedAnchors: ScrollAnchorPair[] | null = null;
  let activeDriver: "editor" | "preview" | null = null;
  let releaseTimer: ReturnType<typeof setTimeout> | null = null;
  let rafId: number | null = null;
  let pendingSync: { target: HTMLElement; top: number } | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let observedTextarea: HTMLElement | null = null;
  let observedPreview: HTMLElement | null = null;

  function clearReleaseTimer(): void {
    if (releaseTimer) {
      clearTimeout(releaseTimer);
      releaseTimer = null;
    }
  }

  function claimDriver(driver: "editor" | "preview"): void {
    activeDriver = driver;
    clearReleaseTimer();
    releaseTimer = setTimeout(() => {
      releaseTimer = null;
      activeDriver = null;
    }, DRIVER_RELEASE_MS);
  }

  function invalidateAnchors(): void {
    cachedAnchors = null;
  }

  function ensureObserved(textarea: HTMLTextAreaElement, preview: HTMLElement): void {
    if (typeof ResizeObserver === "undefined") return;
    if (!resizeObserver) {
      resizeObserver = new ResizeObserver(() => {
        invalidateAnchors();
      });
    }
    if (observedTextarea !== textarea) {
      if (observedTextarea) resizeObserver.unobserve(observedTextarea);
      resizeObserver.observe(textarea);
      observedTextarea = textarea;
    }
    if (observedPreview !== preview) {
      if (observedPreview) resizeObserver.unobserve(observedPreview);
      resizeObserver.observe(preview);
      observedPreview = preview;
    }
  }

  function computeAnchors(textarea: HTMLTextAreaElement, preview: HTMLElement): ScrollAnchorPair[] {
    if (cachedAnchors) return cachedAnchors;

    const maxEditorScroll = Math.max(0, textarea.scrollHeight - textarea.clientHeight);
    const maxPreviewScroll = Math.max(0, preview.scrollHeight - preview.clientHeight);
    const source = options.getSource();
    const mdAnchors = extractMarkdownAnchors(source);
    const visual = estimateVisualLineOffsets(source, measureCharsPerLine(textarea));
    const previewRect = preview.getBoundingClientRect();

    const headingPools = new Map<number, HTMLElement[]>();
    for (const h of Array.from(preview.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"))) {
      const level = Number.parseInt(h.tagName.slice(1), 10);
      let list = headingPools.get(level);
      if (!list) {
        list = [];
        headingPools.set(level, list);
      }
      list.push(h);
    }
    const codePool = Array.from(
      preview.querySelectorAll<HTMLElement>("pre[data-language], .rin-mermaid"),
    );
    const imgPool = Array.from(preview.querySelectorAll<HTMLImageElement>("img")).filter(
      (img) => !img.closest(".rin-mermaid, .katex, .rin-embed"),
    );
    const embedPool = Array.from(preview.querySelectorAll<HTMLElement>(".rin-embed"));

    const pairs: ScrollAnchorPair[] = [];
    for (const anchor of mdAnchors) {
      let el: HTMLElement | undefined;
      if (anchor.kind === "heading") {
        el = headingPools.get(anchor.level)?.shift();
      } else if (anchor.kind === "code") {
        el = codePool.shift();
      } else if (anchor.kind === "embed") {
        el = embedPool.shift();
      } else {
        el = imgPool.shift();
      }
      if (!el) continue;

      const lineRatio = (visual.lineOffsets[anchor.line] ?? 0) / visual.totalLines;
      const editorY = lineRatio * textarea.scrollHeight;
      const previewY = el.getBoundingClientRect().top - previewRect.top + preview.scrollTop;
      pairs.push({ editorY, previewY });
    }

    cachedAnchors = buildMonotonicAnchors(pairs, maxEditorScroll, maxPreviewScroll);
    return cachedAnchors;
  }

  function scheduleScrollApply(target: HTMLElement, top: number): void {
    pendingSync = { target, top };
    if (rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      const next = pendingSync;
      pendingSync = null;
      if (!next) return;
      if (Math.abs(next.target.scrollTop - next.top) >= 1) {
        next.target.scrollTop = next.top;
      }
    });
  }

  function syncFrom(driver: "editor" | "preview", immediate = false): void {
    if (!options.isEnabled()) return;
    const textarea = options.textareaRef.value;
    const preview = options.previewRef.value;
    if (!textarea || !preview) return;
    ensureObserved(textarea, preview);

    const anchors = computeAnchors(textarea, preview);
    const sourceEl = driver === "editor" ? textarea : preview;
    const targetEl = driver === "editor" ? preview : textarea;
    const direction = driver === "editor" ? "editor-to-preview" : "preview-to-editor";
    const nextTop = interpolateScroll(sourceEl.scrollTop, anchors, direction);

    if (immediate) {
      if (Math.abs(targetEl.scrollTop - nextTop) >= 1) {
        targetEl.scrollTop = nextTop;
      }
      return;
    }
    scheduleScrollApply(targetEl, nextTop);
  }

  function onEditorUserInteract(): void {
    if (!options.isEnabled()) return;
    claimDriver("editor");
  }

  function onPreviewUserInteract(): void {
    if (!options.isEnabled()) return;
    claimDriver("preview");
  }

  function onEditorScroll(): void {
    if (!options.isEnabled()) return;
    if (activeDriver === "preview") return;
    claimDriver("editor");
    syncFrom("editor");
  }

  function onPreviewScroll(): void {
    if (!options.isEnabled()) return;
    if (activeDriver === "editor") return;
    claimDriver("preview");
    syncFrom("preview");
  }

  function syncPreviewToEditorNow(): void {
    if (!options.isEnabled()) return;
    invalidateAnchors();
    claimDriver("editor");
    syncFrom("editor", true);
  }

  function isEditorPinnedToBottom(): boolean {
    const textarea = options.textareaRef.value;
    if (!textarea) return false;
    return (
      textarea.scrollHeight - textarea.clientHeight - textarea.scrollTop <= BOTTOM_PIN_THRESHOLD_PX
    );
  }

  function syncIfPinnedToBottom(wasPinned: boolean): void {
    if (!wasPinned || !options.isEnabled()) return;
    const preview = options.previewRef.value;
    if (!preview) return;
    const targetTop = Math.max(0, preview.scrollHeight - preview.clientHeight);
    if (Math.abs(preview.scrollTop - targetTop) >= 1) {
      preview.scrollTop = targetTop;
    }
  }

  function dispose(): void {
    clearReleaseTimer();
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    pendingSync = null;
    activeDriver = null;
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    observedTextarea = null;
    observedPreview = null;
    cachedAnchors = null;
  }

  onBeforeUnmount(dispose);

  return {
    onEditorScroll,
    onPreviewScroll,
    onEditorUserInteract,
    onPreviewUserInteract,
    invalidateAnchors,
    syncPreviewToEditorNow,
    isEditorPinnedToBottom,
    syncIfPinnedToBottom,
    dispose,
  };
}
