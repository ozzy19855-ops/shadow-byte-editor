import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { STILL_SECONDS, moveClips, splitClip, trimClip, updateTrack } from "../../engine/edit";
import { secondsToFrames } from "../../engine/time";
import { onImageLoaded } from "../../media/images";
import { onPeaksLoaded } from "../../media/waveforms";
import { setDropResolver, type DropSpec } from "./dropZone";
import { clipEnd, type Clip, type Track } from "../../engine/model";
import { snap, snapPoints } from "../../engine/snap";
import { deleteSelection, splitAtPlayhead, zoomTo, zoomToFit } from "../../state/actions";
import { editor, MAX_PX_PER_FRAME, MIN_PX_PER_FRAME, useEditor } from "../../state/store";
import { Flag, IconButton, cx } from "../kit";
import { IBlade, ICursor, IFilm, IFit, IMagnet, IRipple, ISplit, IWave } from "../icons";
import { RULER_H, clipAt, drawTimeline, frameToX, rowAt, xToFrame, type View } from "./draw";

const HEADER_W = 148;
const SNAP_PX = 8;
const EDGE_PX = 6;
const DRAG_PX = 3;

const zoomToSlider = (ppf: number) => (Math.log(ppf / MIN_PX_PER_FRAME) / Math.log(MAX_PX_PER_FRAME / MIN_PX_PER_FRAME)) * 1000;
const sliderToZoom = (v: number) => MIN_PX_PER_FRAME * Math.pow(MAX_PX_PER_FRAME / MIN_PX_PER_FRAME, v / 1000);

function Toolbar({ laneWidth }: { laneWidth: number }) {
  const tool = useEditor((s) => s.tool);
  const snapping = useEditor((s) => s.snapping);
  const ppf = useEditor((s) => s.pxPerFrame);
  const hasSel = useEditor((s) => s.selection.length > 0);
  const set = useEditor((s) => s.set);
  return (
    <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line bg-panel px-2">
      <IconButton title="Select (V)" active={tool === "select"} onClick={() => set({ tool: "select" })}>
        <ICursor />
      </IconButton>
      <IconButton title="Blade (B)" active={tool === "blade"} onClick={() => set({ tool: "blade" })}>
        <IBlade />
      </IconButton>
      <span className="mx-1 h-4 w-px bg-line" />
      <IconButton title="Snapping (S)" active={snapping} className={snapping ? "text-accent" : undefined} onClick={() => set({ snapping: !snapping })}>
        <IMagnet />
      </IconButton>
      <IconButton title="Split at playhead (C / Ctrl+B)" onClick={splitAtPlayhead}>
        <ISplit />
      </IconButton>
      <IconButton title="Ripple delete (Backspace)" disabled={!hasSel} onClick={() => deleteSelection(true)}>
        <IRipple />
      </IconButton>
      <div className="ml-auto flex items-center gap-2">
        <span className="font-mono text-[10px] text-fg-4">{tool === "blade" ? "Blade" : "Select"}</span>
        <span className="h-4 w-px bg-line" />
        <IconButton title="Zoom to fit (Shift+Z)" onClick={() => zoomToFit(laneWidth)}>
          <IFit />
        </IconButton>
        <input
          type="range"
          min={0}
          max={1000}
          value={zoomToSlider(ppf)}
          onChange={(e) => zoomTo(sliderToZoom(Number(e.target.value)))}
          className="range-hairline w-36"
          title="Zoom (Ctrl + Scroll)"
        />
      </div>
    </div>
  );
}

