import { memo, useEffect } from "react";
import type { MediaAsset } from "../engine/model";
import { framesToTimecode, secondsToFrames } from "../engine/time";
import { MEDIA_EXTENSIONS, mediaUrl, native } from "../ipc";
import { assetInUse, importFromDialog, placeAsset, relinkAsset } from "../media/assets";
import { editor, useEditor } from "../state/store";
import { resolveDrop, specOf } from "./timeline/dropZone";
import { cx } from "./kit";
import { IFilm, IImport, IPlus, IWave } from "./icons";

const DRAG_PX = 4;

function resLabel(a: MediaAsset): string | null {
  const h = Math.min(a.probe?.width ?? 0, a.probe?.height ?? 0);
  if (!h) return null;
  if (h >= 2160) return "4K";
  if (h >= 1440) return "1440p";
  if (h >= 1080) return "1080p";
  if (h >= 720) return "720p";
  return `${h}p`;
}

const fpsLabel = (a: MediaAsset) => (a.probe?.fps ? String(Math.round((a.probe.fps.num / a.probe.fps.den) * 100) / 100) : null);

function startBinDrag(e: React.PointerEvent, asset: MediaAsset) {
  if (e.button !== 0) return;
  const x0 = e.clientX;
  const y0 = e.clientY;
  let dragging = false;
  const move = (ev: PointerEvent) => {
    if (!dragging && Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_PX) return;
    dragging = true;
    editor().set({ binDrag: { assetId: asset.id, label: asset.name, ...specOf(asset), x: ev.clientX, y: ev.clientY } });
  };
  const up = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    if (!dragging) return;
    const hit = ev.type === "pointerup" ? resolveDrop(specOf(asset), ev.clientX, ev.clientY) : null;
    editor().set({ binDrag: null });
    if (hit) placeAsset(asset.id, hit);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

const AssetTile = memo(function AssetTile({ asset, selected }: { asset: MediaAsset; selected: boolean }) {
  const fps = useEditor((s) => s.project.settings.fps);
  const proxy = useEditor((s) => s.jobs[asset.id]?.proxy);
  const analysing = useEditor((s) => !!s.jobs[asset.id]?.waveform);
  const missing = useEditor((s) => !!s.missing[asset.id]);
  useEditor((s) => s.project.clips);
  const used = assetInUse(asset.id);
  const res = resLabel(asset);
  const rate = fpsLabel(asset);
  const thumb = asset.thumbnailPath ? mediaUrl(asset.thumbnailPath) : null;
  const dur = asset.kind === "image" ? "Still" : framesToTimecode(secondsToFrames(asset.probe?.durationSec ?? 0, fps), fps).replace(/^00:/, "");

  return (
    <li
      onPointerDown={(e) => {
        editor().set({ selectedAssetId: asset.id, selection: [], selectedTrackId: null });
        startBinDrag(e, asset);
      }}
      onDoubleClick={() => placeAsset(asset.id)}
      title={asset.path}
      className={cx("group relative flex cursor-grab flex-col overflow-hidden rounded-sm border bg-raised active:cursor-grabbing", selected ? "border-accent" : "border-line hover:border-line-strong")}
    >
      <div className="relative aspect-video overflow-hidden bg-void">
        {thumb && asset.kind !== "audio" ? (
          <img src={thumb} alt="" draggable={false} className={cx("h-full w-full object-cover", missing && "opacity-30 grayscale")} />
        ) : (
          <div className="grid h-full place-items-center text-fg-4">{asset.kind === "audio" ? <IWave size={20} /> : <IFilm size={18} />}</div>
        )}
        <div className="absolute top-1 left-1 flex gap-0.5">
          {res && <span className="bg-void/85 px-1 font-mono text-[10px] leading-[14px] font-medium text-fg">{res}</span>}
          {rate && <span className="bg-void/85 px-1 font-mono text-[10px] leading-[14px] text-fg-2">{rate}</span>}
          {asset.proxyStatus === "ready" && <span className="bg-ok/90 px-1 font-mono text-[10px] leading-[14px] font-medium text-black">P</span>}
        </div>
        <span className="absolute right-1 bottom-1 bg-void/85 px-1 font-mono text-[10px] leading-[14px] text-fg-2">{dur}</span>
        {missing && (
          <span className="absolute inset-0 flex flex-col items-center justify-center gap-1">
            <span className="font-mono text-[10px] font-medium text-accent">Offline</span>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => void relinkAsset(asset.id)}
              className="rounded-xs border border-accent px-1.5 font-mono text-[10px] text-fg hover:bg-accent"
            >
              Relink…
            </button>
          </span>
        )}
        {asset.proxyStatus === "failed" && !missing && <span className="absolute inset-x-0 bottom-0 h-[2px] bg-gold" title="Proxy failed" />}
        {proxy !== undefined && (
          <span className="absolute inset-x-0 bottom-0 h-[2px] bg-line-strong">
            <span className="block h-full bg-accent transition-[width] duration-200" style={{ width: `${Math.max(2, proxy * 100)}%` }} />
          </span>
        )}
        {!used && (
          <button
            type="button"
            title="Remove from project (file stays on disk)"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => editor().removeAsset(asset.id)}
            className="absolute top-1 right-7 hidden h-5 w-5 place-items-center rounded-xs border border-line-strong bg-void font-mono text-[10px] text-fg-3 group-hover:grid hover:border-accent hover:text-fg"
          >
            ✕
          </button>
        )}
        <button
          type="button"
          title="Add at playhead"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => placeAsset(asset.id)}
          className="absolute top-1 right-1 hidden h-5 w-5 place-items-center rounded-xs border border-line-strong bg-void text-fg group-hover:grid hover:border-accent"
        >
          <IPlus size={11} />
        </button>
      </div>
      <div className="flex items-center gap-1 px-1.5 py-1">
        <span className="min-w-0 flex-1 truncate text-[11px] text-fg-2 group-hover:text-fg">{asset.name}</span>
        {analysing && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-fg-2" title="Analysing audio" />}
      </div>
    </li>
  );
});

