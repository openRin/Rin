import {
  type ImageDisplaySize,
  type MediaVariantDTO,
  resolveImageSource,
} from "@openrin/contracts/lite";

export type UiImageResolver = (
  src: string,
  options: { size: ImageDisplaySize; variants?: readonly MediaVariantDTO[] },
) => { src: string; originalSrc: string; srcset?: string };

let customResolver: UiImageResolver | null = null;

export function configureImageResolver(resolver: UiImageResolver | null): void {
  customResolver = resolver;
}

export function resolveUiImageSource(
  src: string,
  options: { size: ImageDisplaySize; variants?: readonly MediaVariantDTO[] },
): { src: string; originalSrc: string; srcset?: string } {
  return (customResolver ?? resolveImageSource)(src, options);
}
