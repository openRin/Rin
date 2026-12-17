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
  private beforeDispatchHook?: (event: string) => Promise<void> | void;

  setBeforeDispatch(hook?: (event: string) => Promise<void> | void): void {
    this.beforeDispatchHook = hook;
  }

  private runBeforeDispatch(event: string): Promise<void> | undefined {
    if (!this.beforeDispatchHook) return undefined;
    const res = this.beforeDispatchHook(event);
    if (res && typeof (res as PromiseLike<void>).then === "function") {
      return res as Promise<void>;
    }
    return undefined;
  }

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
      if (bucket.entries.length === 1) {
        bucket.sorted = [bucket.entries[0]!];
      } else {
        bucket.sorted = [...bucket.entries].sort((a, b) =>
          a.priority !== b.priority ? a.priority - b.priority : a.id - b.id,
        );
      }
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
    const pending = this.runBeforeDispatch(event);
    if (pending) await pending;
    const list = this.getSorted(event);
    if (!list) return;
    let tasks: Promise<unknown>[] | null = null;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]!;
      if (entry.once) this.remove(event, entry.id);
      const res = entry.fn(...args);
      if (res && typeof (res as PromiseLike<unknown>).then === "function") {
        tasks ??= [];
        tasks.push(res as Promise<unknown>);
      }
    }
    if (tasks) {
      await Promise.all(tasks);
    }
  }

  async serial<K extends EventKey>(
    event: K,
    ...args: EventCallback<K> extends (...a: infer A) => unknown ? A : [unknown?]
  ): Promise<void> {
    const pending = this.runBeforeDispatch(event);
    if (pending) await pending;
    const list = this.getSorted(event);
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]!;
      if (entry.once) this.remove(event, entry.id);
      const res = entry.fn(...args);
      if (res && typeof (res as PromiseLike<unknown>).then === "function") {
        await res;
      }
    }
  }

  async bail<K extends EventKey, R = unknown>(
    event: K,
    ...args: EventCallback<K> extends (...a: infer A) => unknown ? A : [unknown?]
  ): Promise<R | undefined> {
    const pending = this.runBeforeDispatch(event);
    if (pending) await pending;
    const list = this.getSorted(event);
    if (!list) return undefined;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]!;
      if (entry.once) this.remove(event, entry.id);
      const raw = entry.fn(...args);
      const result =
        raw && typeof (raw as PromiseLike<unknown>).then === "function" ? await raw : raw;
      if (result !== undefined) {
        return result as R;
      }
    }
    return undefined;
  }

  async waterfall<T>(event: EventKey, initialValue: T, meta?: unknown): Promise<T> {
    const pending = this.runBeforeDispatch(event);
    if (pending) await pending;
    const list = this.getSorted(event);
    if (!list) return initialValue;
    let current = initialValue;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]!;
      if (entry.once) this.remove(event, entry.id);
      const raw = entry.fn(current, meta);
      const next =
        raw && typeof (raw as PromiseLike<unknown>).then === "function" ? await raw : raw;
      if (next !== undefined) {
        current = next as T;
      }
    }
    return current;
  }
}