export function MediaTab() {
  const assets = useEditor((s) => s.project.assets);
  const selected = useEditor((s) => s.selectedAssetId);
  const list = Object.values(assets).sort((a, b) => a.name.localeCompare(b.name));
  const queued = useEditor((s) => Object.values(s.jobs).filter((j) => j.proxy !== undefined).length);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "i") {
        e.preventDefault();
        void importFromDialog();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="flex items-center justify-between">
        <span className="label-sm">
          Project bin · {list.length}
          {queued > 0 && <span className="ml-1.5 text-accent">· {queued} proxy</span>}
        </span>
        <button
          type="button"
          disabled={!native}
          title={native ? "Import media (Ctrl+I)" : "Import runs in the desktop app"}
          onClick={() => void importFromDialog()}
          className="flex h-6 items-center gap-1.5 rounded-xs border border-line px-2 text-xs font-medium text-fg-2 hover:border-line-strong hover:text-fg disabled:opacity-40"
        >
          <IImport size={12} /> Import
        </button>
      </div>
      {list.length === 0 ? (
        <button
          type="button"
          disabled={!native}
          onClick={() => void importFromDialog()}
          className="grid place-items-center gap-2 border border-dashed border-line-strong px-4 py-10 text-center hover:border-fg-4"
        >
          <IFilm size={18} className="text-fg-4" />
          <span className="text-xs text-fg-2">Drop files anywhere, or click to browse</span>
          <span className="font-mono text-[10px] leading-relaxed text-fg-4">{MEDIA_EXTENSIONS.slice(0, 8).join(" ")} …</span>
        </button>
      ) : (
        <ul className="grid grid-cols-2 gap-2">
          {list.map((a) => (
            <AssetTile key={a.id} asset={a} selected={selected === a.id} />
          ))}
        </ul>
      )}
      {list.length > 0 && <p className="text-[11px] leading-5 text-fg-3">Drag to the timeline, or double-click to add at the playhead</p>}
    </div>
  );
}

export function BinDragGhost() {
  const drag = useEditor((s) => s.binDrag);
  if (!drag) return null;
  return (
    <div className="pointer-events-none fixed z-50 border border-accent bg-panel/95 px-2 py-1 font-mono text-[10px] text-fg" style={{ left: drag.x + 12, top: drag.y + 10 }}>
      {drag.label}
    </div>
  );
}
