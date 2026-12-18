import type { TocItem } from "@openrin/contracts/lite";
import type { SsrNode } from "@openrin/jsx";
import { Icon } from "@openrin/ui/ssr";
import { ChevronRight } from "lucide";

export interface TocTreeNode {
  item: TocItem;
  level: number;
  children: TocTreeNode[];
}

export interface ClassicTocProps {
  toc: readonly TocItem[];
  defaultOpenFirst?: boolean;
  style?: string;
}

export function buildTocTree(toc: readonly TocItem[]): TocTreeNode[] {
  if (toc.length === 0) return [];
  const minDepth = Math.min(...toc.map((item) => item.depth));
  const roots: TocTreeNode[] = [];
  const stack: TocTreeNode[] = [];

  for (const item of toc) {
    const level = Math.min(6, Math.max(1, item.depth - minDepth + 1));
    const node: TocTreeNode = { item, level, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.item.depth >= item.depth) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(node);
    } else {
      stack[stack.length - 1]!.children.push(node);
    }
    stack.push(node);
  }

  return roots;
}

function renderTocNodes(
  nodes: readonly TocTreeNode[],
  isRoot: boolean,
  defaultOpenFirst: boolean,
): SsrNode[] {
  return nodes.map((node, index) => {
    const hasChildren = node.children.length > 0;
    if (!hasChildren) {
      return (
        <li class="classic-toc-item" data-level={node.level} data-depth={node.item.depth}>
          <div class="classic-toc-row">
            <span class="classic-toc-spacer-icon" aria-hidden="true" />
            <a
              href={`#${node.item.id}`}
              class="classic-toc-link"
              data-level={node.level}
              title={node.item.text}
            >
              {node.item.text}
            </a>
          </div>
        </li>
      );
    }

    const defaultOpen = isRoot && defaultOpenFirst && index === 0;
    const openStr = defaultOpen ? "true" : "false";
    return (
      <li
        class="classic-toc-item classic-toc-group"
        data-level={node.level}
        data-depth={node.item.depth}
        data-open={openStr}
      >
        <div class="classic-toc-row">
          <button
            type="button"
            class="classic-toc-toggle"
            aria-expanded={openStr}
            aria-label={node.item.text}
          >
            <Icon icon={ChevronRight} size={14} class="classic-toc-chevron" />
          </button>
          <a
            href={`#${node.item.id}`}
            class="classic-toc-link"
            data-level={node.level}
            title={node.item.text}
          >
            {node.item.text}
          </a>
        </div>
        <div class="classic-toc-branch">
          <ul class="classic-toc-sublist" data-level={node.level}>
            {renderTocNodes(node.children, false, false)}
          </ul>
        </div>
      </li>
    );
  });
}

export function ClassicToc({ toc, defaultOpenFirst = false, style }: ClassicTocProps) {
  const tree = buildTocTree(toc);
  return (
    <ul class="classic-toc-list" style={style}>
      {renderTocNodes(tree, true, defaultOpenFirst)}
    </ul>
  );
}
