import { clearKeyframes, detachAudio, moveClips, removeKeyframes, setClipSpeed, setFrameRate, setKeyframes, setTransition, trimClip, updateClip, updateTrack } from "../engine/edit";
import { NEUTRAL_EFFECTS } from "../engine/factory";
import { cutInto } from "../engine/transitions";
import { transformAt } from "../text/anim";
import type { ClipEffects, KeyframeProperty, TransitionKind } from "../engine/model";
import { useState } from "react";
import { openExternal } from "../ipc";
import type { AudioLicenseMeta, Clip, MediaAsset, MediaClip, Project, TextClip, TextPresetId, TextStyle, Track, Transform } from "../engine/model";
import { framesToTimecode, timecodeToFrames } from "../engine/time";
import { editor, useEditor } from "../state/store";
import { TEXT_PRESETS, presetById } from "../text/presets";
import { BUNDLED_FAMILIES, SYSTEM_FAMILIES, normalizeFamily } from "../text/fonts";
import { Flag, NumberField, Row, Section, Select, Switch, TextInput, cx } from "./kit";

const FONTS = [...BUNDLED_FAMILIES, ...SYSTEM_FAMILIES];
const WEIGHTS = [300, 400, 500, 600, 700, 800, 900];
const FRAME_RATES: [string, number, number][] = [
  ["23.976", 24000, 1001],
  ["24", 24, 1],
  ["25", 25, 1],
  ["29.97", 30000, 1001],
  ["30", 30, 1],
  ["50", 50, 1],
  ["59.94", 60000, 1001],
  ["60", 60, 1],
];

const patchClip = <T extends Clip>(c: T, patch: Partial<T>, label?: string) => editor().dispatch(updateClip<T>(editor().project, c.id, patch, label));

function TimecodeField({ frames, onCommit, project }: { frames: number; onCommit: (f: number) => void; project: Project }) {
  const tc = framesToTimecode(frames, project.settings.fps);
  return (
    <TextInput
      key={tc}
      defaultValue={tc}
      className="tnum"
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      onBlur={(e) => {
        const f = timecodeToFrames(e.currentTarget.value, project.settings.fps);
        if (f !== null && f !== frames) onCommit(f);
        else e.currentTarget.value = tc;
      }}
    />
  );
}

function TimingSection({ clip, project }: { clip: Clip; project: Project }) {
  return (
    <Section title="Timing">
      <Row label="Start">
        <TimecodeField frames={clip.start} project={project} onCommit={(f) => editor().dispatch(moveClips(project, [clip.id], f - clip.start, 0))} />
      </Row>
      <Row label="Duration">
        <TimecodeField frames={clip.duration} project={project} onCommit={(f) => editor().dispatch(trimClip(project, clip.id, "end", clip.start + Math.max(1, f)))} />
      </Row>
    </Section>
  );
}

function Diamond({ on, keyed, onClick, title }: { on: boolean; keyed: boolean; onClick: () => void; title: string }) {
  return (
    <button type="button" title={title} onClick={onClick} className={cx("grid h-6 w-5 shrink-0 place-items-center", on ? "text-accent" : keyed ? "text-fg-2 hover:text-fg" : "text-fg-4 hover:text-fg-2")}>
      <svg width="9" height="9" viewBox="0 0 10 10">
        <path d="M5 0.8 9.2 5 5 9.2 0.8 5z" fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.2" />
      </svg>
    </button>
  );
}

const GROUPS: { label: string; props: KeyframeProperty[] }[] = [
  { label: "Position", props: ["x", "y"] },
  { label: "Scale", props: ["scale"] },
  { label: "Rotation", props: ["rotation"] },
  { label: "Opacity", props: ["opacity"] },
];

