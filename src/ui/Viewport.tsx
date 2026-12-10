import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { projectEnd, setAspect, setKeyframes, updateClip } from "../engine/edit";
import { transformAt } from "../text/anim";
import type { AspectPreset, Clip, Transform } from "../engine/model";
import { framesToTimecode } from "../engine/time";
import { goTo, stepFrames } from "../state/actions";
import { togglePlay } from "../state/playback";
import { editor, useEditor } from "../state/store";
import { IconButton, Select, cx } from "./kit";
import { ILoop, IPause, IPlay, IStepBack, IStepFwd, IToEnd, IToStart } from "./icons";
import { onMediaFrame } from "../media/engine";
import { mediaUrl, native, renderTextFrame } from "../ipc";
import { textMetrics } from "../text/metrics";
import { onImageLoaded } from "../media/images";
import { drawOverlay, drawStage, handles, type StageBox } from "./stage";

type ViewZoom = "fit" | 0.5 | 1;
type AssMode = "off" | "ab" | "diff";

/** Export-render overlay: the libass output for the current frame, fetched while paused. */
function useLibassFrame(mode: AssMode) {
  const [src, setSrc] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (mode === "off" || !native) {
      setSrc(null);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let seq = 0;
    const run = () => {
      clearTimeout(timer);
      const s = editor();
      if (s.playing) return setSrc(null);
      timer = setTimeout(async () => {
        const id = ++seq;
        setBusy(true);
        try {
          const p = editor().project;
          const path = await renderTextFrame(p, await textMetrics(p), editor().playhead);
          if (id === seq) {
            setSrc(`${mediaUrl(path)}?v=${Date.now()}`);
            setError(null);
          }
        } catch (e) {
          if (id === seq) setError(String(e));
        } finally {
          if (id === seq) setBusy(false);
        }
      }, 140);
    };
    run();
    const unsub = useEditor.subscribe((s, p) => {
      if (s.playhead !== p.playhead || s.project !== p.project || s.playing !== p.playing) run();
    });
    return () => {
      clearTimeout(timer);
      unsub();
    };
  }, [mode]);
  return { src, busy, error };
}

