import { toastApiError } from "@openrin/admin-runtime";
import { toast } from "@openrin/ui";
import type { Ref } from "vue";

export interface BatchMutationResponse {
  affectedIds?: readonly number[];
  affectedCount?: number;
  mode?: string;
}

export interface BatchSelectionLike<T> {
  selectedItems: Ref<T[]>;
  busy: Ref<boolean>;
  effectiveBusy?: Ref<boolean>;
  clearSelection: () => void;
}

export interface RunAdminBatchOptions<T extends { id: number }, R extends BatchMutationResponse> {
  items: Ref<T[]>;
  batch: BatchSelectionLike<T>;
  confirm?: (selected: T[]) => Promise<boolean>;
  execute: (ids: number[], selected: T[]) => Promise<R>;
  /** Custom item updater; defaults to removing `affected` IDs when `res.mode !== "queue"`. */
  applyResult?: (res: R, affected: Set<number>) => void;
  /** Toast message for synchronous completion (ignored if empty or skipped when queued). */
  successMessage?: (res: R, affected: Set<number>) => string | null | undefined;
  /** Optional info toast when `res.mode === "queue"`. */
  queuedMessage?: (res: R, ids: number[]) => string | null | undefined;
  onAfterSuccess?: (res: R, affected: Set<number>) => Promise<void> | void;
  onError?: (err: unknown) => void;
  errorMessage: () => string;
}

/**
 * Shared confirmation, busy guard, optimistic array update, selection reset,
 * and error/toast handling for Admin batch mutations (especially batch delete).
 */
export function useAdminBatchDelete<
  T extends { id: number },
  R extends BatchMutationResponse = BatchMutationResponse,
>() {
  async function runBatchMutation(options: RunAdminBatchOptions<T, R>): Promise<boolean> {
    const selected = options.batch.selectedItems.value;
    const isBusy = options.batch.effectiveBusy?.value ?? options.batch.busy.value;
    if (selected.length === 0 || isBusy) return false;

    if (options.confirm) {
      const ok = await options.confirm(selected);
      if (!ok) return false;
    }

    const ids = selected.map((item) => item.id);
    options.batch.busy.value = true;
    try {
      const res = await options.execute(ids, selected);
      if (res.mode === "queue") {
        options.batch.clearSelection();
        const msg = options.queuedMessage?.(res, ids);
        if (msg) toast.info(msg);
        await options.onAfterSuccess?.(res, new Set(ids));
        return true;
      }

      const affectedIds = res.affectedIds && res.affectedIds.length > 0 ? res.affectedIds : ids;
      const affected = new Set<number>(affectedIds);
      if (options.applyResult) {
        options.applyResult(res, affected);
      } else {
        options.items.value = options.items.value.filter((item) => !affected.has(item.id));
      }
      options.batch.clearSelection();
      const msg = options.successMessage?.(res, affected);
      if (msg) toast.success(msg);
      await options.onAfterSuccess?.(res, affected);
      return true;
    } catch (err) {
      options.onError?.(err);
      toastApiError(err, options.errorMessage());
      return false;
    } finally {
      options.batch.busy.value = false;
    }
  }

  return { runBatchMutation };
}