function TransformSection({ clip }: { clip: TextClip | MediaClip }) {
  const playhead = useEditor((s) => s.playhead);
  const isText = clip.type === "text";
  const keys = isText ? clip.keyframes : [];
  const local = Math.max(0, Math.min(clip.duration - 1, playhead - clip.start));
  const inside = playhead >= clip.start && playhead < clip.start + clip.duration;
  const t = isText ? transformAt(clip.transform, keys, local) : clip.transform;
  const keyed = (props: KeyframeProperty[]) => keys.some((k) => props.includes(k.property));
  const onKey = (props: KeyframeProperty[]) => props.every((p) => keys.some((k) => k.property === p && k.frame === local));

  const set = (patch: Partial<Transform>) => {
    const props = Object.keys(patch) as KeyframeProperty[];
    if (isText && inside && keyed(props)) {
      editor().dispatch(setKeyframes(editor().project, clip.id, local, patch as Partial<Record<KeyframeProperty, number>>));
    } else patchClip<Clip>(clip, { transform: { ...clip.transform, ...patch } }, "Transform");
  };
  const toggle = (props: KeyframeProperty[]) => {
    const p = editor().project;
    if (!inside) return editor().notify("Move the playhead over the clip to set keyframes");
    if (onKey(props)) editor().dispatch(removeKeyframes(p, clip.id, local, props));
    else editor().dispatch(setKeyframes(p, clip.id, local, Object.fromEntries(props.map((k) => [k, (t as unknown as Record<string, number>)[k]])), false));
  };
  const jump = (dir: -1 | 1) => {
    const frames = [...new Set(keys.map((k) => k.frame))].sort((a, b) => a - b);
    const f = dir > 0 ? frames.find((x) => x > local) : [...frames].reverse().find((x) => x < local);
    if (f !== undefined) editor().set({ playing: false, playhead: clip.start + f });
  };
  const row = (g: (typeof GROUPS)[number], body: React.ReactNode) => (
    <Row
      key={g.label}
      label={
        <span className="flex items-center gap-0.5">
          {isText && <Diamond on={inside && onKey(g.props)} keyed={keyed(g.props)} onClick={() => toggle(g.props)} title={onKey(g.props) ? "Remove keyframe" : "Add keyframe at playhead"} />}
          {g.label}
        </span>
      }
    >
      {body}
      {isText && keyed(g.props) && (
        <button
          type="button"
          title="Clear all keyframes for this property"
          onClick={() => editor().dispatch(clearKeyframes(editor().project, clip.id, g.props, Object.fromEntries(g.props.map((k) => [k, (t as unknown as Record<string, number>)[k]]))))}
          className="shrink-0 font-mono text-[10px] text-fg-4 hover:text-accent"
        >
          ✕
        </button>
      )}
    </Row>
  );

  return (
    <Section
      title="Transform"
      right={
        isText && keys.length > 0 ? (
          <span className="flex items-center gap-1 font-mono text-[10px] text-fg-3">
            <button type="button" onClick={() => jump(-1)} className="hover:text-fg" title="Previous keyframe">
              ◀
            </button>
            {new Set(keys.map((k) => k.frame)).size} KEYS
            <button type="button" onClick={() => jump(1)} className="hover:text-fg" title="Next keyframe">
              ▶
            </button>
          </span>
        ) : undefined
      }
    >
      {row(
        GROUPS[0]!,
        <>
          <NumberField value={t.x * 100} precision={1} step={0.1} suffix="X" onChange={(v) => set({ x: v / 100 })} />
          <NumberField value={t.y * 100} precision={1} step={0.1} suffix="Y" onChange={(v) => set({ y: v / 100 })} />
        </>,
      )}
      {row(GROUPS[1]!, <NumberField value={t.scale * 100} min={1} max={1000} suffix="%" onChange={(v) => set({ scale: v / 100 })} />)}
      {row(GROUPS[2]!, <NumberField value={t.rotation} precision={1} step={0.5} min={-360} max={360} suffix="°" onChange={(v) => set({ rotation: v })} />)}
      {row(GROUPS[3]!, <NumberField value={t.opacity * 100} min={0} max={100} suffix="%" onChange={(v) => set({ opacity: v / 100 })} />)}
    </Section>
  );
}

const TRANSITIONS: { value: TransitionKind | "none"; label: string }[] = [
  { value: "none", label: "None" },
  { value: "crossfade", label: "Crossfade" },
  { value: "dipBlack", label: "Dip to black" },
  { value: "dipWhite", label: "Dip to white" },
];