function Stage({ zoom, assMode }: { zoom: ViewZoom; assMode: AssMode }) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const boxes = useRef<StageBox[]>([]);
  const guides = useRef({ v: false, h: false });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const aspect = useEditor((s) => s.project.settings.width / s.project.settings.height);
  const projectW = useEditor((s) => s.project.settings.width);
  const libass = useLibassFrame(assMode);

  useLayoutEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => {
      const pad = 24;
      const aw = el.clientWidth - pad * 2;
      const ah = el.clientHeight - pad * 2;
      let w = Math.min(aw, ah * aspect);
      if (zoom !== "fit") w = projectW * zoom;
      setSize({ w: Math.max(1, Math.floor(w)), h: Math.max(1, Math.floor(w / aspect)) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [aspect, zoom, projectW]);

  useEffect(() => {
    const cv = canvas.current!;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(size.w * dpr);
    cv.height = Math.round(size.h * dpr);
    const ctx = cv.getContext("2d", { alpha: false })!;
    let queued = 0;
    const draw = () => {
      queued = 0;
      const s = editor();
      boxes.current = drawStage(ctx, s.project, s.playhead, cv.width, cv.height, s);
      drawOverlay(ctx, boxes.current, s.selection, dpr, guides.current, cv.width, cv.height);
    };
    const schedule = () => {
      if (!queued) queued = requestAnimationFrame(draw);
    };
    draw();
    const unsub = useEditor.subscribe((s, p) => {
      if (s.project !== p.project || s.playhead !== p.playhead || s.selection !== p.selection || s.jobs !== p.jobs || s.missing !== p.missing) schedule();
    });
    void document.fonts.ready.then(schedule);
    document.fonts.addEventListener("loadingdone", schedule);
    const offFrame = onMediaFrame(schedule);
    const offImg = onImageLoaded(schedule);
    return () => {
      offFrame();
      offImg();
      document.fonts.removeEventListener("loadingdone", schedule);
      unsub();
      cancelAnimationFrame(queued);
    };
  }, [size]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const cv = canvas.current!;
    const dpr = window.devicePixelRatio || 1;
    const r = cv.getBoundingClientRect();
    const px = (e.clientX - r.left) * dpr;
    const py = (e.clientY - r.top) * dpr;
    const s = editor();
    const hs = 8 * dpr;

    let mode: "move" | "scale" | null = null;
    let hit: StageBox | undefined;
    for (const b of [...boxes.current].reverse()) {
      if (s.selection.includes(b.clipId) && handles(b).some(([hx, hy]) => Math.abs(px - hx) < hs && Math.abs(py - hy) < hs)) {
        hit = b;
        mode = "scale";
        break;
      }
      if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) {
        hit = b;
        mode = "move";
        break;
      }
    }
    if (!hit || !mode) {
      s.select([]);
      return;
    }
    const clip = s.project.clips[hit.clipId] as Clip;
    if (s.project.tracks.find((t) => t.id === clip.trackId)?.locked) return;
    s.select([clip.id]);
    s.set({ playing: false });
    s.beginGesture();
    cv.setPointerCapture(e.pointerId);
    const t0: Transform = clip.type === "text" ? transformAt(clip.transform, clip.keyframes, Math.max(0, s.playhead - clip.start)) : clip.transform;
    const d0 = Math.hypot(px - hit.ax, py - hit.ay) || 1;
    const W = cv.width;
    const H = cv.height;

    const move = (ev: PointerEvent) => {
      const qx = (ev.clientX - r.left) * dpr;
      const qy = (ev.clientY - r.top) * dpr;
      let next: Transform;
      if (mode === "move") {
        let nx = t0.x + (qx - px) / W;
        let ny = t0.y + (qy - py) / H;
        const tol = 6 * dpr;
        guides.current = { v: Math.abs(nx * W - W / 2) < tol, h: Math.abs(ny * H - H / 2) < tol };
        if (guides.current.v) nx = 0.5;
        if (guides.current.h) ny = 0.5;
        next = { ...t0, x: nx, y: ny };
      } else {
        const ratio = Math.hypot(qx - hit!.ax, qy - hit!.ay) / d0;
        next = { ...t0, scale: Math.max(0.05, Math.min(10, Number((t0.scale * ratio).toFixed(3)))) };
      }
      const local = editor().playhead - clip.start;
      const keyedProps = clip.type === "text" ? clip.keyframes.map((k) => k.property) : [];
      const keyed = mode === "move" ? keyedProps.includes("x") || keyedProps.includes("y") : keyedProps.includes("scale");
      editor().previewGesture((base) =>
        keyed && local >= 0 && local < clip.duration
          ? setKeyframes(base, clip.id, local, mode === "move" ? { x: next.x, y: next.y } : { scale: next.scale }, false)
          : updateClip(base, clip.id, { transform: next }, mode === "move" ? "Move on Canvas" : "Scale on Canvas"),
      );
    };
    const up = () => {
      guides.current = { v: false, h: false };
      editor().endGesture(true);
      cv.removeEventListener("pointermove", move);
      cv.removeEventListener("pointerup", up);
      cv.removeEventListener("pointercancel", up);
    };
    cv.addEventListener("pointermove", move);
    cv.addEventListener("pointerup", up);
    cv.addEventListener("pointercancel", up);
  };

  return (
    <div ref={wrap} className={cx("relative grid min-h-0 flex-1 place-items-center bg-void", zoom === "fit" ? "overflow-hidden" : "overflow-auto")}>
      <div className="relative" style={{ width: size.w, height: size.h }}>
        <canvas ref={canvas} onPointerDown={onPointerDown} style={{ width: size.w, height: size.h }} className="outline outline-line" />
        {libass.src && (
          <img
            src={libass.src}
            alt=""
            draggable={false}
            className="pointer-events-none absolute inset-0 h-full w-full"
            style={{ mixBlendMode: assMode === "diff" ? "difference" : "normal" }}
          />
        )}
        {assMode !== "off" && (
          <span className="absolute top-2 left-2 bg-void/90 px-1.5 py-0.5 font-mono text-[10px] text-fg-2">
            {libass.error ? `libass error: ${libass.error}` : `${assMode === "diff" ? "Diff · canvas − libass" : "libass · export render"}${libass.busy ? " …" : ""}`}
          </span>
        )}
      </div>
    </div>
  );
}

