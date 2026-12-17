/** @jsxImportSource @openrin/jsx */

import { renderHtmlDocument, type SsrNode } from "@openrin/jsx";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import {
  type RinTheme,
  raw,
  type ThemeRenderContext,
  type ThemeSiteViewModel,
} from "@openrin/theme-sdk";

export interface RendererJsxService {
  renderDocument(node: SsrNode): string;
  wrapLayout(
    theme: RinTheme,
    options: {
      site: ThemeSiteViewModel;
      render: ThemeRenderContext;
      title?: string;
      bodyHtml: string;
    },
  ): string;
}

export default defineSsrPlugin({
  id: "renderer-jsx",
  apply(ctx) {
    const service: RendererJsxService = {
      renderDocument(node) {
        return renderHtmlDocument(node);
      },
      wrapLayout(theme, { site, render, title, bodyHtml }) {
        return renderHtmlDocument(
          <theme.Layout site={site} render={render} title={title}>
            {raw(bodyHtml)}
          </theme.Layout>,
        );
      },
    };
    ctx.provide("renderer", service as never);
  },
});