function TransitionSection({ clip, project }: { clip: MediaClip; project: Project }) {
  const t = clip.transitionIn;
  const cut = cutInto(project, clip);
  const fps = project.settings.fps.num / project.settings.fps.den;
  return (
    <Section title="Transition In">
      <Row label="Type">
        <Select<TransitionKind | "none">
          value={t?.kind ?? "none"}
          onChange={(v) => editor().dispatch(setTransition(editor().project, clip.id, v === "none" ? undefined : { kind: v, duration: t?.duration ?? Math.round(fps / 2) }))}
          options={TRANSITIONS}
        />
      </Row>
      {t && (
        <>
          <Row label="Duration">
            <NumberField value={t.duration} min={2} max={clip.duration} suffix="fr" onChange={(v) => editor().dispatch(setTransition(editor().project, clip.id, { ...t, duration: Math.round(v) }))} />
          </Row>
          <p className="text-[11px] leading-snug text-fg-4">
            {cut?.hasPrev
              ? `Centred on the cut: ${cut.pre} fr before, ${cut.post} fr after${cut.duration < t.duration ? ` (clamped to ${cut.duration})` : ""}.`
              : "No clip ends at this clip's start, so it fades in over the full duration."}
          </p>
        </>
      )}
    </Section>
  );
}

function ColorSection({ clip }: { clip: MediaClip }) {
  const e = clip.effects ?? NEUTRAL_EFFECTS;
  const set = (patch: Partial<ClipEffects>) => patchClip<MediaClip>(clip, { effects: { ...e, ...patch } }, "Color");
  const crop = (side: keyof ClipEffects["crop"], v: number) => set({ crop: { ...e.crop, [side]: Math.max(0, Math.min(0.45, v / 100)) } });
  return (
    <Section
      title="Color & Crop"
      right={
        clip.effects ? (
          <button type="button" onClick={() => patchClip<MediaClip>(clip, { effects: undefined }, "Reset Color")} className="font-mono text-[10px] text-fg-4 hover:text-accent">
            RESET
          </button>
        ) : undefined
      }
    >
      <Row label="Exposure">
        <NumberField value={e.exposure} precision={2} step={0.05} min={-3} max={3} suffix="EV" onChange={(v) => set({ exposure: v })} />
      </Row>
      <Row label="Contrast">
        <NumberField value={e.contrast * 100} min={0} max={200} suffix="%" onChange={(v) => set({ contrast: v / 100 })} />
      </Row>
      <Row label="Saturation">
        <NumberField value={e.saturation * 100} min={0} max={300} suffix="%" onChange={(v) => set({ saturation: v / 100 })} />
      </Row>
      <Row label="Vignette">
        <NumberField value={e.vignette * 100} min={0} max={100} suffix="%" onChange={(v) => set({ vignette: v / 100 })} />
      </Row>
      <Row label="Crop L / R">
        <NumberField value={e.crop.left * 100} min={0} max={45} precision={1} step={0.5} suffix="%" onChange={(v) => crop("left", v)} />
        <NumberField value={e.crop.right * 100} min={0} max={45} precision={1} step={0.5} suffix="%" onChange={(v) => crop("right", v)} />
      </Row>
      <Row label="Crop T / B">
        <NumberField value={e.crop.top * 100} min={0} max={45} precision={1} step={0.5} suffix="%" onChange={(v) => crop("top", v)} />
        <NumberField value={e.crop.bottom * 100} min={0} max={45} precision={1} step={0.5} suffix="%" onChange={(v) => crop("bottom", v)} />
      </Row>
    </Section>
  );
}

