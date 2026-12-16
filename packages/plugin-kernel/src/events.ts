import type { Disposer, EventCallback, EventEmitter, EventKey } from "./types.ts";

interface ListenerEntry {
  id: number;
  priority: number;
  once: boolean;
  fn: (...args: unknown[]) => unknown;
}

interface EventBucket {
  entries: ListenerEntry[];
  sorted: ListenerEntry[];
  dirty: boolean;
}

/**
 * Flat-compiled event bus.
 * Listeners are sorted only when modified so hot-path dispatch is a plain loop
 * with zero sorting or array cloning.
 */
export class EventBus implements EventEmitter {
  private readonly buckets: Record<string, EventBucket> = Object.create(null);
  private nextId = 1;

  on<K extends EventKey>(
    event: K,
    handler: EventCallback<K>,
    options?: { priority?: number },
  ): Disposer {
    return this.add(event, handler as (...args: unknown[]) => unknown, false, options?.priority);
  }

  once<K extends EventKey>(
    event: K,
    handler: EventCallback<K>,
    options?: { priority?: number },
  ): Disposer {
    return this.add(event, handler as (...args: unknown[]) => unknown, true, options?.priority);
  }

  private add(
    event: string,
    fn: (...args: unknown[]) => unknown,
    once: boolean,
    priority = 0,
  ): Disposer {
    let bucket = this.buckets[event];
    if (!bucket) {
      bucket = { entries: [], sorted: [], dirty: false };
      this.buckets[event] = bucket;
    }
    const id = this.nextId++;
    bucket.entries.push({ id, priority, once, fn });
    bucket.dirty = true;
    return () => {
      this.remove(event, id);
    };
  }

  private remove(event: string, id: number): void {
    const bucket = this.buckets[event];
    if (!bucket) return;
    const idx = bucket.entries.findIndex((entry) => entry.id === id);
    if (idx === -1) return;
    bucket.entries.splice(idx, 1);
    if (bucket.entries.length === 0) {
      delete this.buckets[event];
    } else {
      bucket.dirty = true;
    }
  }

  private getSorted(event: string): readonly ListenerEntry[] | null {
    const bucket = this.buckets[event];
    if (!bucket || bucket.entries.length === 0) return null;
    if (bucket.dirty) {
      bucket.sorted = [...bucket.entries].sort((a, b) =>
        a.priority !== b.priority ? a.priority - b.priority : a.id - b.id,
      );
      bucket.dirty = false;
    }
    return bucket.sorted;
  }

  hasListeners(event: string): boolean {
    const bucket = this.buckets[event];
    return Boolean(bucket && bucket.entries.length > 0);
  }

  async parallel<K extends EventKey>(
    event: K,
    ...args: EventCallback<K> extends (...a: infer A) => unknown ? A : [unknown?]
  ): Promise<void> {
    const list = this.getSorted(event);
    if (!list) return;
    const tasks: Promise<unknown>[] = [];
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]!;
      if (entry.once) this.remove(event, entry.id);
      const res = entry.fn(...args);
      if (res && typeof (res as PromiseLike<unknown>).then === "function") {
        tasks.push(res as Promise<unknown>);
      }
    }
    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
  }

  async serial<K extends EventKey>(
    event: K,
    ...args: EventCallback<K> extends (...a: infer A) => unknown ? A : [unknown?]
  ): Promise<void> {
    const list = this.getSorted(event);
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]!;
      if (entry.once) this.remove(event, entry.id);
      await entry.fn(...args);
    }
  }

  async bail<K extends EventKey, R = unknown>(
    event: K,
    ...args: EventCallback<K> extends (...a: infer A) => unknown ? A : [unknown?]
  ): Promise<R | undefined> {
    const list = this.getSorted(event);
    if (!list) return undefined;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]!;
      if (entry.once) this.remove(event, entry.id);
      const result = await entry.fn(...args);
      if (result !== undefined) {
        return result as R;
      }
    }
    return undefined;
  }

  async waterfall<T>(event: EventKey, initialValue: T, meta?: unknown): Promise<T> {
    const list = this.getSorted(event);
    if (!list) return initialValue;
    let current = initialValue;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]!;
      if (entry.once) this.remove(event, entry.id);
      const next = await entry.fn(current, meta);
      if (next !== undefined) {
        current = next as T;
      }
    }
    return current;
  }
}
