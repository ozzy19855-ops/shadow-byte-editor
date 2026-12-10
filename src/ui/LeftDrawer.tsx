import type { TextPresetId } from "../engine/model";
import { addText } from "../state/actions";
import { addTransitionNear, updateClip } from "../engine/edit";
import { NEUTRAL_EFFECTS } from "../engine/factory";
import type { ClipEffects, MediaClip, TransitionKind } from "../engine/model";
import { editor } from "../state/store";
import { useEditor, type LeftTab } from "../state/store";
import { TEXT_PRESETS } from "../text/presets";
import { Kbd, cx } from "./kit";
import { useState } from "react";
import { MediaTab } from "./MediaBin";
import { PresetPreview } from "./PresetPreview";
import { SafeAudioTab } from "./SafeAudio";

const TABS: { id: LeftTab; label: string }[] = [
  { id: "media", label: "Media" },
  { id: "audio", label: "Safe Audio" },
  { id: "text", label: "Text" },
  { id: "effects", label: "Effects" },
];

export function LeftDrawer() {
  const tab = useEditor((s) => s.leftTab);
  const set = useEditor((s) => s.set);
  return (
    <aside className="flex min-h-0 flex-col border-r border-line bg-panel">
      <nav className="grid h-9 shrink-0 grid-cols-4 border-b border-line">
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => set({ leftTab: id })}
            className={cx(
              "relative flex items-center justify-center gap-1.5 text-xs font-medium transition-colors duration-75",
              tab === id ? "text-fg" : "text-fg-3 hover:text-fg-2",
            )}
          >
            <span className="truncate">{label}</span>
            {tab === id && <span className="absolute inset-x-2 bottom-[-1px] h-px bg-accent" />}
          </button>
        ))}
      </nav>
      <div className={cx("min-h-0 flex-1", tab !== "audio" && "overflow-y-auto")}>
        {tab === "media" && <MediaTab />}
        {tab === "audio" && <SafeAudioTab />}
        {tab === "text" && <TextTab />}
        {tab === "effects" && <EffectsTab />}
      </div>
    </aside>
  );
}

function PresetTile({ id, label }: { id: TextPresetId; label: string }) {
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      onClick={() => addText(id)}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      title={`Add “${label}” at playhead`}
      className="group flex flex-col overflow-hidden rounded-sm border border-line bg-raised text-left transition-colors duration-75 hover:border-line-strong"
    >
      <div className="relative overflow-hidden bg-void">
        <PresetPreview preset={id} hover={hover} />
        <span className="absolute top-1 right-1 font-mono text-[10px] text-fg-4 opacity-0 group-hover:opacity-100">Add</span>
      </div>
      <span className="truncate border-t border-line px-1.5 py-1 text-[11px] text-fg-2 group-hover:text-fg">{label}</span>
    </button>
  );
}

function TextTab() {
  return (
    <div className="flex flex-col gap-3 p-3">
      <span className="label-sm">Kinetic presets</span>
      <div className="grid grid-cols-2 gap-2">
        {TEXT_PRESETS.map((p) => (
          <PresetTile key={p.id} id={p.id} label={p.label} />
        ))}
      </div>
      <p className="text-[11px] leading-5 text-fg-3">Hover to preview, click to drop at the playhead. Quick title <Kbd keys={["T"]} /></p>
    </div>
  );
}

const LOOKS: { name: string; hint: string; fx: ClipEffects | undefined }[] = [
  { name: "Natural", hint: "Reset grade", fx: undefined },
  { name: "Punchy", hint: "+contrast +sat", fx: { ...NEUTRAL_EFFECTS, exposure: 0.1, contrast: 1.15, saturation: 1.25 } },
  { name: "Bright", hint: "+⅓ stop", fx: { ...NEUTRAL_EFFECTS, exposure: 0.35, contrast: 1.05 } },
  { name: "Soft", hint: "low contrast", fx: { ...NEUTRAL_EFFECTS, contrast: 0.88, saturation: 0.9 } },
  { name: "Cinematic", hint: "muted + vignette", fx: { ...NEUTRAL_EFFECTS, contrast: 1.1, saturation: 0.85, vignette: 0.35 } },
  { name: "Mono", hint: "black & white", fx: { ...NEUTRAL_EFFECTS, contrast: 1.12, saturation: 0 } },
];

const QUICK_TRANSITIONS: { name: string; kind: TransitionKind }[] = [
  { name: "Crossfade", kind: "crossfade" },
  { name: "Dip to black", kind: "dipBlack" },
  { name: "Dip to white", kind: "dipWhite" },
];

function visualSelection() {
  const s = editor();
  return s.selection.filter((id) => {
    const c = s.project.clips[id];
    return c?.type === "media" && s.project.assets[c.assetId]?.kind !== "audio" && s.project.tracks.find((t) => t.id === c.trackId)?.kind === "video";
  });
}

function EffectsTab() {
  const count = useEditor((s) => s.selection.filter((id) => s.project.clips[id]?.type === "media").length);
  const applyLook = (fx: ClipEffects | undefined) => {
    const ids = visualSelection();
    if (!ids.length) return editor().notify("Select video or image clips first");
    for (const id of ids) editor().dispatch(updateClip<MediaClip>(editor().project, id, { effects: fx }, "Look"));
  };
  const addTransition = (kind: TransitionKind) => {
    const s = editor();
    const fps = s.project.settings.fps.num / s.project.settings.fps.den;
    const cmd = addTransitionNear(s.project, s.playhead, visualSelection(), { kind, duration: Math.round(fps / 2) }, Math.round(fps));
    if (!cmd) return s.notify("No cut within 1 s of the playhead");
    s.dispatch(cmd);
  };
  return (
    <div className="flex flex-col gap-4 p-3">
      <div>
        <span className="label-sm mb-2 block">Looks · {count ? `${count} selected` : "select clips"}</span>
        <div className="grid grid-cols-2 gap-1.5">
          {LOOKS.map((l) => (
            <button key={l.name} type="button" onClick={() => applyLook(l.fx)} className="flex flex-col items-start rounded-sm border border-line bg-raised px-2.5 py-2 text-left hover:border-line-strong">
              <span className="text-xs text-fg">{l.name}</span>
              <span className="font-mono text-[10px] text-fg-4">{l.hint}</span>
            </button>
          ))}
        </div>
      </div>
      <div>
        <span className="label-sm mb-2 flex items-center justify-between">Transitions <Kbd keys={["Ctrl", "T"]} /></span>
        <div className="flex flex-col gap-1.5">
          {QUICK_TRANSITIONS.map((t) => (
            <button key={t.kind} type="button" onClick={() => addTransition(t.kind)} className="flex h-8 items-center justify-between rounded-sm border border-line bg-raised px-2.5 hover:border-line-strong">
              <span className="text-xs text-fg">{t.name}</span>
              <span className="font-mono text-[10px] text-fg-4">0.5 s</span>
            </button>
          ))}
        </div>
        <p className="mt-2 text-[11px] leading-snug text-fg-4">Applies to selected clips, or to the cut nearest the playhead. Fine-tune in the Inspector.</p>
      </div>
      <p className="text-[11px] leading-snug text-fg-4">Exposure, contrast, saturation, vignette, crop, speed and opacity are in the Inspector for any selected clip.</p>
    </div>
  );
}