function TextSections({ clip, project }: { clip: TextClip; project: Project }) {
  const s = clip.style;
  const style = (patch: Partial<TextStyle>) => patchClip<TextClip>(clip, { style: { ...s, ...patch } }, "Text Style");
  const fps = project.settings.fps;
  return (
    <>
      <Section title="Content">
        <textarea
          key={clip.id + clip.text}
          defaultValue={clip.text}
          rows={2}
          spellCheck={false}
          onBlur={(e) => e.currentTarget.value !== clip.text && patchClip<TextClip>(clip, { text: e.currentTarget.value }, "Edit Text")}
          className="w-full resize-none rounded-xs border border-line bg-void px-1.5 py-1 text-sm text-fg outline-none hover:border-line-strong focus:border-accent"
        />
        {clip.preset === "lowerThirdMinimal" && <p className="text-[11px] text-fg-4">Line 1 is the title, further lines are the subtitle.</p>}
        {clip.preset === "wordHighlight" && <p className="text-[11px] text-fg-4">Words are chunked in threes and timed across the clip by length.</p>}
        <Row label="Preset">
          <Select<TextPresetId>
            value={clip.preset}
            onChange={(v) => {
              const p = presetById(v);
              const ms = (n: number) => Math.max(1, Math.round((n / 1000) * (fps.num / fps.den)));
              patchClip<TextClip>(clip, p ? { preset: v, animIn: ms(p.inMs), animOut: ms(p.outMs) } : { preset: v }, "Preset");
            }}
            options={[...TEXT_PRESETS.map((p) => ({ value: p.id, label: p.label })), { value: "none" as TextPresetId, label: "None (static)" }]}
          />
        </Row>
      </Section>
      <Section title="Typography">
        <Row label="Font">
          <Select<string>
            value={normalizeFamily(s.fontFamily)}
            onChange={(v) => style({ fontFamily: v })}
            options={FONTS.map((f) => ({ value: f, label: BUNDLED_FAMILIES.includes(f) ? f : `${f} (system)` }))}
          />
        </Row>
        <Row label="Weight / Size">
          <Select<number> value={s.fontWeight} onChange={(v) => style({ fontWeight: v })} options={WEIGHTS.map((w) => ({ value: w, label: String(w) }))} />
          <NumberField value={s.fontSize} min={8} max={600} suffix="px" onChange={(v) => style({ fontSize: v })} />
        </Row>
        <Row label="Tracking">
          <NumberField value={s.letterSpacing * 100} precision={1} step={0.5} min={-20} max={100} suffix="em%" onChange={(v) => style({ letterSpacing: v / 100 })} />
        </Row>
        <Row label="Align">
          <div className="grid w-full grid-cols-3 rounded-xs border border-line p-0.5">
            {(["left", "center", "right"] as const).map((a) => (
              <button key={a} type="button" onClick={() => style({ align: a })} className={cx("h-5 rounded-xs text-[10px]", s.align === a ? "bg-raised text-fg" : "text-fg-3 hover:text-fg-2")}>
                {a}
              </button>
            ))}
          </div>
        </Row>
        <Row label="Fill">
          <input type="color" value={s.fill} onChange={(e) => style({ fill: e.target.value })} className="h-6 w-8 shrink-0 rounded-xs" />
          <span className="tnum text-[11px] text-fg-3">{s.fill}</span>
        </Row>
        <Row label="Stroke">
          <Switch on={s.strokeEnabled} onChange={(v) => style({ strokeEnabled: v })} />
          <input type="color" value={s.stroke} onChange={(e) => style({ stroke: e.target.value })} className="h-6 w-8 shrink-0 rounded-xs" />
          <NumberField value={s.strokeWidth} min={0} max={40} suffix="px" onChange={(v) => style({ strokeWidth: v })} />
        </Row>
        {clip.preset === "wordHighlight" && (
          <Row label="Highlight">
            <input type="color" value={s.highlight ?? "#FACC15"} onChange={(e) => style({ highlight: e.target.value })} className="h-6 w-8 shrink-0 rounded-xs" />
            {["#FACC15", "#DC2626"].map((c) => (
              <button key={c} type="button" title={c} onClick={() => style({ highlight: c })} className="h-4 w-4 rounded-xs border border-line" style={{ background: c }} />
            ))}
          </Row>
        )}
        <Row label="Pill">
          <Switch on={s.backgroundEnabled} onChange={(v) => style({ backgroundEnabled: v })} />
          <input type="color" value={s.background} onChange={(e) => style({ background: e.target.value })} className="h-6 w-8 shrink-0 rounded-xs" />
        </Row>
      </Section>
      <TransformSection clip={clip} />
      <Section title="Animation">
        <Row label="In">
          <NumberField value={clip.animIn} min={0} max={clip.duration} suffix="fr" onChange={(v) => patchClip<TextClip>(clip, { animIn: v }, "Anim In")} />
        </Row>
        <Row label="Out">
          <NumberField value={clip.animOut} min={0} max={clip.duration} suffix="fr" onChange={(v) => patchClip<TextClip>(clip, { animOut: v }, "Anim Out")} />
        </Row>
      </Section>
    </>
  );
}

