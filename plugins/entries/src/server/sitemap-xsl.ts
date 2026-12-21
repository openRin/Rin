import type { RouterContext } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";

export const SITEMAP_XSL = `<?xml version="1.0" encoding="UTF-8"?>
<xsl:stylesheet version="1.0"
  xmlns:xsl="http://www.w3.org/1999/XSL/Transform"
  xmlns:sitemap="http://www.sitemaps.org/schemas/sitemap/0.9"
  xmlns:xhtml="http://www.w3.org/1999/xhtml">
  <xsl:output method="html" version="1.0" encoding="UTF-8" indent="yes" />
  <xsl:template match="/">
    <html lang="en">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex, follow" />
        <title>XML Sitemap</title>
        <style>
          *, *::before, *::after { box-sizing: border-box; }
          body {
            margin: 0;
            padding: 32px 16px 48px;
            background: #f6f7f9;
            color: #18181b;
            font: 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
            -webkit-font-smoothing: antialiased;
          }
          .wrap {
            max-width: 960px;
            margin: 0 auto;
          }
          header {
            margin-bottom: 20px;
          }
          h1 {
            margin: 0 0 6px;
            font-size: 24px;
            font-weight: 600;
            letter-spacing: -0.02em;
            color: #09090b;
          }
          .desc {
            margin: 0;
            color: #52525b;
            font-size: 14px;
          }
          .desc strong {
            color: #18181b;
            font-variant-numeric: tabular-nums;
          }
          .card {
            background: #ffffff;
            border: 1px solid #e4e4e7;
            border-radius: 12px;
            overflow-x: auto;
          }
          table {
            width: 100%;
            border-collapse: collapse;
            text-align: left;
          }
          thead th {
            padding: 12px 16px;
            font-size: 12px;
            font-weight: 600;
            color: #52525b;
            background: #fafafa;
            border-bottom: 1px solid #e4e4e7;
            white-space: nowrap;
          }
          tbody td {
            padding: 11px 16px;
            border-bottom: 1px solid #f4f4f5;
            vertical-align: top;
          }
          tbody tr:last-child td {
            border-bottom: none;
          }
          tbody tr:hover td {
            background: #fafafa;
          }
          a {
            color: #18181b;
            text-decoration: none;
            word-break: break-word;
          }
          a:hover {
            text-decoration: underline;
            text-underline-offset: 2px;
          }
          .alts {
            display: flex;
            flex-wrap: wrap;
            gap: 4px;
          }
          .chip {
            display: inline-block;
            padding: 1px 6px;
            font-size: 11px;
            line-height: 1.5;
            color: #3f3f46;
            background: #f4f4f5;
            border: 1px solid #e4e4e7;
            border-radius: 4px;
            white-space: nowrap;
          }
          .chip:hover {
            background: #e4e4e7;
            text-decoration: none;
          }
          .date {
            color: #52525b;
            font-variant-numeric: tabular-nums;
            white-space: nowrap;
          }
          .muted {
            color: #a1a1aa;
          }
          footer {
            margin-top: 16px;
            font-size: 12px;
            color: #71717a;
            text-align: center;
          }
          @media (max-width: 640px) {
            body { padding: 20px 12px 36px; }
            h1 { font-size: 20px; }
            thead th, tbody td { padding: 10px 12px; }
          }
        </style>
      </head>
      <body>
        <xsl:variable name="hasAlternates" select="count(sitemap:urlset/sitemap:url/xhtml:link) &gt; 0" />
        <div class="wrap">
          <header>
            <h1>XML Sitemap</h1>
            <p class="desc">
              This sitemap contains <strong><xsl:value-of select="count(sitemap:urlset/sitemap:url)" /></strong> URLs for search engine indexing.
            </p>
          </header>
          <div class="card">
            <table>
              <thead>
                <tr>
                  <th>URL</th>
                  <xsl:if test="$hasAlternates">
                    <th>Alternates</th>
                  </xsl:if>
                  <th>Last Modified</th>
                </tr>
              </thead>
              <tbody>
                <xsl:for-each select="sitemap:urlset/sitemap:url">
                  <tr>
                    <td>
                      <a href="{sitemap:loc}">
                        <xsl:value-of select="sitemap:loc" />
                      </a>
                    </td>
                    <xsl:if test="$hasAlternates">
                      <td>
                        <xsl:choose>
                          <xsl:when test="count(xhtml:link) &gt; 1">
                            <div class="alts">
                              <xsl:for-each select="xhtml:link">
                                <a class="chip" href="{@href}">
                                  <xsl:value-of select="@hreflang" />
                                </a>
                              </xsl:for-each>
                            </div>
                          </xsl:when>
                          <xsl:otherwise>
                            <span class="muted">—</span>
                          </xsl:otherwise>
                        </xsl:choose>
                      </td>
                    </xsl:if>
                    <td class="date">
                      <xsl:choose>
                        <xsl:when test="string-length(sitemap:lastmod) &gt; 0">
                          <xsl:value-of select="sitemap:lastmod" />
                        </xsl:when>
                        <xsl:otherwise>
                          <span class="muted">—</span>
                        </xsl:otherwise>
                      </xsl:choose>
                    </td>
                  </tr>
                </xsl:for-each>
              </tbody>
            </table>
          </div>
          <footer>Generated by Rin</footer>
        </div>
      </body>
    </html>
  </xsl:template>
</xsl:stylesheet>`;

export function handleSitemapXslRequest(c: RouterContext<ServerEnv>): Response {
  return c.body(SITEMAP_XSL, 200, {
    "Content-Type": "application/xslt+xml; charset=utf-8",
    "Cache-Control": "public, max-age=86400",
  });
}
