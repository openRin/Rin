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
  const copyLabel = marker.dataset.copyLabel || marker.dataset.rinCopyLabel || "Copy";
  const copiedLabel = marker.dataset.copiedLabel || marker.dataset.rinCopiedLabel || "Copied";
  const baseClass =
    "rin-copy-btn absolute top-2.5 right-2.5 px-2.5 py-1 text-[11px] font-sans font-medium rounded-md border border-[var(--rin-border)] bg-[var(--rin-surface)]/85 backdrop-blur-xs text-[var(--rin-text-muted)] shadow-xs opacity-80 hover:opacity-100 hover:text-[var(--rin-text)] transition-all cursor-pointer";
  const copiedClass =
    "rin-copy-btn absolute top-2.5 right-2.5 px-2.5 py-1 text-[11px] font-sans font-medium rounded-md border border-emerald-500/40 bg-[var(--rin-surface)] text-emerald-600 dark:text-emerald-400 shadow-xs transition-all cursor-pointer";

  for (const pre of document.querySelectorAll<HTMLElement>(".rin-prose pre")) {
    if (pre.dataset.rinEnhanced === "1") continue;
    pre.dataset.rinEnhanced = "1";
    const text = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = copyLabel;
    button.setAttribute("aria-label", copyLabel);
    button.className = baseClass;
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = copiedLabel;
        button.className = copiedClass;
        setTimeout(() => {
          button.textContent = copyLabel;
          button.className = baseClass;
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
    if (img.dataset.rinLightbox === "1") continue;
    img.dataset.rinLightbox = "1";
    img.style.cursor = "zoom-in";
    img.addEventListener("click", (event) => {
      event.preventDefault();
      const dialog = document.createElement("dialog");
      dialog.className =
        "m-auto border-0 p-0 max-w-none max-h-none bg-transparent outline-none cursor-zoom-out backdrop:bg-black/80 backdrop:backdrop-blur-sm";

      const frame = document.createElement("div");
      frame.className =
        "relative flex items-center justify-center p-4 transition-transform duration-200 scale-95 opacity-0";

      const zoom = new Image();
      zoom.src = img.currentSrc || img.src;
      zoom.alt = img.alt;
      zoom.className = "max-h-[88vh] max-w-[92vw] rounded-xl shadow-2xl object-contain select-none";

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.setAttribute("aria-label", "Close");
      closeBtn.className =
        "absolute top-6 right-6 h-11 w-11 rounded-full bg-[var(--rin-surface)] text-[var(--rin-text)] hover:bg-[var(--rin-surface-muted)] flex items-center justify-center text-lg leading-none shadow-md transition-colors cursor-pointer";
      closeBtn.textContent = "×";
      closeBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        dialog.close();
      });

      frame.append(zoom, closeBtn);
      dialog.append(frame);
      dialog.addEventListener("click", () => dialog.close());
      dialog.addEventListener("close", () => dialog.remove());
      document.body.append(dialog);
      dialog.showModal();
      requestAnimationFrame(() => {
        frame.classList.remove("scale-95", "opacity-0");
        frame.classList.add("scale-100", "opacity-100");
      });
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
