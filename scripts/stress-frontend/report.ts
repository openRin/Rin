import { ALL_CATEGORIES, type NetworkSnapshot } from "./metrics.ts";

export interface AssertionCheck {
  label: string;
  passed: boolean;
  detail: string;
}

export interface ScenarioResult {
  name: string;
  snapshot: NetworkSnapshot;
  errors: string[];
  assertions: AssertionCheck[];
  passed: boolean;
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
): AssertionCheck[] {
  const hasShiki = hasLoadedChunk(snapshot, "prose-shiki") || hasLoadedChunk(snapshot, "shiki");
  const hasKatex = hasLoadedChunk(snapshot, "prose-katex") || hasLoadedChunk(snapshot, "katex");
  const hasMermaid =
    hasLoadedChunk(snapshot, "prose-mermaid") || hasLoadedChunk(snapshot, "mermaid");
  return [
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
}

export function evaluateHomeSsr(snapshot: NetworkSnapshot, errors: string[]): AssertionCheck[] {
  return [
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

  const failedAssertions = results.flatMap((r) =>
    r.assertions.filter((a) => !a.passed).map((a) => `- **${r.name}**: ${a.label} (${a.detail})`),
  );
  if (failedAssertions.length > 0) {
    lines.push("", "### Failed Assertions", "", ...failedAssertions);
  }

  return `${lines.join("\n")}\n`;
}
