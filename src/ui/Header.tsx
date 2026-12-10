import { useEffect, useState } from "react";
import { renameProject } from "../engine/edit";
import { editor, useEditor } from "../state/store";
import { native } from "../ipc";
import { IconButton, cx } from "./kit";
import { IExport, IRedo, IUndo } from "./icons";

function Chip({ children, tone = "neutral", title }: { children: React.ReactNode; tone?: "neutral" | "ok" | "warn" | "accent"; title?: string }) {
  const toneCls = {
    neutral: "text-fg-2",
    ok: "text-fg-2 [&>i]:bg-ok",
    warn: "text-fg-2 [&>i]:bg-gold",
    accent: "text-fg-2 [&>i]:bg-accent",
  }[tone];
  return (
    <span title={title} className={cx("flex h-6 items-center gap-1.5 rounded-xs border border-line px-2 font-mono text-[10px] font-medium", toneCls)}>
      {tone !== "neutral" && <i className="h-1.5 w-1.5" />}
      {children}
    </span>
  );
}

function Flash() {
  const flash = useEditor((s) => s.flash);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!flash) return;
    setVisible(true);
    const t = setTimeout(() => setVisible(false), 1400);
    return () => clearTimeout(t);
  }, [flash]);
  return (
    <span className={cx("font-mono text-[10px] text-fg-2 transition-opacity duration-150", visible ? "opacity-100" : "opacity-0")}>
      {flash?.text}
    </span>
  );
}

function SaveState() {
  const dirty = useEditor((s) => s.revision !== s.savedRevision);
  const savedAt = useEditor((s) => s.savedAt);
  const time = savedAt ? new Date(savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "--:--";
  return <Chip tone={dirty ? "warn" : "ok"}>{dirty ? "Unsaved" : `Saved ${time}`}</Chip>;
}

export function Header() {
  const title = useEditor((s) => s.project.title);
  const canUndo = useEditor((s) => s.history.past.length > 0);
  const canRedo = useEditor((s) => s.history.future.length > 0);
  const encoders = useEditor((s) => s.encoders);
  const proxy = useEditor((s) => s.proxyPreview);
  const hasClips = useEditor((s) => Object.keys(s.project.clips).length > 0);
  const building = useEditor((s) => Object.values(s.jobs).filter((j) => j.proxy !== undefined).length);

  const gpuTitle = encoders
    ? encoders.ffmpegFound
      ? `ffmpeg ${encoders.ffmpegVersion ?? ""} · H.264: ${encoders.preferredH264} · HEVC: ${encoders.preferredHevc}`
      : "ffmpeg.exe was not found next to the app or on PATH"
    : "Probing encoders";

  return (
    <header className="flex items-center gap-3 border-b border-line bg-panel pr-2 pl-3">
      <div className="flex items-center gap-1.5 font-mono text-sm font-semibold">
        <span className="h-3.5 w-[3px] bg-accent" />
        <span>SBE</span>
      </div>
      <span className="h-4 w-px bg-line" />
      <input
        key={title}
        defaultValue={title}
        spellCheck={false}
        onBlur={(e) => editor().dispatch(renameProject(editor().project, e.currentTarget.value))}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className="h-6 w-56 truncate rounded-xs border border-transparent bg-transparent px-1.5 text-sm font-medium text-fg outline-none hover:border-line focus:border-accent focus:bg-void"
      />
      <div className="flex items-center gap-0.5">
        <IconButton title="Undo (Ctrl+Z)" disabled={!canUndo} onClick={() => editor().undo()}>
          <IUndo />
        </IconButton>
        <IconButton title="Redo (Ctrl+Y)" disabled={!canRedo} onClick={() => editor().redo()}>
          <IRedo />
        </IconButton>
      </div>
      <div className="flex flex-1 justify-center">
        <Flash />
      </div>
      <div className="flex items-center gap-1.5">
        <SaveState />
        <button type="button" onClick={() => editor().set({ proxyPreview: !proxy })} title="Preview from 640x360 intra-frame proxies. Exports always read the original files.">
          <Chip tone={proxy ? (building ? "warn" : "ok") : "neutral"}>
            Proxy: {proxy ? "On" : "Off"}
            {building > 0 && ` · ${building}`}
          </Chip>
        </button>
        <Chip tone={encoders?.ffmpegFound ? (encoders.badge.startsWith("CPU") ? "warn" : "ok") : encoders ? "accent" : "neutral"} title={gpuTitle}>
          GPU: {encoders ? encoders.badge : native ? "…" : "N/A"}
        </Chip>
      </div>
      <button
        type="button"
        disabled={!hasClips}
        onClick={() => editor().set({ exportOpen: true, playing: false })}
        title="Export (Ctrl+E)"
        className="flex h-7 items-center gap-1.5 rounded-xs border border-accent bg-accent px-3 text-xs font-semibold text-white hover:bg-accent-hi disabled:opacity-40"
      >
        <IExport size={13} />
        Export
      </button>
    </header>
  );
}
