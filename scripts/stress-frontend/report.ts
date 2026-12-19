import { ALL_CATEGORIES, type NetworkSnapshot } from "./metrics.ts";

export interface AssertionCheck {
  label: string;
  passed: boolean;
  detail: string;
}

export interface DomHealthSnapshot {
  totalImages: number;
  brokenImages: number;
  brokenImageSrcs: string[];
  stuckBlurHashCanvases: number;
}

export interface ScenarioResult {
  name: string;
  snapshot: NetworkSnapshot;
  errors: string[];
  assertions: AssertionCheck[];
  passed: boolean;
  dom?: DomHealthSnapshot;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

export function hasLoadedChunk(snapshot: NetworkSnapshot, substring: string): boolean {
  const needle = substring.toLowerCase();
  return snapshot.requests.some(
    (r) => r.finished && !r.failed && r.url.toLowerCase().includes(needle),
  );
}

export function extractVariantWidth(url: string): number | null {
  const match = /[?&]w=(\d+)(?:&|$)/.exec(url);
  if (!match?.[1]) return null;
  const width = Number.parseInt(match[1], 10);
  return Number.isFinite(width) ? width : null;
}

export function evaluateDomHealth(dom: DomHealthSnapshot): AssertionCheck[] {
  return [
    {
      label: "All images decoded cleanly",
      passed: dom.brokenImages === 0,
      detail:
        dom.brokenImages === 0
          ? `${dom.totalImages}/${dom.totalImages} decoded`
          : `${dom.brokenImages}/${dom.totalImages} broken (${dom.brokenImageSrcs.slice(0, 3).join(", ")})`,
    },
    {
      label: "No stuck BlurHash canvases",
      passed: dom.stuckBlurHashCanvases === 0,
      detail: `${dom.stuckBlurHashCanvases} remaining`,
    },
  ];
}

export function evaluateMegaFirstScreen(
  snapshot: NetworkSnapshot,
  errors: string[],
): AssertionCheck[] {
  const jsCssLimit = 250 * 1024;
  return [
    {
      label: "0 giant raw 200 MiB hits",
      passed: snapshot.giantRaw.count === 0 && snapshot.giantRaw.encodedBytes === 0,
      detail: `hits=${snapshot.giantRaw.count}, bytes=${formatBytes(snapshot.giantRaw.encodedBytes)}`,
    },
    {
      label: "0 unvaried 20 MiB lazy hits",
      passed: snapshot.unvariedLazy.count === 0 && snapshot.unvariedLazy.encodedBytes === 0,
      detail: `hits=${snapshot.unvariedLazy.count}, bytes=${formatBytes(snapshot.unvariedLazy.encodedBytes)}`,
    },
    {
      label: "JS+CSS transfer <= 250 KiB",
      passed: snapshot.jsCssEncodedBytes <= jsCssLimit,
      detail: `${formatBytes(snapshot.jsCssEncodedBytes)} (decoded ${formatBytes(snapshot.jsCssDecodedBytes)})`,
    },
    {
      label: "0 console/page errors",
      passed: errors.length === 0,
      detail: errors.length === 0 ? "0 errors" : errors.slice(0, 3).join("; "),
    },
  ];
}

export function evaluateMegaFullScroll(
  snapshot: NetworkSnapshot,
  errors: string[],
  dom?: DomHealthSnapshot,
): AssertionCheck[] {
  const hasShiki = hasLoadedChunk(snapshot, "prose-shiki") || hasLoadedChunk(snapshot, "shiki");
  const hasKatex = hasLoadedChunk(snapshot, "prose-katex") || hasLoadedChunk(snapshot, "katex");
  const hasMermaid =
    hasLoadedChunk(snapshot, "prose-mermaid") || hasLoadedChunk(snapshot, "mermaid");
  const checks: AssertionCheck[] = [
    {
      label: "0 giant raw 200 MiB hits",
      passed: snapshot.giantRaw.count === 0 && snapshot.giantRaw.encodedBytes === 0,
      detail: `hits=${snapshot.giantRaw.count}, bytes=${formatBytes(snapshot.giantRaw.encodedBytes)}`,
    },
    {
      label: "Giant images used ?w= variants",
      passed: snapshot.giantVariant.count === 15,
      detail: `variants=${snapshot.giantVariant.count}/15, bytes=${formatBytes(snapshot.giantVariant.encodedBytes)}`,
    },
    {
      label: "Unvaried 20 MiB lazy image loaded once",
      passed:
        snapshot.unvariedLazy.count === 1 && snapshot.unvariedLazy.decodedBytes >= 20 * 1024 * 1024,
      detail: `hits=${snapshot.unvariedLazy.count}, decoded=${formatBytes(snapshot.unvariedLazy.decodedBytes)}`,
    },
    {
      label: "Lazy Shiki / KaTeX / Mermaid loaded",
      passed: hasShiki && hasKatex && hasMermaid,
      detail: `shiki=${hasShiki}, katex=${hasKatex}, mermaid=${hasMermaid}`,
    },
    {
      label: "0 console/page errors",
      passed: errors.length === 0,
      detail: errors.length === 0 ? "0 errors" : errors.slice(0, 3).join("; "),
    },
  ];
  return dom ? [...checks, ...evaluateDomHealth(dom)] : checks;
}

export function evaluateMegaMobileFullScroll(
  snapshot: NetworkSnapshot,
  errors: string[],
  dom?: DomHealthSnapshot,
): AssertionCheck[] {
  const widths = snapshot.giantVariant.urls.map((url) => extractVariantWidth(url));
  const w1200Count = widths.filter((w) => w === 1200).length;
  const disallowed = snapshot.giantVariant.urls.filter((url) => {
    const w = extractVariantWidth(url);
    return w !== 480 && w !== 768;
  });
  const base = evaluateMegaFullScroll(snapshot, errors, dom);
  const mobileVariantCheck: AssertionCheck = {
    label: "Mobile giant variants only use w=480 or w=768 (0 w=1200)",
    passed: w1200Count === 0 && disallowed.length === 0 && snapshot.giantVariant.count === 15,
    detail: `w1200=${w1200Count}, disallowed=${disallowed.length}, widths=${widths.filter((w) => w !== null).join(",")}`,
  };
  return [base[0]!, base[1]!, mobileVariantCheck, ...base.slice(2)];
}

export function evaluateHomeSsr(
  snapshot: NetworkSnapshot,
  errors: string[],
  dom?: DomHealthSnapshot,
): AssertionCheck[] {
  const checks: AssertionCheck[] = [
    {
      label: "Request count <= 25",
      passed: snapshot.totalRequests <= 25,
      detail: `${snapshot.totalRequests} requests`,
    },
    {
      label: "JS+CSS transfer <= 120 KiB",
      passed: snapshot.jsCssEncodedBytes <= 120 * 1024,
      detail: `${formatBytes(snapshot.jsCssEncodedBytes)} (decoded ${formatBytes(snapshot.jsCssDecodedBytes)})`,
    },
    {
      label: "0 console/page errors",
      passed: errors.length === 0,
      detail: errors.length === 0 ? "0 errors" : errors.slice(0, 3).join("; "),
    },
  ];
  return dom ? [...checks, ...evaluateDomHealth(dom)] : checks;
}

export function evaluateAdminColdLoad(
  snapshot: NetworkSnapshot,
  errors: string[],
): AssertionCheck[] {
  return [
    {
      label: "Request count <= 45",
      passed: snapshot.totalRequests <= 45,
      detail: `${snapshot.totalRequests} requests`,
    },
    {
      label: "JS+CSS transfer <= 500 KiB",
      passed: snapshot.jsCssEncodedBytes <= 500 * 1024,
      detail: `${formatBytes(snapshot.jsCssEncodedBytes)} (decoded ${formatBytes(snapshot.jsCssDecodedBytes)})`,
    },
    {
      label: "0 console/page errors",
      passed: errors.length === 0,
      detail: errors.length === 0 ? "0 errors" : errors.slice(0, 3).join("; "),
    },
  ];
}

export function formatSummaryMarkdown(results: readonly ScenarioResult[]): string {
  const lines: string[] = [
    "## Frontend Real-Browser Stress Summary",
    "",
    "| Scenario | Requests | Wire (gzip) | Decoded | JS+CSS (wire) | Giant Raw | Giant `?w=` | Unvaried 20M | Errors | Status |",
    "| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |",
  ];

  for (const r of results) {
    const s = r.snapshot;
    lines.push(
      `| ${r.name} | ${s.totalRequests} | ${formatBytes(s.totalEncodedBytes)} | ${formatBytes(s.totalDecodedBytes)} | ${formatBytes(s.jsCssEncodedBytes)} | ${s.giantRaw.count} | ${s.giantVariant.count} | ${s.unvariedLazy.count} | ${r.errors.length} | ${r.passed ? "PASS" : "FAIL"} |`,
    );
  }

  lines.push("", "### Breakdown by Resource Type", "");
  lines.push("| Scenario | Script | Stylesheet | Image | Font | Fetch | Other |");
  lines.push("| :--- | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const r of results) {
    const cells = ALL_CATEGORIES.map((cat) => {
      const b = r.snapshot.byCategory[cat];
      return `${b.count} (${formatBytes(b.encodedBytes)})`;
    });
    lines.push(`| ${r.name} | ${cells.join(" | ")} |`);
  }

  const domResults = results.filter((r) => r.dom !== undefined);
  if (domResults.length > 0) {
    lines.push("", "### DOM Health (Images & BlurHash)", "");
    lines.push(
      "| Scenario | Total Images | Broken Images | Stuck BlurHash Canvases | Variant Widths |",
    );
    lines.push("| :--- | ---: | ---: | ---: | :--- |");
    for (const r of domResults) {
      const dom = r.dom!;
      const uniqueWidths = Array.from(
        new Set(
          r.snapshot.giantVariant.urls
            .map((url) => extractVariantWidth(url))
            .filter((w): w is number => w !== null),
        ),
      )
        .sort((a, b) => a - b)
        .map((w) => `w=${w}`)
        .join(", ");
      lines.push(
        `| ${r.name} | ${dom.totalImages} | ${dom.brokenImages} | ${dom.stuckBlurHashCanvases} | ${uniqueWidths || "-"} |`,
      );
    }
  }

  const failedAssertions = results.flatMap((r) =>
    r.assertions.filter((a) => !a.passed).map((a) => `- **${r.name}**: ${a.label} (${a.detail})`),
  );
  if (failedAssertions.length > 0) {
    lines.push("", "### Failed Assertions", "", ...failedAssertions);
  }

  return `${lines.join("\n")}\n`;
}