function Timecode() {
  const tc = useEditor((s) => framesToTimecode(s.playhead, s.project.settings.fps));
  const dur = useEditor((s) => framesToTimecode(projectEnd(s.project), s.project.settings.fps));
  return (
    <div className="flex items-baseline gap-2">
      <span className="tnum text-base font-medium text-fg">{tc}</span>
      <span className="tnum text-[11px] text-fg-4">/ {dur}</span>
    </div>
  );
}

function Rate() {
  const rate = useEditor((s) => (s.playing ? s.rate : 0));
  if (rate === 0 || rate === 1) return <span className="tnum w-10 text-[11px] text-fg-4" />;
  return <span className="tnum w-10 text-[11px] text-accent">{rate > 0 ? `${rate}×` : `◀${-rate}×`}</span>;
}

export function Viewport() {
  const [zoom, setZoom] = useState<ViewZoom>("fit");
  const [assMode, setAssMode] = useState<AssMode>("off");
  const playing = useEditor((s) => s.playing);
  const loop = useEditor((s) => s.loop);
  const aspect = useEditor((s) => s.project.settings.aspect);
  const res = useEditor((s) => `${s.project.settings.width}×${s.project.settings.height}`);
  const fps = useEditor((s) => (s.project.settings.fps.num / s.project.settings.fps.den).toFixed(s.project.settings.fps.den === 1 ? 0 : 2));

  return (
    <main className="flex min-w-0 flex-col bg-void">
      <div className="flex h-7 shrink-0 items-center justify-between border-b border-line px-3">
        <span className="label-sm">Program</span>
        <div className="flex items-center gap-3">
          {native && (
            <div className="flex items-center gap-1" title="Compare the preview against libass, which renders text in the export">
              {(["off", "ab", "diff"] as AssMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setAssMode(m)}
                  className={cx("h-5 rounded-xs px-1.5 font-mono text-[10px]", assMode === m ? "bg-raised text-fg" : "text-fg-4 hover:text-fg-2")}
                >
                  {m === "off" ? "Preview" : m === "ab" ? "libass" : "Diff"}
                </button>
              ))}
            </div>
          )}
          <span className="tnum text-[10px] text-fg-3">
            {res} · {fps} fps
          </span>
        </div>
      </div>
      <Stage zoom={zoom} assMode={assMode} />
      <div className="grid h-10 shrink-0 grid-cols-[1fr_auto_1fr] items-center border-t border-line bg-panel px-3">
        <Timecode />
        <div className="flex items-center gap-0.5">
          <IconButton title="Go to start (Home)" onClick={() => goTo("start")}>
            <IToStart />
          </IconButton>
          <IconButton title="Previous frame (←)" onClick={() => stepFrames(-1)}>
            <IStepBack />
          </IconButton>
          <button
            type="button"
            title="Play / Pause (Space)"
            onClick={togglePlay}
            className={cx("mx-1 grid h-7 w-9 place-items-center rounded-xs border", playing ? "border-accent bg-accent text-white" : "border-line-strong text-fg hover:border-fg-3")}
          >
            {playing ? <IPause /> : <IPlay />}
          </button>
          <IconButton title="Next frame (→)" onClick={() => stepFrames(1)}>
            <IStepFwd />
          </IconButton>
          <IconButton title="Go to end (End)" onClick={() => goTo("end")}>
            <IToEnd />
          </IconButton>
          <IconButton title="Loop" active={loop} onClick={() => editor().set({ loop: !loop })} className={loop ? "text-accent" : undefined}>
            <ILoop />
          </IconButton>
          <Rate />
        </div>
        <div className="flex items-center justify-end gap-1.5">
          <div className="grid grid-cols-2 rounded-xs border border-line p-0.5">
            {(["16:9", "9:16"] as AspectPreset[]).map((a) => (
              <button
                key={a}
                type="button"
                onClick={() => editor().dispatch(setAspect(editor().project, a))}
                className={cx("tnum h-5 rounded-xs px-1.5 text-[10px]", aspect === a ? "bg-raised text-fg" : "text-fg-3 hover:text-fg-2")}
              >
                {a}
              </button>
            ))}
          </div>
          <div className="w-[72px]">
            <Select<string>
              value={String(zoom)}
              onChange={(v) => setZoom(v === "fit" ? "fit" : (Number(v) as 0.5 | 1))}
              options={[
                { value: "fit", label: "Fit" },
                { value: "0.5", label: "50%" },
                { value: "1", label: "100%" },
              ]}
            />
          </div>
        </div>
      </div>
    </main>
  );
}