function MediaSections({ clip, project }: { clip: MediaClip; project: Project }) {
  const asset = project.assets[clip.assetId];
  const license = asset?.license;
  const onVideoTrack = project.tracks.find((t) => t.id === clip.trackId)?.kind === "video";
  const visual = onVideoTrack && asset?.kind !== "audio";
  const hasAudio = asset?.kind === "audio" || !!asset?.probe?.audioCodec;
  return (
    <>
      {license && <LicenseReceipt meta={license} />}
      {asset?.kind !== "image" && (
        <Section title="Clip">
          <Row label="Speed">
            <NumberField value={clip.speed * 100} min={10} max={1600} suffix="%" onChange={(v) => editor().dispatch(setClipSpeed(editor().project, clip.id, v / 100))} />
          </Row>
          {visual && hasAudio && (
            <Row label="Own audio">
              {clip.audioMuted ? (
                <button type="button" onClick={() => patchClip<MediaClip>(clip, { audioMuted: undefined }, "Unmute Audio")} className="text-xs text-fg-3 hover:text-fg">
                  Muted · restore
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    const { cmd, clipId } = detachAudio(editor().project, clip.id);
                    editor().dispatch(cmd);
                    if (clipId) editor().select([clipId]);
                  }}
                  className="h-6 rounded-xs border border-line px-2 text-xs font-medium text-fg-2 hover:border-line-strong hover:text-fg"
                >
                  Detach audio
                </button>
              )}
            </Row>
          )}
        </Section>
      )}
      {visual && <TransitionSection clip={clip} project={project} />}
      {visual && <ColorSection clip={clip} />}
      {hasAudio && !clip.audioMuted && <Section title="Audio">
        <Row label="Volume">
          <NumberField value={clip.volumeDb} precision={1} step={0.5} min={-60} max={12} suffix="dB" onChange={(v) => patchClip<MediaClip>(clip, { volumeDb: v }, "Volume")} />
        </Row>
        <Row label="Fade In / Out">
          <NumberField value={clip.fadeIn} min={0} max={clip.duration} suffix="fr" onChange={(v) => patchClip<MediaClip>(clip, { fadeIn: v }, "Fade")} />
          <NumberField value={clip.fadeOut} min={0} max={clip.duration} suffix="fr" onChange={(v) => patchClip<MediaClip>(clip, { fadeOut: v }, "Fade")} />
        </Row>
      </Section>}
      {visual && <TransformSection clip={clip} />}
    </>
  );
}

function TrackPanel({ track }: { track: Track }) {
  const p = editor().project;
  const set = (patch: Partial<Track>) => editor().dispatch(updateTrack(p, track.id, patch));
  return (
    <Section title={`Track ${track.name}`}>
      <Row label="State">
        <Flag tone="gold" on={track.muted} onClick={() => set({ muted: !track.muted })}>
          M
        </Flag>
        <Flag tone="solo" on={track.solo} onClick={() => set({ solo: !track.solo })}>
          S
        </Flag>
        <Flag tone="neutral" on={track.locked} onClick={() => set({ locked: !track.locked })}>
          L
        </Flag>
      </Row>
      {track.kind === "audio" && (
        <Row label="Gain">
          <NumberField value={track.gainDb} precision={1} step={0.5} min={-60} max={12} suffix="dB" onChange={(v) => set({ gainDb: v })} />
        </Row>
      )}
    </Section>
  );
}

