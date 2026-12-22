import type { UnlockEntryResponseDTO } from "@openrin/blog-core/contracts";
import type { EntryFeatures, SupportedLocale, TocItem } from "@openrin/contracts/lite";

export interface EntryUnlockProps {
  slug?: string;
  locale?: SupportedLocale;
}

const MSG: Record<SupportedLocale, readonly [string, string]> = {
  en: ["Unlocking...", "Incorrect password."],
  "zh-CN": ["正在解锁…", "密码不正确。"],
  "zh-TW": ["正在解鎖…", "密碼不正確。"],
  ja: ["解除中…", "パスワードが正しくありません。"],
};

const FEAT_KEYS = ["hasCode", "hasMath", "hasMermaid", "hasImages", "hasLive"] as const;

const mk = (tag: string, cls = ""): HTMLElement => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  return n;
};

const q = <T extends HTMLElement>(s: string, p: Document | HTMLElement = document) =>
  p.querySelector<T>(s);

function fillToc(listEl: HTMLElement, toc: readonly TocItem[]): void {
  const min = Math.min(...toc.map((i) => i.depth));
  const frag = document.createDocumentFragment();
  for (const item of toc) {
    const lv = String(Math.min(6, Math.max(1, item.depth - min + 1)));
    const li = mk("li", "rin-toc-item");
    li.dataset.level = lv;
    li.dataset.depth = String(item.depth);
    const row = mk("div", "rin-toc-row");
    const sp = mk("span", "rin-toc-spacer-icon");
    sp.setAttribute("aria-hidden", "true");
    const a = mk("a", "rin-toc-link") as HTMLAnchorElement;
    a.href = `#${item.id}`;
    a.dataset.level = lv;
    a.dataset.rinTocLink = "";
    a.title = a.textContent = item.text;
    row.appendChild(sp);
    row.appendChild(a);
    li.appendChild(row);
    frag.appendChild(li);
  }
  listEl.replaceChildren(frag);
}

function resolveFeatures(f: EntryFeatures, html: string): EntryFeatures {
  const hasLive = Boolean(f.hasLive) || html.includes('data-rin-live="1"');
  return {
    hasCode: f.hasCode || html.includes("<pre"),
    hasMath: f.hasMath || html.includes("data-rin-math=") || html.includes('class="katex'),
    hasMermaid: f.hasMermaid || html.includes('data-language="mermaid"'),
    hasImages: f.hasImages || html.includes("<img"),
    ...(hasLive ? { hasLive: true } : {}),
  };
}

function applyUnlocked(box: HTMLElement, slug: string, data: UnlockEntryResponseDTO): void {
  const d = document;
  const html = data.renderedHtml || "";
  const features = resolveFeatures(data.features, html);
  const prose = mk("div", "rin-prose");
  prose.style.marginTop = "1rem";
  prose.dataset.rinUnlocked = "1";
  // allow-guard:no-island-inner-html: server-sanitized unlocked entry HTML
  prose.innerHTML = html;
  box.replaceWith(prose);

  const ai = data.aiSummary ? q("[data-rin-ai-summary]") : null;
  const aiBody = ai && q("[data-rin-ai-summary-body]", ai);
  if (ai && aiBody) {
    aiBody.textContent = data.aiSummary!;
    ai.hidden = false;
  }

  if (data.toc.length > 1) {
    const toc = d.getElementById("rin-toc");
    if (toc) {
      fillToc(q("[data-rin-toc-list]", toc) ?? toc, data.toc);
      toc.hidden = false;
    }
    const sp = q("[data-rin-toc-spacer]");
    if (sp) sp.hidden = false;
    const mob = q("[data-rin-mobile-toc]");
    const mobList = mob && q("[data-rin-toc-list]", mob);
    if (mob && mobList) {
      fillToc(mobList, data.toc);
      mob.hidden = false;
    }
  }

  let marker = q("[data-rin-prose-enhance]");
  if (!marker) {
    marker = mk("div");
    marker.hidden = true;
    marker.setAttribute("data-rin-prose-enhance", "");
    d.body.appendChild(marker);
  }
  for (const k of FEAT_KEYS) {
    if (features[k]) marker.dataset[k] = "true";
  }

  d.dispatchEvent(
    new CustomEvent("rin:prose-unlocked", {
      detail: { container: prose, slug, features, toc: data.toc },
    }),
  );
}