function TrackHeader({ track, height }: { track: Track; height: number }) {
  const selected = useEditor((s) => s.selectedTrackId === track.id);
  const set = (patch: Partial<Track>) => editor().dispatch(updateTrack(editor().project, track.id, patch));
  const Icon = track.kind === "video" ? IFilm : IWave;
  return (
    <div
      style={{ height }}
      onPointerDown={() => editor().set({ selectedTrackId: track.id, selection: [] })}
      className={cx("relative flex items-center gap-2 border-b border-line pr-2 pl-3", selected ? "bg-raised" : "bg-panel", track.kind === "audio" && track.name === "A1" && "border-t border-t-line-strong")}
    >
      {selected && <span className="absolute inset-y-0 left-0 w-[2px] bg-accent" />}
      <Icon size={12} className="text-fg-4" />
      <span className="font-mono text-[11px] font-medium text-fg">{track.name}</span>
      <div className="ml-auto flex gap-1" onPointerDown={(e) => e.stopPropagation()}>
        <Flag tone="gold" on={track.muted} title={track.kind === "video" ? "Hide track" : "Mute"} onClick={() => set({ muted: !track.muted })}>
          M
        </Flag>
        <Flag tone="solo" on={track.solo} title="Solo" onClick={() => set({ solo: !track.solo })}>
          S
        </Flag>
        <Flag tone="neutral" on={track.locked} title="Lock" onClick={() => set({ locked: !track.locked })}>
          L
        </Flag>
      </div>
    </div>
  );
}

type Drag =
  | { kind: "scrub" }
  | { kind: "move"; x0: number; row0: number; ids: string[]; started: boolean }
  | { kind: "trim"; x0: number; id: string; edge: "start" | "end"; edgeFrame: number; started: boolean };

