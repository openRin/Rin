import { onBeforeUnmount, ref } from "vue";

export function usePolling(fn: () => void | Promise<void>, intervalMs: number) {
  let timer: number | null = null;
  const active = ref(false);

  function stop() {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
    active.value = false;
  }

  function start() {
    stop();
    active.value = true;
    timer = window.setInterval(() => {
      void fn();
    }, intervalMs);
  }

  onBeforeUnmount(stop);

  return {
    start,
    stop,
    active,
  };
}