function ProjectPanel({ project }: { project: Project }) {
  const { settings } = project;
  const fpsKey = FRAME_RATES.find(([, n, d]) => n === settings.fps.num && d === settings.fps.den)?.[0] ?? "60";
  const hasClips = Object.keys(project.clips).length > 0;
  return (
    <>
      <Section title="Project">
        <Row label="Resolution">
          <span className="tnum text-xs text-fg">
            {settings.width} × {settings.height}
          </span>
        </Row>
        <Row label="Frame Rate">
          <Select<string>
            value={fpsKey}
            disabled={hasClips}
            onChange={(v) => {
              const r = FRAME_RATES.find(([k]) => k === v);
              if (r) editor().dispatch(setFrameRate(project, r[1], r[2]));
            }}
            options={FRAME_RATES.map(([k]) => ({ value: k, label: `${k} fps` }))}
          />
        </Row>
        <Row label="Audio">
          <span className="tnum text-xs text-fg">{settings.sampleRate / 1000} kHz</span>
        </Row>
        {hasClips && <p className="text-[11px] leading-snug text-fg-4">Frame rate locks once the timeline has clips.</p>}
      </Section>
      <Section title="Contents">
        <Row label="Clips">
          <span className="tnum text-xs text-fg">{Object.keys(project.clips).length}</span>
        </Row>
        <Row label="Markers">
          <span className="tnum text-xs text-fg">{project.markers.length}</span>
        </Row>
      </Section>
    </>
  );
}

function LinkRow({ label, text, url }: { label: string; text: string; url?: string }) {
  return (
    <Row label={label}>
      {url ? (
        <button type="button" title={url} onClick={() => void openExternal(url)} className="min-w-0 truncate text-left text-xs text-fg underline decoration-line-strong underline-offset-2 hover:text-accent hover:decoration-accent">
          {text}
        </button>
      ) : (
        <span className="min-w-0 truncate text-xs text-fg">{text}</span>
      )}
    </Row>
  );
}

/** Proof of licence stored in the project for library audio. */
function LicenseReceipt({ meta }: { meta: AudioLicenseMeta }) {
  const [copied, setCopied] = useState(false);
  const provider = { freesound: "Freesound", openverse: "Openverse", jamendo: "Jamendo", pixabay: "Pixabay", local: "Local" }[meta.provider];
  return (
    <Section
      title="License Receipt"
      right={<span className={cx("font-mono text-[10px] font-medium", meta.attributionRequired ? "text-gold" : "text-ok")}>{meta.attributionRequired ? "Credit required" : "No credit needed"}</span>}
    >
      <LinkRow label="Work" text={meta.title} url={meta.sourceUrl} />
      <LinkRow label="Creator" text={meta.creator} url={meta.creatorUrl} />
      <LinkRow label="License" text={meta.license} url={meta.licenseUrl} />
      <Row label="Source">
        <span className="min-w-0 truncate text-xs text-fg">
          {provider}
          {meta.platform && meta.platform !== meta.provider ? ` · ${meta.platform.replace(/_audio$/, "")}` : ""} #{meta.sourceId}
        </span>
      </Row>
      <Row label="Retrieved">
        <span className="tnum min-w-0 truncate text-xs text-fg">{new Date(meta.retrievedAt).toLocaleString()}</span>
      </Row>
      {meta.fileSha256 && (
        <Row label="SHA-256">
          <span className="tnum min-w-0 truncate text-[10px] text-fg-3 select-text" title={meta.fileSha256}>
            {meta.fileSha256}
          </span>
        </Row>
      )}
      {meta.attribution && (
        <div className="mt-1 flex flex-col gap-1.5 border border-line bg-void p-2">
          <p className="text-[11px] leading-snug text-fg-2 select-text">{meta.attribution}</p>
          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard.writeText(meta.attribution!);
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
            className="self-start font-mono text-[10px] text-accent hover:text-accent-hi"
          >
            {copied ? "Copied" : "Copy credit"}
          </button>
        </div>
      )}
    </Section>
  );
}