export function Timeline() {
  const body = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const hover = useRef<{ frame: number | null; row: number | null }>({ frame: null, row: null });
  const drag = useRef<Drag | null>(null);
  const drop = useRef<View["drop"]>(null);
  const redraw = useRef<() => void>(() => undefined);
  const [dims, setDims] = useState({ w: 0, h: 0 });
  const tracks = useEditor((s) => s.project.tracks);
  const rowH = Math.max(30, Math.min(64, Math.floor((dims.h - RULER_H) / Math.max(1, tracks.length))));

  useLayoutEffect(() => {
    const el = body.current!;
    const ro = new ResizeObserver(() => setDims({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Imperative render loop: React never re-renders on playhead ticks.
  useEffect(() => {
    const cv = canvas.current!;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(dims.w * dpr);
    cv.height = Math.round(dims.h * dpr);
    const ctx = cv.getContext("2d", { alpha: false })!;
    let queued = 0;
    const draw = () => {
      queued = 0;
      const v: View = { w: dims.w, h: dims.h, dpr, rowH, hoverFrame: hover.current.frame, hoverRow: hover.current.row, drop: drop.current };
      drawTimeline(ctx, editor(), v);
    };
    redraw.current = () => {
      if (!queued) queued = requestAnimationFrame(draw);
    };
    draw();
    const unsub = useEditor.subscribe((s, p) => {
      if (s.playing && s.playhead !== p.playhead) {
        const x = frameToX(s.playhead, s);
        if (x > dims.w - 40 || x < 0) s.set({ scrollX: Math.max(0, s.playhead * s.pxPerFrame - 40) });
      }
      redraw.current();
    });
    void document.fonts.ready.then(() => redraw.current());
    const offPeaks = onPeaksLoaded(() => redraw.current());
    const offImg = onImageLoaded(() => redraw.current());
    return () => {
      offPeaks();
      offImg();
      unsub();
      cancelAnimationFrame(queued);
    };
  }, [dims, rowH]);

  useEffect(() => {
    const cv = canvas.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const s = editor();
      if (e.ctrlKey || e.metaKey) zoomTo(s.pxPerFrame * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
      else s.set({ scrollX: Math.max(0, s.scrollX + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY)) });
    };
    cv.addEventListener("wheel", onWheel, { passive: false });
    const onKey = (e: KeyboardEvent) => {
      if (e.shiftKey && e.key.toLowerCase() === "z" && !(e.ctrlKey || e.metaKey) && !(e.target instanceof HTMLInputElement)) zoomToFit(cv.clientWidth);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      cv.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  // Media bin drops: map a screen point to a compatible track and a snapped start frame.
  useEffect(() => {
    const resolve = (spec: DropSpec, clientX: number, clientY: number) => {
      const cv = canvas.current;
      const s = editor();
      if (!cv) return null;
      const r = cv.getBoundingClientRect();
      const x = clientX - r.left;
      const y = clientY - r.top;
      if (x < 0 || y < 0 || x > r.width || y > r.height) return null;
      const row = rowAt(Math.max(y, RULER_H), rowH, s.project.tracks.length);
      const track = row === null ? undefined : s.project.tracks[row];
      if (!track || track.locked || (spec.kind === "audio") !== (track.kind === "audio")) return null;
      const sec = spec.kind === "image" || spec.durationSec <= 0 ? STILL_SECONDS : spec.durationSec;
      const duration = Math.max(1, secondsToFrames(sec, s.project.settings.fps));
      let start = Math.max(0, Math.round(xToFrame(x, s)));
      if (s.snapping) {
        const hit = snap([start, start + duration], snapPoints(s.project, new Set(), s.playhead), SNAP_PX / s.pxPerFrame);
        if (hit) start = Math.max(0, start + hit.delta);
      }
      return { trackId: track.id, start, row: row!, duration };
    };
    setDropResolver(resolve);
    const unsub = useEditor.subscribe((s, p) => {
      if (s.binDrag === p.binDrag) return;
      const hit = s.binDrag ? resolve(s.binDrag, s.binDrag.x, s.binDrag.y) : null;
      drop.current = hit ? { row: hit.row, start: hit.start, duration: hit.duration } : null;
      redraw.current();
    });
    return () => {
      setDropResolver(null);
      unsub();
    };
  }, [rowH]);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const snapThreshold = () => SNAP_PX / editor().pxPerFrame;

  const scrubTo = (x: number, useSnap: boolean) => {
    const s = editor();
    let f = Math.max(0, Math.round(xToFrame(x, s)));
    if (useSnap && s.snapping) {
      const hit = snap([f], snapPoints(s.project, new Set(), null), snapThreshold());
      if (hit) f = hit.point;
    }
    s.setPlayhead(f);
  };

  const edgeUnder = (c: Clip, x: number): "start" | "end" | null => {
    const s = editor();
    const x0 = frameToX(c.start, s);
    const x1 = frameToX(clipEnd(c), s);
    const zone = Math.min(EDGE_PX, (x1 - x0) / 3);
    if (x - x0 <= zone) return "start";
    if (x1 - x <= zone) return "end";
    return null;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const { x, y } = local(e);
    const s = editor();
    canvas.current!.setPointerCapture(e.pointerId);

    if (y < RULER_H) {
      s.set({ playing: false });
      drag.current = { kind: "scrub" };
      scrubTo(x, !e.altKey);
      return;
    }
    const row = rowAt(y, rowH, s.project.tracks.length);
    const track = row === null ? undefined : s.project.tracks[row];
    const clip = clipAt(s.project, track, xToFrame(x, s));
    if (track) s.set({ selectedTrackId: track.id });

    if (!clip) {
      if (!e.shiftKey && !e.ctrlKey) s.select([]);
      return;
    }

    if (s.tool === "blade") {
      let f = Math.round(xToFrame(x, s));
      if (s.snapping && Math.abs(f - s.playhead) <= snapThreshold()) f = s.playhead;
      s.dispatch(splitClip(s.project, clip.id, f));
      return;
    }

    const toggle = e.shiftKey || e.ctrlKey || e.metaKey;
    let selection = s.selection;
    if (toggle) selection = selection.includes(clip.id) ? selection.filter((id) => id !== clip.id) : [...selection, clip.id];
    else if (!selection.includes(clip.id)) selection = [clip.id];
    s.select(selection);
    if (!selection.includes(clip.id)) return;

    const edge = selection.length === 1 ? edgeUnder(clip, x) : null;
    drag.current = edge
      ? { kind: "trim", x0: x, id: clip.id, edge, edgeFrame: edge === "start" ? clip.start : clipEnd(clip), started: false }
      : { kind: "move", x0: x, row0: row!, ids: selection, started: false };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = local(e);
    const s = editor();
    const d = drag.current;
    const cv = canvas.current!;

    if (!d) {
      const row = rowAt(y, rowH, s.project.tracks.length);
      const track = row === null ? undefined : s.project.tracks[row];
      const clip = clipAt(s.project, track, xToFrame(x, s));
      hover.current = { frame: clip ? Math.round(xToFrame(x, s)) : null, row: clip ? row : null };
      cv.style.cursor = y < RULER_H ? "text" : s.tool === "blade" ? (clip ? "crosshair" : "default") : clip && s.selection.length <= 1 && edgeUnder(clip, x) ? "col-resize" : "default";
      if (s.tool === "blade") redraw.current();
      return;
    }

    if (d.kind === "scrub") return scrubTo(x, !e.altKey);

    const useSnap = s.snapping !== e.altKey;
    if (!d.started) {
      if (Math.abs(x - d.x0) < DRAG_PX && (d.kind !== "move" || rowAt(y, rowH, s.project.tracks.length) === d.row0)) return;
      d.started = true;
      s.set({ playing: false });
      s.beginGesture();
    }
    const base = editor().gesture!.base;

    if (d.kind === "move") {
      let delta = Math.round((x - d.x0) / s.pxPerFrame);
      const rowNow = rowAt(Math.max(RULER_H, y), rowH, base.tracks.length) ?? (y < RULER_H ? 0 : base.tracks.length - 1);
      const trackDelta = rowNow - d.row0;
      let guide: number | null = null;
      if (useSnap) {
        const moving = d.ids.map((id) => base.clips[id]).filter((c): c is Clip => !!c);
        const edges = moving.flatMap((c) => [c.start + delta, clipEnd(c) + delta]);
        const hit = snap(edges, snapPoints(base, new Set(d.ids), s.playhead), snapThreshold());
        if (hit) {
          delta += hit.delta;
          guide = hit.point;
        }
      }
      s.set({ snapGuide: guide });
      s.previewGesture((b) => moveClips(b, d.ids, delta, trackDelta));
    } else {
      let target = d.edgeFrame + Math.round((x - d.x0) / s.pxPerFrame);
      let guide: number | null = null;
      if (useSnap) {
        const hit = snap([target], snapPoints(base, new Set([d.id]), s.playhead), snapThreshold());
        if (hit) {
          target = hit.point;
          guide = hit.point;
        }
      }
      s.set({ snapGuide: guide });
      s.previewGesture((b) => trimClip(b, d.id, d.edge, target));
    }
  };

  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d && d.kind !== "scrub" && d.started) editor().endGesture(true);
  };

  const onPointerLeave = () => {
    hover.current = { frame: null, row: null };
    redraw.current();
  };

  return (
    <section className="flex min-h-0 flex-col bg-panel">
      <Toolbar laneWidth={dims.w} />
      <div className="grid min-h-0 flex-1" style={{ gridTemplateColumns: `${HEADER_W}px minmax(0,1fr)` }}>
        <div className="flex flex-col border-r border-line">
          <div style={{ height: RULER_H }} className="flex shrink-0 items-center border-b border-line px-3">
            <span className="label-sm">Tracks</span>
          </div>
          {tracks.map((t) => (
            <TrackHeader key={t.id} track={t} height={rowH} />
          ))}
          <div className="flex-1 bg-void" />
        </div>
        <div ref={body} className="relative min-h-0 min-w-0 overflow-hidden">
          <canvas
            ref={canvas}
            style={{ width: dims.w, height: dims.h }}
            className="absolute inset-0 touch-none"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onPointerLeave={onPointerLeave}
          />
        </div>
      </div>
    </section>
  );
}
