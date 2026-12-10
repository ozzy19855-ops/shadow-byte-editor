import { mediaUrl } from "../ipc";

const cache = new Map<string, HTMLImageElement>();
const listeners = new Set<() => void>();

export const onImageLoaded = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** Decoded image for a file path, or null until it has loaded. */
export function imageFor(path: string | undefined): HTMLImageElement | null {
  if (!path) return null;
  let img = cache.get(path);
  if (!img) {
    img = new Image();
    img.decoding = "async";
    img.onload = () => listeners.forEach((f) => f());
    img.src = mediaUrl(path);
    cache.set(path, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}
