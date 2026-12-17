function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderStatusBadgeSvg(input: {
  name: string;
  status: string;
  latencyMs: number | null;
}): string {
  const label = input.name.slice(0, 32);
  const statusText =
    input.status === "operational"
      ? input.latencyMs
        ? `operational · ${input.latencyMs}ms`
        : "operational"
      : input.status;
  const color =
    input.status === "operational"
      ? "#16a34a"
      : input.status === "degraded"
        ? "#d97706"
        : input.status === "down"
          ? "#dc2626"
          : "#64748b";

  const leftW = Math.max(64, label.length * 7 + 18);
  const rightW = Math.max(74, statusText.length * 6.8 + 18);
  const totalW = Math.round(leftW + rightW);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="22" role="img" aria-label="${escapeXml(label)}: ${escapeXml(statusText)}">
  <rect width="${Math.round(leftW)}" height="22" rx="4" fill="#1e293b"/>
  <rect x="${Math.round(leftW)}" width="${Math.round(rightW)}" height="22" rx="4" fill="${color}"/>
  <rect x="${Math.round(leftW)}" width="4" height="22" fill="${color}"/>
  <g fill="#ffffff" font-family="ui-sans-serif,system-ui,-apple-system,sans-serif" font-size="11" font-weight="600">
    <text x="${Math.round(leftW / 2)}" y="15" text-anchor="middle">${escapeXml(label)}</text>
    <text x="${Math.round(leftW + rightW / 2)}" y="15" text-anchor="middle">${escapeXml(statusText)}</text>
  </g>
</svg>`;
}
