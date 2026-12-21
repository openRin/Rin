import type { TocItem } from "@openrin/contracts/lite";

export interface TocTreeNode {
  item: TocItem;
  level: number;
  children: TocTreeNode[];
}

export interface ClassicTocProps {
  toc: readonly TocItem[];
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

export function ClassicToc({ toc, style }: ClassicTocProps) {
  if (toc.length === 0) return null;
  const minDepth = Math.min(...toc.map((item) => item.depth));
  return (
    <ul class="rin-toc-list" data-rin-toc-list="" style={style}>
      {toc.map((item) => {
        const level = Math.min(6, Math.max(1, item.depth - minDepth + 1));
        return (
          <li class="rin-toc-item" data-level={level} data-depth={item.depth}>
            <a
              href={`#${item.id}`}
              class="rin-toc-link"
              data-rin-toc-link=""
              data-level={level}
              title={item.text}
            >
              {item.text}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
