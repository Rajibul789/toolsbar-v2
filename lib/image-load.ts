/**
 * lib/image-load.ts
 *
 * Image loading that ALWAYS settles.
 *
 * A bare `new Promise((resolve) => { img.onload = ...; img.src = ... })` never
 * resolves when the file is corrupt, truncated or not an image at all, because
 * the browser fires `onerror` and nothing is listening. Any UI awaiting it is
 * then stuck in its "processing" state forever. This helper rejects with a typed
 * ImageLoadError on a decode failure, on an image with no pixels, and on timeout,
 * and always detaches its handlers.
 *
 * DOM-free by design: it only needs the few members of HTMLImageElement listed
 * in ImageLike, which keeps it testable in Node with a fake.
 */

/** The slice of HTMLImageElement the loader relies on. */
export interface ImageLike {
  onload: ((ev: Event) => unknown) | null;
  onerror: ((ev: Event | string) => unknown) | null;
  src: string;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
}

export type ImageLoadFailure = "decode" | "empty" | "timeout";

/** A problem with ONE image file (as opposed to a problem with the environment). */
export class ImageLoadError extends Error {
  readonly reason: ImageLoadFailure;
  constructor(reason: ImageLoadFailure, message: string) {
    super(message);
    this.name = "ImageLoadError";
    this.reason = reason;
  }
}

/** Longest we wait for one image to decode. */
export const IMAGE_LOAD_TIMEOUT_MS = 30_000;

/**
 * Loads `src` into a fresh image created by `create` and resolves with it once
 * decoded. Rejects with ImageLoadError if the image cannot be decoded, decodes
 * to zero pixels, or has not finished within `timeoutMs`.
 */
export function loadImageElement<T extends ImageLike>(
  src: string,
  create: () => T,
  timeoutMs: number = IMAGE_LOAD_TIMEOUT_MS
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const img = create();
    let settled = false;

    const timer = setTimeout(() => {
      settle(() => reject(new ImageLoadError("timeout", `Image did not finish loading within ${timeoutMs} ms`)));
    }, timeoutMs);

    function settle(action: () => void): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      action();
    }

    img.onload = () =>
      settle(() => {
        if (img.naturalWidth > 0 && img.naturalHeight > 0) resolve(img);
        else reject(new ImageLoadError("empty", "Image decoded to zero pixels"));
      });
    img.onerror = () => settle(() => reject(new ImageLoadError("decode", "Image could not be decoded")));
    img.src = src;
  });
}

/**
 * One clear message for any number of unreadable files, naming them (up to
 * `maxNames`) so the user knows exactly what to remove.
 */
export function describeUnreadableImages(names: readonly string[], maxNames = 3): string {
  if (names.length === 0) return "";
  if (names.length === 1) {
    return `“${names[0]}” couldn’t be read — it may be corrupted or not a supported image. Remove it and try again.`;
  }
  const shown = names.slice(0, maxNames).join(", ");
  const more = names.length > maxNames ? ` and ${names.length - maxNames} more` : "";
  return `${names.length} images couldn’t be read: ${shown}${more}. Remove them and try again.`;
}