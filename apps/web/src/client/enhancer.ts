import type { EntryStatsDTO } from "@openrin/contracts/lite";
import { copyToClipboard } from "@openrin/ui/clipboard";

async function recordVisit(el: HTMLElement) {
  const entryId = Number(el.dataset.rinVisitEntry);
  const template = el.dataset.viewsTemplate;
  if (!Number.isSafeInteger(entryId) || entryId <= 0 || !template) return;
  try {
    const res = await fetch("/api/v1/analytics/visit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entryId, path: window.location.pathname }),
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

async function recordPageVisit() {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="rin-visit-path"]');
  const path = meta?.content?.trim();
  if (!path) return;
  try {
    await fetch("/api/v1/analytics/visit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
      keepalive: true,
    });
  } catch {
    // Ignore beacon errors when offline or analytics-insights is disabled.
  }
}

function addCopyButtons(marker: HTMLElement) {
  const copyLabel = marker.dataset.copyLabel || marker.dataset.rinCopyLabel || "Copy";
  const copiedLabel = marker.dataset.copiedLabel || marker.dataset.rinCopiedLabel || "Copied";

  for (const pre of document.querySelectorAll<HTMLElement>(".rin-prose pre")) {
    if (pre.dataset.rinEnhanced === "1") continue;
    pre.dataset.rinEnhanced = "1";
    const text = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = copyLabel;
    button.setAttribute("aria-label", copyLabel);
    button.className = "rin-copy-btn";
    button.addEventListener("click", async () => {
      await copyToClipboard(text, {
        onSuccess: () => {
          button.textContent = copiedLabel;
          button.dataset.copied = "true";
          setTimeout(() => {
            button.textContent = copyLabel;
            delete button.dataset.copied;
          }, 1500);
        },
      });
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
      dialog.className = "rin-lightbox-dialog";

      const frame = document.createElement("div");
      frame.className = "rin-lightbox-frame";

      const zoom = new Image();
      zoom.src = img.currentSrc || img.src;
      zoom.alt = img.alt;
      zoom.className = "rin-lightbox-img";

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.setAttribute("aria-label", "Close");
      closeBtn.className = "rin-lightbox-close";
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
        frame.dataset.open = "true";
      });
    });
  }
}

function enhance() {
  const entryVisitEls = document.querySelectorAll<HTMLElement>("[data-rin-visit-entry]");
  for (const el of entryVisitEls) {
    void recordVisit(el);
  }
  if (entryVisitEls.length === 0) {
    void recordPageVisit();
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
