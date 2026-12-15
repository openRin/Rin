export interface CopyToClipboardOptions {
  onSuccess?: () => void;
  onError?: (error: unknown) => void;
}

function fallbackExecCommandCopy(text: string): boolean {
  if (typeof document === "undefined" || !document.body) {
    return false;
  }

  const activeEl =
    typeof HTMLElement !== "undefined" && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  const mountTarget = activeEl?.closest('[role="dialog"]') ?? document.body;
  const selection = document.getSelection?.() ?? null;
  const savedRange = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";
  mountTarget.appendChild(textarea);

  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
    if (selection) {
      selection.removeAllRanges();
      if (savedRange) {
        selection.addRange(savedRange);
      }
    }
    activeEl?.focus?.({ preventScroll: true });
  }
}

export async function copyToClipboard(
  text: string,
  options?: CopyToClipboardOptions,
): Promise<boolean> {
  let lastError: unknown;

  if (typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      options?.onSuccess?.();
      return true;
    } catch (err) {
      lastError = err;
    }
  }

  if (fallbackExecCommandCopy(text)) {
    options?.onSuccess?.();
    return true;
  }

  options?.onError?.(lastError ?? new Error("Clipboard copy is unavailable"));
  return false;
}
