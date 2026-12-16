/** @jsxImportSource @openrin/theme-sdk */
import { Icon, InlineScript, Row, type SsrNode, Text } from "@openrin/theme-sdk";
import { Search, X } from "lucide";
import type { CompiledStyleAsset } from "../../types.ts";
import { THEME_INIT_SCRIPT } from "../client.ts";
import { Kbd } from "./Kbd.tsx";

export interface DocumentShellProps {
  title: string;
  description: string;
  lang: string;
  iconHref?: string;
  styles: CompiledStyleAsset[];
  clientScriptHref: string;
  searchIndexHref: string;
  isZh: boolean;
  children: SsrNode;
}

export function DocumentShell(props: DocumentShellProps) {
  const placeholder = props.isZh
    ? "搜索文档、章节或关键字..."
    : "Search docs, sections, keywords...";
  const emptyText = props.isZh ? "输入关键字开始搜索" : "Type a keyword to search";
  const escHint = props.isZh ? "ESC 关闭" : "ESC to close";

  return (
    <html lang={props.lang}>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>{props.title}</title>
        <meta name="description" content={props.description} />
        {props.iconHref ? <link rel="icon" href={props.iconHref} /> : null}
        <InlineScript code={THEME_INIT_SCRIPT} />
        {props.styles.map((s) => (
          <link rel="stylesheet" href={s.href} />
        ))}
      </head>
      <body class="rin-docs-body">
        {props.children}

        <div
          class="rin-search-backdrop"
          data-rin-search-modal="true"
          data-search-index={props.searchIndexHref}
          hidden={true}
          role="dialog"
          aria-modal="true"
          aria-label={props.isZh ? "搜索文档" : "Search documentation"}
        >
          <div class="rin-search-dialog">
            <Row gap={2} align="center" class="rin-search-head">
              <Icon icon={Search} size={17} class="rin-search-icon" />
              <input
                type="search"
                class="rin-search-input"
                data-rin-search-input="true"
                placeholder={placeholder}
                autocomplete="off"
              />
              <button
                type="button"
                class="rin-icon-btn"
                data-rin-search-close="true"
                aria-label={props.isZh ? "关闭搜索" : "Close search"}
              >
                <Icon icon={X} size={16} />
              </button>
            </Row>
            <div class="rin-search-body">
              <div class="rin-search-empty" data-rin-search-empty="true">
                <Text size="sm" tone="muted">
                  {emptyText}
                </Text>
              </div>
              <div class="rin-search-results" data-rin-search-results="true" />
            </div>
            <Row justify="between" align="center" class="rin-search-foot">
              <Row gap={2} align="center">
                <Row gap={1} align="center">
                  <Kbd keys={["↑", "↓"]} />
                  <Text size="xs" tone="muted">
                    {props.isZh ? "选择" : "Navigate"}
                  </Text>
                </Row>
                <Row gap={1} align="center">
                  <Kbd keys={["↵"]} />
                  <Text size="xs" tone="muted">
                    {props.isZh ? "跳转" : "Open"}
                  </Text>
                </Row>
              </Row>
              <Row gap={1} align="center">
                <Kbd keys={["Esc"]} />
                <Text size="xs" tone="muted">
                  {escHint}
                </Text>
              </Row>
            </Row>
          </div>
        </div>

        <script defer={true} src={props.clientScriptHref} />
      </body>
    </html>
  );
}
