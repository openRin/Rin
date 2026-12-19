export const COMPILE_TRANSLATION_TASK = "entries:compile-translation";
export const MAX_INLINE_QUEUE_HTML_BYTES = 96_000;

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

export async function computeContentHash(contentMd: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", utf8Encoder.encode(contentMd));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