export async function mountEntryUnlockIsland(
  root?: HTMLElement,
  props?: EntryUnlockProps,
): Promise<void> {
  const box =
    root && (root.dataset.slug || props?.slug)
      ? root
      : q('[data-rin-island="entry-unlock"][data-slug]');
  if (!box || box.dataset.rinUnlockBound === "1") return;
  const slug = (box.dataset.slug || props?.slug || "").trim();
  if (!slug) return;
  box.dataset.rinUnlockBound = "1";

  const rawLoc = (box.dataset.locale || props?.locale || document.documentElement.lang || "en")
    .trim()
    .toLowerCase();
  const locale: SupportedLocale =
    rawLoc === "zh-tw" || rawLoc === "zh-hk" || rawLoc === "zh-hant"
      ? "zh-TW"
      : rawLoc.startsWith("zh")
        ? "zh-CN"
        : rawLoc.startsWith("ja")
          ? "ja"
          : "en";
  const [tBusy, tErr] = MSG[locale];
  const key = `rin_entry_unlock:${slug}`;
  const url = `/api/v1/entries/${encodeURIComponent(slug)}/unlock?locale=${encodeURIComponent(locale)}`;

  const post = async (body: Record<string, unknown>) => {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Rin-Locale": locale },
        credentials: "same-origin",
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string };
      } | null;
      return res.ok && json?.ok === true
        ? { status: res.status, data: json as unknown as UnlockEntryResponseDTO }
        : { status: res.status, error: json?.error?.message };
    } catch {
      return { status: 0, error: tErr };
    }
  };

  const form = q<HTMLFormElement>("[data-rin-unlock-form]", box);
  const input =
    form &&
    (q<HTMLInputElement>("[data-rin-unlock-input]", form) ??
      q<HTMLInputElement>('input[type="password"]', form));
  const toggleBtn = form && q<HTMLButtonElement>("[data-rin-unlock-toggle]", form);
  const btn = form && q<HTMLButtonElement>('button[type="submit"]', form);
  const errEl = q("[data-rin-unlock-error]", box);
  const btnText = btn?.textContent ?? "";
  let busy = false;

  const setBusy = (next: boolean) => {
    busy = next;
    if (input) input.disabled = next;
    if (toggleBtn) toggleBtn.disabled = next;
    if (btn) {
      btn.disabled = next;
      btn.textContent = next ? tBusy : btnText;
    }
  };

  const showErr = (msg: string) => {
    if (!errEl) return;
    errEl.textContent = msg;
    errEl.hidden = !msg;
  };

  const clearInvalid = () => {
    input?.removeAttribute("aria-invalid");
    form?.removeAttribute("data-rin-unlock-shake");
  };

  // Bind submit listener synchronously before any async auto-unlock so native GET never fires.
  if (form && input && btn) {
    if (toggleBtn) {
      toggleBtn.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
      });
      toggleBtn.addEventListener("click", () => {
        const nextShow = input.type === "password";
        input.type = nextShow ? "text" : "password";
        toggleBtn.setAttribute("aria-pressed", nextShow ? "true" : "false");
        const label = toggleBtn.getAttribute(nextShow ? "data-hide-label" : "data-show-label");
        if (label) toggleBtn.setAttribute("aria-label", label);
      });
    }

    input.addEventListener("input", () => {
      clearInvalid();
      showErr("");
    });

    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (busy) return;
      const pw = input.value;
      if (!pw) return input.focus();
      setBusy(true);
      clearInvalid();
      showErr("");

      const r = await post({ password: pw });
      if (r.data) {
        input.value = "";
        try {
          sessionStorage.setItem(key, pw);
        } catch {
          // Ignore storage errors.
        }
        return applyUnlocked(box, slug, r.data);
      }
      setBusy(false);
      input.setAttribute("aria-invalid", "true");
      form.removeAttribute("data-rin-unlock-shake");
      if ("offsetWidth" in form) void form.offsetWidth;
      form.setAttribute("data-rin-unlock-shake", "1");
      showErr(r.error || tErr);
      input.focus();
      input.select();
    });
  }

  let cached: string | null = null;
  try {
    cached = sessionStorage.getItem(key);
  } catch {
    // Ignore storage access errors.
  }
  const hasSessionCookie = document.cookie
    .split(";")
    .some((c) => c.trim().startsWith("rin_logged_in="));

  if (cached || hasSessionCookie) {
    setBusy(true);
    if (cached) {
      const r = await post({ password: cached });
      if (r.data) return applyUnlocked(box, slug, r.data);
      if (r.status === 403) {
        try {
          sessionStorage.removeItem(key);
        } catch {
          // Ignore storage errors.
        }
      }
    }
    if (hasSessionCookie) {
      const r = await post({ autoUnlock: true });
      if (r.data) return applyUnlocked(box, slug, r.data);
    }
    setBusy(false);
  }
}

export default mountEntryUnlockIsland;
