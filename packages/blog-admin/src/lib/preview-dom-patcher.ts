export interface BlockPatchPlan {
  readonly prefix: number;
  readonly oldEnd: number;
  readonly nextEnd: number;
  /** Maps each reused index in `nextKeys` (`[prefix, nextEnd)`) to its matching index in `oldKeys` (`[prefix, oldEnd)`). */
  readonly middleReused: ReadonlyMap<number, number>;
  readonly unmatchedOldIndices: readonly number[];
  readonly unmatchedNextIndices: readonly number[];
}

export interface PatchResult {
  readonly changed: boolean;
  readonly needsEnhance: boolean;
}

type DomElement = HTMLElement | SVGElement;

interface ParsedBlock {
  rawHtml: string;
  node: ChildNode;
}

const ENHANCE_SELECTOR =
  'img, pre[data-language], table, [data-rin-math], .rin-math-inline, .rin-math-block, .katex, [data-rin-live="1"]';
const PROTECTED_IN_PLACE_SELECTOR =
  "img, pre, table, svg, .katex, [data-rin-math], .rin-mermaid, .rin-blurhash-wrap, .rin-embed, .rin-live";
const HEIGHT_LOCK_SELECTOR =
  "pre, .rin-mermaid, .rin-table-block, [data-rin-math], .rin-math-block, .rin-embed, .rin-live";

export function computeBlockPatchPlan(
  oldKeys: readonly string[],
  nextKeys: readonly string[],
): BlockPatchPlan {
  const minLen = Math.min(oldKeys.length, nextKeys.length);
  let prefix = 0;
  while (prefix < minLen && oldKeys[prefix] === nextKeys[prefix]) {
    prefix += 1;
  }

  let oldEnd = oldKeys.length;
  let nextEnd = nextKeys.length;
  while (oldEnd > prefix && nextEnd > prefix && oldKeys[oldEnd - 1] === nextKeys[nextEnd - 1]) {
    oldEnd -= 1;
    nextEnd -= 1;
  }

  const pools = new Map<string, number[]>();
  for (let i = prefix; i < oldEnd; i++) {
    const key = oldKeys[i]!;
    let list = pools.get(key);
    if (!list) {
      list = [];
      pools.set(key, list);
    }
    list.push(i);
  }

  const middleReused = new Map<number, number>();
  const usedOld = new Set<number>();
  const unmatchedNextIndices: number[] = [];

  for (let j = prefix; j < nextEnd; j++) {
    const key = nextKeys[j]!;
    const pool = pools.get(key);
    const matchedOld = pool?.shift();
    if (matchedOld !== undefined) {
      middleReused.set(j, matchedOld);
      usedOld.add(matchedOld);
    } else {
      unmatchedNextIndices.push(j);
    }
  }

  const unmatchedOldIndices: number[] = [];
  for (let i = prefix; i < oldEnd; i++) {
    if (!usedOld.has(i)) {
      unmatchedOldIndices.push(i);
    }
  }

  return {
    prefix,
    oldEnd,
    nextEnd,
    middleReused,
    unmatchedOldIndices,
    unmatchedNextIndices,
  };
}

function parseTopLevelBlocks(html: string): ParsedBlock[] {
  if (!html) return [];
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const blocks: ParsedBlock[] = [];
  for (const node of Array.from(tpl.content.childNodes)) {
    if (node.nodeType === Node.COMMENT_NODE) continue;
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? "";
      if (!text.trim()) continue;
      blocks.push({ rawHtml: `TEXT:${text}`, node });
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      blocks.push({ rawHtml: (node as DomElement).outerHTML, node });
    }
  }
  return blocks;
}

function nodeNeedsEnhance(node: ChildNode): boolean {
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as DomElement;
  return el.matches(ENHANCE_SELECTOR) || Boolean(el.querySelector(ENHANCE_SELECTOR));
}

function elementContainsProtected(el: DomElement): boolean {
  return (
    el.matches(PROTECTED_IN_PLACE_SELECTOR) ||
    Boolean(el.querySelector(PROTECTED_IN_PLACE_SELECTOR))
  );
}

