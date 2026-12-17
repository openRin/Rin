import { onBeforeUnmount, ref } from "vue";

export function usePolling(fn: () => void | Promise<void>, intervalMs: number) {
  let timer: number | null = null;
  let generation = 0;
  const active = ref(false);

  function stop() {
    generation += 1;
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    active.value = false;
  }

  function scheduleNext(gen: number) {
    if (!active.value || gen !== generation) return;
    timer = window.setTimeout(async () => {
      timer = null;
      if (!active.value || gen !== generation) return;
      try {
        await fn();
      } finally {
        scheduleNext(gen);
      }
    }, intervalMs);
  }

  function start() {
    stop();
    active.value = true;
    scheduleNext(generation);
  }

  onBeforeUnmount(stop);

  return {
    start,
    stop,
    active,
  };
}
