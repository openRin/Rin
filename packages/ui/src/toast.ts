import { reactive, readonly } from "vue";

export type RinToastTone = "success" | "error" | "warning" | "info";

export interface RinToastItem {
  id: number;
  tone: RinToastTone;
  message: string;
  duration: number;
}

const MAX_TOASTS = 5;
const state = reactive<{ items: RinToastItem[] }>({ items: [] });
const timers = new Map<number, ReturnType<typeof setTimeout>>();
let nextId = 1;

function dismiss(id: number): void {
  const timer = timers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    timers.delete(id);
  }
  const idx = state.items.findIndex((item) => item.id === id);
  if (idx !== -1) {
    state.items.splice(idx, 1);
  }
}

function show(message: string, opts?: { tone?: RinToastTone; duration?: number }): number {
  const text = message.trim();
  if (!text) return 0;

  const tone = opts?.tone ?? "info";
  const duration = opts?.duration ?? (tone === "error" ? 5000 : 3200);
  const id = nextId++;

  if (state.items.length >= MAX_TOASTS) {
    const oldest = state.items[0];
    if (oldest) {
      dismiss(oldest.id);
    }
  }

  state.items.push({ id, tone, message: text, duration });

  if (typeof window !== "undefined" && duration > 0) {
    const timer = setTimeout(() => dismiss(id), duration);
    timers.set(id, timer);
  }

  return id;
}

function clear(): void {
  for (const timer of timers.values()) {
    clearTimeout(timer);
  }
  timers.clear();
  state.items.splice(0, state.items.length);
}

export const toast = {
  show,
  success(message: string, duration = 3200): number {
    return show(message, { tone: "success", duration });
  },
  error(message: string, duration = 5000): number {
    return show(message, { tone: "error", duration });
  },
  warning(message: string, duration = 4500): number {
    return show(message, { tone: "warning", duration });
  },
  info(message: string, duration = 3200): number {
    return show(message, { tone: "info", duration });
  },
  dismiss,
  clear,
};

export function useToasts() {
  return readonly(state.items);
}
