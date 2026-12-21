/// <reference types="vite/client" />
import type {
  enhanceProseContainer as EnhanceProseContainerFn,
  ProsePreviewOptions,
} from "@openrin/web-host/client/prose-preview";
import { onBeforeUnmount, type Ref } from "vue";

interface ProsePreviewModule {
  enhanceProseContainer?: typeof EnhanceProseContainerFn;
}

let loaderPromise: Promise<typeof EnhanceProseContainerFn | null> | null = null;

function resolveProsePreviewUrl(): string {
  if (typeof document === "undefined") return "";
  const meta = document.querySelector<HTMLMetaElement>('meta[name="rin-prose-preview"]');
  const configured = meta?.content?.trim();
  if (configured) return configured;
  if (import.meta.env.DEV) return "/admin/prose-preview.ts";
  return "";
}

function loadEnhanceProseContainer(): Promise<typeof EnhanceProseContainerFn | null> {
  if (!loaderPromise) {
    const url = resolveProsePreviewUrl();
    if (!url) return Promise.resolve(null);
    loaderPromise = (import(/* @vite-ignore */ url) as Promise<ProsePreviewModule>)
      .then((mod) =>
        typeof mod.enhanceProseContainer === "function" ? mod.enhanceProseContainer : null,
      )
      .catch(() => {
        loaderPromise = null;
        return null;
      });
  }
  return loaderPromise;
}

function isDetached(el: Element): boolean {
  return el.isConnected === false;
}

/**
 * Loads the shared web-client prose-preview module at runtime via
 * `<meta name="rin-prose-preview">` so Admin SPA never bundles a duplicate
 * copy of Shiki, Mermaid, ELK, or KaTeX.
 */
export async function enhanceProseContainer(
  root: HTMLElement,
  options: ProsePreviewOptions = {},
): Promise<void> {
  if (options.isStale?.() || isDetached(root)) return;
  const enhance = await loadEnhanceProseContainer();
  if (!enhance || options.isStale?.() || isDetached(root)) return;
  await enhance(root, options);
}

export interface UseProsePreviewOptions {
  /** Optional predicate to skip enhancement (e.g. when preview pane is hidden). */
  isEnabled?: () => boolean;
}

/**
 * Race-safe Vue helper that enhances dynamically rendered prose elements
 * (KaTeX math, Mermaid diagrams, Shiki code blocks, BlurHash, image dimensions,
 * and shared lightbox) inside a container element.
 */
export function useProsePreview(
  containerRef: Ref<HTMLElement | null>,
  options: UseProsePreviewOptions = {},
) {
  let seq = 0;

  function run(): Promise<void> {
    seq += 1;
    const current = seq;
    const el = containerRef.value;
    if (!el || (options.isEnabled && !options.isEnabled())) return Promise.resolve();
    return enhanceProseContainer(el, {
      isStale: () =>
        current !== seq ||
        el.isConnected === false ||
        Boolean(options.isEnabled && !options.isEnabled()),
    });
  }

  onBeforeUnmount(() => {
    seq += 1;
  });

  return { run };
}

export function handlePreviewImageError(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLImageElement)) return;
  const orig = target.dataset.rinOriginalSrc;
  if (!orig || target.dataset.rinFellBack === "1") return;
  target.dataset.rinFellBack = "1";
  target.removeAttribute("srcset");
  target.removeAttribute("sizes");
  target.src = orig;
}
