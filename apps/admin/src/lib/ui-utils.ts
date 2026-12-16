import { copyToClipboard, toast } from "@openrin/ui";
import { ApiClientError } from "./api/http.ts";

export function getApiErrorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiClientError ? err.message : fallback;
}

export function toastApiError(err: unknown, fallback: string): void {
  toast.error(getApiErrorMessage(err, fallback));
}

export async function copyWithToast(
  text: string,
  messages: { success: string; error: string },
): Promise<boolean> {
  if (!text) return false;
  return copyToClipboard(text, {
    onSuccess: () => toast.success(messages.success),
    onError: () => toast.error(messages.error),
  });
}

export function formatIsoDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  return iso.slice(0, 19).replace("T", " ");
}

export function formatIsoDate(iso: string | null | undefined): string {
  if (!iso) return "";
  return iso.slice(0, 10);
}