function syncAttributes(target: DomElement, source: DomElement): void {
  const sourceNames = new Set<string>();
  for (const attr of Array.from(source.attributes)) {
    sourceNames.add(attr.name);
    if (target.getAttribute(attr.name) !== attr.value) {
      target.setAttribute(attr.name, attr.value);
    }
  }
  for (const attr of Array.from(target.attributes)) {
    if (!sourceNames.has(attr.name)) {
      target.removeAttribute(attr.name);
    }
  }
}

function getStableImgKey(img: HTMLImageElement): string {
  return (img.dataset.rinOriginalSrc || img.getAttribute("src") || "").trim();
}

function preserveLoadedImages(oldEl: DomElement, nextEl: DomElement): void {
  const oldImgs = Array.from(oldEl.querySelectorAll<HTMLImageElement>("img"));
  if (oldImgs.length === 0) return;

  const pool = new Map<string, Node[]>();
  for (const img of oldImgs) {
    const key = getStableImgKey(img);
    if (!key) continue;
    const preserved = img.closest(".rin-blurhash-wrap") ?? img;
    let list = pool.get(key);
    if (!list) {
      list = [];
      pool.set(key, list);
    }
    list.push(preserved);
  }

  for (const nextImg of Array.from(nextEl.querySelectorAll<HTMLImageElement>("img"))) {
    const key = getStableImgKey(nextImg);
    if (!key) continue;
    const match = pool.get(key)?.shift();
    if (!match) continue;
    nextImg.replaceWith(match);
  }
}

function tryPatchElementInPlace(oldEl: DomElement, nextEl: DomElement): boolean {
  if (oldEl.tagName !== nextEl.tagName) return false;
  if (elementContainsProtected(oldEl) || elementContainsProtected(nextEl)) return false;

  syncAttributes(oldEl, nextEl);
  const oldSingleText =
    oldEl.childNodes.length <= 1 &&
    (!oldEl.firstChild || oldEl.firstChild.nodeType === Node.TEXT_NODE);
  const nextSingleText =
    nextEl.childNodes.length <= 1 &&
    (!nextEl.firstChild || nextEl.firstChild.nodeType === Node.TEXT_NODE);
  if (oldSingleText && nextSingleText) {
    const nextText = nextEl.textContent ?? "";
    if (oldEl.textContent !== nextText) {
      oldEl.textContent = nextText;
    }
  } else {
    oldEl.innerHTML = nextEl.innerHTML;
  }
  return true;
}

