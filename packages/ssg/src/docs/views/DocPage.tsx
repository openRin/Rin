/** @jsxImportSource @openrin/theme-sdk */
import { Column, Icon, RawHtml, Row, Text } from "@openrin/theme-sdk";
import { AlertTriangle, ChevronLeft, ChevronRight } from "lucide";
import type { ResolvedDocPage, ResolvedSidebarGroup } from "../types.ts";

export interface DocPageProps {
  page: ResolvedDocPage;
  sidebar: ResolvedSidebarGroup[];
  outlineTitle: string;
  legacyNotice?: string;
  latestHomeHref?: string;
  isZh: boolean;
  footerText?: string;
}

export function DocPage(props: DocPageProps) {
  const { page, sidebar } = props;
  const toc = page.doc.compiled.toc.filter((h) => h.depth >= 2 && h.depth <= 3);

  return (
    <div class="rin-docs-shell">
      <div class="rin-sidebar-backdrop" data-rin-sidebar-backdrop="true" data-open="false" />

      <aside
        class="rin-docs-sidebar"
        data-rin-sidebar="true"
        data-open="false"
        aria-label={props.isZh ? "文档目录" : "Documentation sidebar"}
      >
        <Column gap={5}>
          {sidebar.map((group) => (
            <div class="rin-sidebar-group">
              <div class="rin-sidebar-group-title">{group.text}</div>
              <ul class="rin-sidebar-list">
                {group.items.map((item) => {
                  const active = item.slug === page.slug;
                  return (
                    <li>
                      <a
                        href={item.href}
                        class={active ? "rin-sidebar-link is-active" : "rin-sidebar-link"}
                        aria-current={active ? "page" : undefined}
                      >
                        {item.text}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </Column>
      </aside>

      <main class="rin-docs-main">
        <div class="rin-docs-content">
          {props.legacyNotice ? (
            <div class="rin-legacy-banner" role="note">
              <Row gap={2} align="center" justify="between" wrap={true}>
                <Row gap={2} align="center">
                  <Icon icon={AlertTriangle} size={16} />
                  <Text size="sm">{props.legacyNotice}</Text>
                </Row>
                {props.latestHomeHref ? (
                  <a href={props.latestHomeHref} class="rin-legacy-link">
                    {props.isZh ? "查看最新文档 →" : "Go to latest →"}
                  </a>
                ) : null}
              </Row>
            </div>
          ) : null}

          <article class="rin-prose">
            <RawHtml html={page.doc.compiled.renderedHtml} />
          </article>

          {page.prev || page.next ? (
            <nav class="rin-pager" aria-label={props.isZh ? "上下篇" : "Pagination"}>
              {page.prev ? (
                <a href={page.prev.href} class="rin-pager-card rin-pager-prev">
                  <span class="rin-pager-label">
                    <Icon icon={ChevronLeft} size={14} />
                    <span>{props.isZh ? "上一篇" : "Previous"}</span>
                  </span>
                  <span class="rin-pager-title">{page.prev.text}</span>
                </a>
              ) : (
                <div />
              )}

              {page.next ? (
                <a href={page.next.href} class="rin-pager-card rin-pager-next">
                  <span class="rin-pager-label">
                    <span>{props.isZh ? "下一篇" : "Next"}</span>
                    <Icon icon={ChevronRight} size={14} />
                  </span>
                  <span class="rin-pager-title">{page.next.text}</span>
                </a>
              ) : null}
            </nav>
          ) : null}

          {props.footerText ? (
            <footer class="rin-docs-article-footer">
              <Text size="xs" tone="muted">
                {props.footerText}
              </Text>
            </footer>
          ) : null}
        </div>

        <aside class="rin-docs-toc" aria-label={props.outlineTitle}>
          {toc.length > 0 ? (
            <div class="rin-toc-sticky" data-rin-toc="true">
              <div class="rin-toc-title">{props.outlineTitle}</div>
              <ul class="rin-toc-list">
                {toc.map((item) => (
                  <li class={item.depth === 3 ? "rin-toc-item is-sub" : "rin-toc-item"}>
                    <a href={`#${item.id}`} class="rin-toc-link">
                      {item.text}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </aside>
      </main>
    </div>
  );
}