function AssetPanel({ asset }: { asset: MediaAsset }) {
  const job = useEditor((s) => s.jobs[asset.id]);
  const missing = useEditor((s) => !!s.missing[asset.id]);
  const p = asset.probe;
  const fps = p?.fps ? (p.fps.num / p.fps.den).toFixed(p.fps.den === 1 ? 0 : 3) : null;
  const proxy = missing
    ? "Offline"
    : asset.proxyStatus === "pending"
      ? `Building ${Math.round((job?.proxy ?? 0) * 100)}%`
      : asset.proxyStatus === "ready"
        ? "Ready · 640px all-intra"
        : asset.proxyStatus === "failed"
          ? `Failed${job?.error ? `: ${job.error}` : ""}`
          : asset.kind === "video"
            ? "Not needed"
            : "—";
  const v = (x: React.ReactNode) => <span className="tnum min-w-0 truncate text-xs text-fg">{x}</span>;
  return (
    <>
      <Section title="Source">
        <p className="text-sm break-all text-fg">{asset.name}</p>
        <p className="font-mono text-[10px] break-all text-fg-4 select-text">{asset.path}</p>
      </Section>
      <Section title="Format">
        <Row label="Type">{v(asset.kind.charAt(0).toUpperCase() + asset.kind.slice(1))}</Row>
        {p?.width && <Row label="Resolution">{v(`${p.width} × ${p.height}`)}</Row>}
        {fps && <Row label="Frame Rate">{v(`${fps} fps`)}</Row>}
        {p?.videoCodec && <Row label="Video">{v(p.videoCodec.toUpperCase())}</Row>}
        {p?.audioCodec && <Row label="Audio">{v(`${p.audioCodec.toUpperCase()} · ${(p.sampleRate ?? 0) / 1000} kHz · ${p.channels ?? "?"} ch`)}</Row>}
        {p && asset.kind !== "image" && <Row label="Duration">{v(`${p.durationSec.toFixed(2)} s`)}</Row>}
        {p?.bitRate && <Row label="Bitrate">{v(`${(p.bitRate / 1e6).toFixed(1)} Mb/s`)}</Row>}
      </Section>
      <Section title="Preview">
        <Row label="Proxy">{v(proxy)}</Row>
        <Row label="Waveform">{v(asset.waveformPath ? "Ready" : job?.waveform ? "Analysing" : asset.kind === "image" ? "—" : "Pending")}</Row>
      </Section>
      {asset.license && <LicenseReceipt meta={asset.license} />}
    </>
  );
}

export function Inspector() {
  const project = useEditor((s) => s.project);
  const selection = useEditor((s) => s.selection);
  const trackId = useEditor((s) => s.selectedTrackId);
  const assetId = useEditor((s) => s.selectedAssetId);
  const clip = selection.length === 1 ? project.clips[selection[0]!] : undefined;
  const track = !clip && trackId ? project.tracks.find((t) => t.id === trackId) : undefined;
  const asset = !clip && !track && selection.length === 0 && assetId ? project.assets[assetId] : undefined;
  const locked = clip ? !!project.tracks.find((t) => t.id === clip.trackId)?.locked : false;

  let title = "Inspector";
  if (clip) title = clip.type === "text" ? "Text Layer" : "Clip";
  else if (selection.length > 1) title = `${selection.length} Clips`;
  else if (track) title = "Track";
  else if (asset) title = "Media";

  return (
    <aside className="flex min-h-0 flex-col border-l border-line bg-panel">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-line px-3">
        <span className="label-sm text-fg-2">{title}</span>
        {clip && <span className="tnum max-w-[150px] truncate text-[10px] text-fg-4">{clip.name}</span>}
      </div>
      <div className={cx("min-h-0 flex-1 overflow-y-auto", locked && "pointer-events-none opacity-50")}>
        {clip ? (
          <>
            <TimingSection clip={clip} project={project} />
            {clip.type === "text" ? <TextSections clip={clip} project={project} /> : <MediaSections clip={clip} project={project} />}
          </>
        ) : selection.length > 1 ? (
          <Section title="Selection">
            <p className="text-xs text-fg-3">Drag on the timeline to move them together. Delete lifts, Backspace ripples.</p>
          </Section>
        ) : track ? (
          <TrackPanel track={track} />
        ) : asset ? (
          <AssetPanel asset={asset} />
        ) : (
          <ProjectPanel project={project} />
        )}
      </div>
    </aside>
  );
}
