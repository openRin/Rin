import { reactive, readonly } from "vue";

export interface RinConfirmOptions {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "default";
}

const state = reactive<{
  open: boolean;
  options: RinConfirmOptions | null;
}>({
  open: false,
  options: null,
});

let pendingResolver: ((result: boolean) => void) | null = null;

export function resolveConfirmDialog(result: boolean): void {
  state.open = false;
  const resolver = pendingResolver;
  pendingResolver = null;
  if (resolver) {
    resolver(result);
  }
}

export function confirmDialog(options: RinConfirmOptions): Promise<boolean> {
  if (pendingResolver) {
    pendingResolver(false);
    pendingResolver = null;
  }
  state.options = options;
  state.open = true;
  return new Promise<boolean>((resolve) => {
    pendingResolver = resolve;
  });
}

export function useConfirmState() {
  return readonly(state);
}
