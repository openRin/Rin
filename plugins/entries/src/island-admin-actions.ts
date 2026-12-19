import type { AuthMeResponse, SupportedLocale } from "@openrin/contracts/lite";
import { el, lucideSvg, showToast } from "@openrin/ui/dom";
import { Pencil, Pin, PinOff } from "lucide";

export interface EntryAdminActionsProps {
  locale?: SupportedLocale;
}

interface AdminActionsLabels {
  readonly edit: string;
  readonly pin: string;
  readonly unpin: string;
  readonly pinFailed: string;
}

const LABELS: Record<SupportedLocale, AdminActionsLabels> = {
  en: {
    edit: "Edit",
    pin: "Pin",
    unpin: "Unpin",
    pinFailed: "Failed to update pin state",
  },
  "zh-CN": {
    edit: "编辑",
    pin: "置顶",
    unpin: "取消置顶",
    pinFailed: "更新置顶状态失败",
  },
  "zh-TW": {
    edit: "編輯",
    pin: "置頂",
    unpin: "取消置頂",
    pinFailed: "更新置頂狀態失敗",
  },
  ja: {
    edit: "編集",
    pin: "固定",
    unpin: "固定解除",
    pinFailed: "固定状態の更新に失敗しました",
  },
};

function resolveLocale(hint?: string): SupportedLocale {
  const raw = (hint || document.documentElement.lang || "en").trim().toLowerCase();
  if (raw === "zh-tw" || raw === "zh-hk" || raw === "zh-hant") return "zh-TW";
  if (raw.startsWith("zh")) return "zh-CN";
  if (raw.startsWith("ja")) return "ja";
  return "en";
}

export function hasLoggedInCookie(cookieString = document.cookie): boolean {
  if (!cookieString) return false;
  return cookieString.split(";").some((chunk) => chunk.trim().startsWith("rin_logged_in="));
}

export async function mountEntryAdminActionsIsland(
  _root?: HTMLElement,
  props?: EntryAdminActionsProps,
): Promise<void> {
  const container = document.querySelector<HTMLElement>("[data-rin-entry-admin-actions]");
  if (!container || container.dataset.rinAdminActionsMounted === "1") return;
  if (!hasLoggedInCookie()) return;

  const entryId = Number.parseInt(container.dataset.entryId ?? "", 10);
  if (!Number.isInteger(entryId) || entryId < 1) return;

  let isAdmin = false;
  try {
    const res = await fetch("/api/v1/auth/me", { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as Partial<AuthMeResponse>;
    isAdmin = data.user?.role === "admin";
  } catch {
    return;
  }
  if (!isAdmin) return;

  container.dataset.rinAdminActionsMounted = "1";
  const labels = LABELS[resolveLocale(props?.locale)];
  let currentPinned = container.dataset.entryPinned === "1";
  let busy = false;

  const editLink = el(
    "a",
    {
      href: `/admin/entries/${entryId}`,
      class: "rin-entry-admin-action",
      dataset: { rinAdminAction: "edit" },
    },
    lucideSvg(Pencil, 12),
    el("span", null, labels.edit),
  );

  const pinIconSlot = el("span", { class: "rin-entry-admin-action-icon", "aria-hidden": "true" });
  const pinLabel = el("span");
  const pinBtn = el(
    "button",
    {
      type: "button",
      class: "rin-entry-admin-action",
      dataset: { rinAdminAction: "pin" },
    },
    pinIconSlot,
    pinLabel,
  );

  const applyPinnedUi = (pinned: boolean) => {
    container.dataset.entryPinned = pinned ? "1" : "0";
    pinBtn.dataset.pinned = pinned ? "1" : "0";
    pinBtn.setAttribute("aria-pressed", pinned ? "true" : "false");
    pinIconSlot.replaceChildren(lucideSvg(pinned ? PinOff : Pin, 12));
    pinLabel.textContent = pinned ? labels.unpin : labels.pin;
  };
  applyPinnedUi(currentPinned);

  pinBtn.addEventListener("click", async () => {
    if (busy) return;
    const prevPinned = currentPinned;
    const nextPinned = !prevPinned;
    busy = true;
    pinBtn.disabled = true;
    applyPinnedUi(nextPinned);
    try {
      const res = await fetch(`/api/v1/admin/entries/${entryId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ pinned: nextPinned }),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      currentPinned = nextPinned;
    } catch {
      currentPinned = prevPinned;
      applyPinnedUi(prevPinned);
      showToast(labels.pinFailed, "error");
    } finally {
      busy = false;
      pinBtn.disabled = false;
    }
  });

  const syncLivePinnedState = async () => {
    try {
      const res = await fetch(`/api/v1/admin/entries/${entryId}?includeRenderedHtml=0`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) return;
      const detail = (await res.json()) as { pinned?: unknown };
      if (typeof detail?.pinned === "boolean" && !busy) {
        currentPinned = detail.pinned;
        applyPinnedUi(currentPinned);
      }
    } catch {
      // Keep SSR-rendered fallback state if background sync fails.
    }
  };

  container.replaceChildren(editLink, pinBtn);
  void syncLivePinnedState();
  if (typeof window !== "undefined") {
    window.addEventListener("pageshow", (ev) => {
      if ((ev as PageTransitionEvent).persisted) void syncLivePinnedState();
    });
  }
}

export default mountEntryAdminActionsIsland;