export function createPreviewDomPatcher() {
  let blocks: ParsedBlock[] = [];
  let lastPatchedHtml: string | null = null;
  const lockedHeightEls = new Set<HTMLElement>();

  function clearHeightLocks(): void {
    for (const el of lockedHeightEls) {
      el.style.minHeight = "";
    }
    lockedHeightEls.clear();
  }

  function reset(): void {
    clearHeightLocks();
    blocks = [];
    lastPatchedHtml = null;
  }

  function lockHeightIfNeeded(oldNode: ChildNode, nextNode: ChildNode): void {
    if (oldNode.nodeType !== Node.ELEMENT_NODE || nextNode.nodeType !== Node.ELEMENT_NODE) return;
    const oldEl = oldNode as HTMLElement;
    const nextEl = nextNode as HTMLElement;
    if (!oldEl.matches(HEIGHT_LOCK_SELECTOR) && !oldEl.querySelector(HEIGHT_LOCK_SELECTOR)) return;
    const prevHeight = oldEl.getBoundingClientRect().height;
    if (prevHeight > 0) {
      nextEl.style.minHeight = `${Math.ceil(prevHeight)}px`;
      lockedHeightEls.add(nextEl);
    }
  }

  function patch(container: HTMLElement, nextHtml: string): PatchResult {
    // Reconcile 1-to-1 async enhancer replacements (e.g., Shiki <pre>, Mermaid, table wrapper).
    if (blocks.length > 0 && container.childNodes.length === blocks.length) {
      for (let i = 0; i < blocks.length; i++) {
        blocks[i]!.node = container.childNodes[i]!;
      }
    } else if (blocks.length > 0 || container.childNodes.length > 0) {
      reset();
      container.replaceChildren();
    }

    if (nextHtml === lastPatchedHtml && container.childNodes.length === blocks.length) {
      return { changed: false, needsEnhance: false };
    }

    const nextBlocks = parseTopLevelBlocks(nextHtml);
    if (blocks.length === 0) {
      const frag = document.createDocumentFragment();
      let needsEnhance = false;
      for (const blk of nextBlocks) {
        frag.appendChild(blk.node);
        if (!needsEnhance && nodeNeedsEnhance(blk.node)) needsEnhance = true;
      }
      container.replaceChildren(frag);
      blocks = nextBlocks;
      lastPatchedHtml = nextHtml;
      return { changed: nextBlocks.length > 0, needsEnhance };
    }

    const plan = computeBlockPatchPlan(
      blocks.map((b) => b.rawHtml),
      nextBlocks.map((b) => b.rawHtml),
    );
    const updatedBlocks: ParsedBlock[] = new Array(nextBlocks.length);
    for (let i = 0; i < plan.prefix; i++) {
      updatedBlocks[i] = blocks[i]!;
    }
    const suffixCount = blocks.length - plan.oldEnd;
    for (let s = 0; s < suffixCount; s++) {
      updatedBlocks[plan.nextEnd + s] = blocks[plan.oldEnd + s]!;
    }

    const reusedOldIndices = new Set<number>(plan.middleReused.values());
    const singleEdit =
      plan.unmatchedOldIndices.length === 1 && plan.unmatchedNextIndices.length === 1;
    let needsEnhance = false;

    for (let j = plan.prefix; j < plan.nextEnd; j++) {
      const matchedOldIdx = plan.middleReused.get(j);
      if (matchedOldIdx !== undefined) {
        updatedBlocks[j] = blocks[matchedOldIdx]!;
        continue;
      }

      const nextBlk = nextBlocks[j]!;
      if (singleEdit && plan.unmatchedNextIndices[0] === j) {
        const oldIdx = plan.unmatchedOldIndices[0]!;
        const oldBlk = blocks[oldIdx]!;
        if (
          oldBlk.node.nodeType === Node.ELEMENT_NODE &&
          nextBlk.node.nodeType === Node.ELEMENT_NODE
        ) {
          const oldEl = oldBlk.node as DomElement;
          const nextEl = nextBlk.node as DomElement;
          if (tryPatchElementInPlace(oldEl, nextEl)) {
            reusedOldIndices.add(oldIdx);
            updatedBlocks[j] = { rawHtml: nextBlk.rawHtml, node: oldBlk.node };
            if (nodeNeedsEnhance(oldBlk.node)) needsEnhance = true;
            continue;
          }
          if (oldEl.tagName === nextEl.tagName) {
            preserveLoadedImages(oldEl, nextEl);
          }
          lockHeightIfNeeded(oldBlk.node, nextBlk.node);
        }
      }

      updatedBlocks[j] = nextBlk;
      if (nodeNeedsEnhance(nextBlk.node)) needsEnhance = true;
    }

    let cursor: ChildNode | null = plan.oldEnd < blocks.length ? blocks[plan.oldEnd]!.node : null;
    for (let j = plan.nextEnd - 1; j >= plan.prefix; j--) {
      const targetNode = updatedBlocks[j]!.node;
      if (targetNode.parentNode !== container || targetNode.nextSibling !== cursor) {
        container.insertBefore(targetNode, cursor);
      }
      cursor = targetNode;
    }

    for (let i = plan.prefix; i < plan.oldEnd; i++) {
      if (!reusedOldIndices.has(i)) {
        const oldNode = blocks[i]!.node;
        if (oldNode.parentNode === container) {
          container.removeChild(oldNode);
        }
      }
    }

    blocks = updatedBlocks;
    lastPatchedHtml = nextHtml;
    const changed = plan.oldEnd !== plan.prefix || plan.nextEnd !== plan.prefix;
    return { changed, needsEnhance };
  }

  return { patch, clearHeightLocks, reset };
}
