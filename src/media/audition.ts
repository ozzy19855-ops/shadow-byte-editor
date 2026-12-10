import { useSyncExternalStore } from "react";

// One shared element for library previews, independent of the timeline engine.

export interface AuditionState {
  key: string | null;
  playing: boolean;
  loading: boolean;
  progress: number;
  error: boolean;
}

let state: AuditionState = { key: null, playing: false, loading: false, progress: 0, error: false };
const listeners = new Set<() => void>();
let el: HTMLAudioElement | null = null;
let raf = 0;
let hoverTimer: ReturnType<typeof setTimeout> | undefined;

function set(patch: Partial<AuditionState>) {
  state = { ...state, ...patch };
  listeners.forEach((f) => f());
}

function element(): HTMLAudioElement {
  if (el) return el;
  el = new Audio();
  el.preload = "auto";
  el.volume = 0.8;
  el.onplaying = () => set({ playing: true, loading: false });
  el.onwaiting = () => set({ loading: true });
  el.onpause = () => set({ playing: false });
  el.onended = () => set({ playing: false, progress: 0, key: null });
  el.onerror = () => set({ playing: false, loading: false, error: true });
  return el;
}

function tick() {
  if (el && state.playing && el.duration > 0) set({ progress: el.currentTime / el.duration });
  raf = requestAnimationFrame(tick);
}

export function play(key: string, url: string) {
  const a = element();
  if (state.key === key) {
    if (a.paused) void a.play().catch(() => undefined);
    else a.pause();
    return;
  }
  a.src = url;
  set({ key, loading: true, progress: 0, error: false });
  void a.play().catch(() => set({ loading: false, error: true }));
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(tick);
}

export function stop() {
  clearTimeout(hoverTimer);
  if (el) {
    el.pause();
    el.removeAttribute("src");
    el.load();
  }
  cancelAnimationFrame(raf);
  set({ key: null, playing: false, loading: false, progress: 0, error: false });
}

/** Hover preview starts after a short dwell so sweeping the list stays quiet. */
export function hoverStart(key: string, url: string) {
  clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => {
    if (state.key !== key) play(key, url);
  }, 220);
}

export function hoverEnd(key: string) {
  clearTimeout(hoverTimer);
  if (state.key === key) stop();
}

export function seekFraction(key: string, f: number) {
  if (state.key !== key || !el || !(el.duration > 0)) return;
  el.currentTime = f * el.duration;
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};

export const useAudition = () => useSyncExternalStore(subscribe, () => state);
