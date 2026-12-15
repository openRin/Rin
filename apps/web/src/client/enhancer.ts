import type { EntryStatsDTO } from "@rin/contracts/lite";

async function recordVisit(el: HTMLElement) {
  const entryId = Number(el.dataset.rinVisitEntry);
  const template = el.dataset.viewsTemplate;
  if (!Number.isSafeInteger(entryId) || entryId <= 0 || !template) return;
  try {
    const res = await fetch("/api/v1/analytics/visit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entryId }),
    });
    if (!res.ok) return;
    const { pv, uv } = (await res.json()) as EntryStatsDTO;
    if (Number.isFinite(pv) && Number.isFinite(uv)) {
      el.textContent = template.replaceAll("__PV__", String(pv)).replaceAll("__UV__", String(uv));
    }
  } catch {
    // Keep the server-rendered counts if analytics is unavailable.
  }
}

function addCopyButtons(marker: HTMLElement) {
  const { copyLabel, copiedLabel, rinCopyLabel, rinCopiedLabel } = marker.dataset;
  for (const pre of document.querySelectorAll<HTMLElement>(".rin-prose pre")) {
    const text = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = copyLabel || rinCopyLabel || "Copy";
    button.className =
      "absolute top-2 right-2 px-2 py-1 text-[11px] font-sans rounded border border-[var(--rin-border)] bg-[var(--rin-surface)] text-[var(--rin-text-muted)] hover:text-[var(--rin-text)] transition-colors cursor-pointer";
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = copiedLabel || rinCopiedLabel || "Copied";
        setTimeout(() => {
          button.textContent = copyLabel || rinCopyLabel || "Copy";
        }, 1500);
      } catch {
        // Clipboard access may be blocked.
      }
    });
    pre.style.position = "relative";
    pre.append(button);
  }
}

function addLightbox() {
  for (const img of document.querySelectorAll<HTMLImageElement>(".rin-prose img")) {
    img.style.cursor = "zoom-in";
    img.addEventListener("click", (event) => {
      event.preventDefault();
      const dialog = document.createElement("dialog");
      dialog.className = "m-auto bg-transparent cursor-zoom-out backdrop:bg-black/80";
      const zoom = new Image();
      zoom.src = img.currentSrc || img.src;
      zoom.alt = img.alt;
      zoom.className = "max-h-[90vh] max-w-[92vw] rounded-[var(--rin-radius-md)] object-contain";
      dialog.append(zoom);
      dialog.addEventListener("click", () => dialog.close());
      dialog.addEventListener("close", () => dialog.remove());
      document.body.append(dialog);
      dialog.showModal();
    });
  }
}

function enhance() {
  for (const el of document.querySelectorAll<HTMLElement>("[data-rin-visit-entry]")) {
    void recordVisit(el);
  }
  const marker = document.querySelector<HTMLElement>(
    "[data-rin-prose-enhance], [data-rin-copy-label], body[data-copy-label], .rin-prose[data-copy-label]",
  );
  if (marker && marker.dataset.hasCode !== "false") addCopyButtons(marker);
  if (marker?.dataset.hasImages === "true" || document.querySelector("[data-rin-lightbox]")) {
    addLightbox();
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", enhance);
else enhance();
