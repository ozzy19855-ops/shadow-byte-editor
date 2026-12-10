import { useEffect, useMemo, useState } from "react";
import { projectEnd } from "../engine/edit";
import { framesToSeconds } from "../engine/time";
import { cancelExport, native, onExportEvents, pickExportPath, revealFile, startExport, type Codec, type ExportDone, type ExportFailure, type ExportProgress, type ExportSettings } from "../ipc";
import { saveNow } from "../state/persistence";
import { editor, useEditor } from "../state/store";
import { textMetrics } from "../text/metrics";
import { Button, NumberField, Select, Switch, cx } from "./kit";
import { IExport } from "./icons";

type PresetId = "yt1080" | "yt4k" | "shorts" | "custom";

interface Preset {
  id: PresetId;
  label: string;
  detail: string;
  codec: Codec;
  kbps: number;
  /** Long × short edge; orientation follows the project unless `fixed`. */
  size: [number, number];
  fixed?: boolean;
}

const PRESETS: Preset[] = [
  { id: "yt1080", label: "YouTube 1080p", detail: "High-bitrate H.264", codec: "h264", kbps: 24000, size: [1920, 1080] },
  { id: "yt4k", label: "YouTube 4K", detail: "HEVC, falls back to H.264 on the CPU path", codec: "hevc", kbps: 60000, size: [3840, 2160] },
  { id: "shorts", label: "YouTube Shorts", detail: "Vertical 1080×1920 H.264", codec: "h264", kbps: 20000, size: [1080, 1920], fixed: true },
  { id: "custom", label: "Custom", detail: "Resolution, codec, encoder, bitrate", codec: "h264", kbps: 20000, size: [1920, 1080] },
];

interface Saved {
  preset: PresetId;
  custom: { width: number; height: number; codec: Codec; encoder: string; kbps: number; audioKbps: number };
  loudnorm: boolean;
  targetLufs: number;
}

const DEFAULTS: Saved = { preset: "yt1080", custom: { width: 1920, height: 1080, codec: "h264", encoder: "", kbps: 20000, audioKbps: 320 }, loudnorm: true, targetLufs: -14 };

function loadSaved(): Saved {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem("sbe.export") ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

const clock = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
};
const mb = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${(bytes / 1e6).toFixed(1)} MB`);

type Stage = { kind: "setup" } | { kind: "running"; p: ExportProgress | null; encoder: string } | { kind: "done"; d: ExportDone } | { kind: "failed"; f: ExportFailure };

export function ExportModal() {
  const open = useEditor((s) => s.exportOpen);
  const project = useEditor((s) => s.project);
  const encoders = useEditor((s) => s.encoders);
  const missing = useEditor((s) => s.missing);
  const [saved, setSaved] = useState<Saved>(loadSaved);
  const [output, setOutput] = useState<string | null>(null);
  const [stage, setStage] = useState<Stage>({ kind: "setup" });
  const [showLog, setShowLog] = useState(false);

  const preset = PRESETS.find((p) => p.id === saved.preset)!;
  const portrait = project.settings.height > project.settings.width;
  const custom = saved.preset === "custom";
  const width = custom ? saved.custom.width : preset.fixed || !portrait ? preset.size[0] : preset.size[1];
  const height = custom ? saved.custom.height : preset.fixed || !portrait ? preset.size[1] : preset.size[0];
  const codec = custom ? saved.custom.codec : preset.codec;
  const kbps = custom ? saved.custom.kbps : preset.kbps;
  const audioKbps = custom ? saved.custom.audioKbps : 320;
  const encoderOverride = custom && saved.custom.encoder ? saved.custom.encoder : null;
  const autoEncoder = codec === "hevc" ? encoders?.preferredHevc : encoders?.preferredH264;
  const encoder = encoderOverride ?? autoEncoder ?? "auto";
  const fps = project.settings.fps.num / project.settings.fps.den;
  const duration = framesToSeconds(projectEnd(project), project.settings.fps);
  const estBytes = ((kbps + audioKbps) * 1000 * duration) / 8;
  const offline = Object.keys(missing).filter((id) => Object.values(project.clips).some((c) => c.type === "media" && c.assetId === id));
  const aspectMismatch = Math.abs(width / height - project.settings.width / project.settings.height) > 0.01;

  useEffect(() => localStorage.setItem("sbe.export", JSON.stringify(saved)), [saved]);

  useEffect(() => {
    if (!open) return;
    let off: (() => void) | undefined;
    let disposed = false;
    void onExportEvents({
      progress: (p) => setStage((s) => (s.kind === "running" ? { ...s, p } : s)),
      done: (d) => setStage({ kind: "done", d }),
      failed: (f) => setStage(f.error === "cancelled" ? { kind: "setup" } : { kind: "failed", f }),
    }).then((f) => (disposed ? f() : (off = f)));
    return () => {
      disposed = true;
      off?.();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && stage.kind !== "running") editor().set({ exportOpen: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, stage.kind]);

  const overall = useMemo(() => {
    if (stage.kind !== "running" || !stage.p) return 0;
    const p = stage.p.progress;
    if (!saved.loudnorm) return p;
    return stage.p.phase === "loudness" ? p * 0.2 : 0.2 + p * 0.8;
  }, [stage, saved.loudnorm]);

  if (!open) return null;

  const setCustom = (patch: Partial<Saved["custom"]>) => setSaved((s) => ({ ...s, custom: { ...s.custom, ...patch } }));

  const chooseOutput = async () => {
    const name = `${project.title.replace(/[^\w\- ]+/g, "").trim() || "export"} - ${preset.label}.mp4`;
    const path = await pickExportPath(name);
    if (path) setOutput(path.toLowerCase().endsWith(".mp4") ? path : `${path}.mp4`);
  };

  const render = async () => {
    let out = output;
    if (!out) {
      await chooseOutput();
      return;
    }
    const settings: ExportSettings = { width, height, codec, encoder: encoderOverride, videoBitrateKbps: kbps, audioBitrateKbps: audioKbps, loudnorm: saved.loudnorm, targetLufs: saved.targetLufs, output: out };
    setShowLog(false);
    setStage({ kind: "running", p: null, encoder });
    try {
      await saveNow();
      const p = editor().project;
      const r = await startExport(p, settings, await textMetrics(p));
      setStage({ kind: "running", p: null, encoder: r.encoder });
    } catch (e) {
      setStage({ kind: "failed", f: { error: String(e), log: "" } });
    }
  };

  const running = stage.kind === "running";
  const encoderOptions = [{ value: "", label: `Auto · ${codec === "hevc" ? encoders?.preferredHevc ?? "best" : encoders?.preferredH264 ?? "best"}` }, ...(encoders?.available ?? []).filter((e) => e.codec === codec).map((e) => ({ value: e.name, label: e.name }))];

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/70" onPointerDown={(e) => e.target === e.currentTarget && !running && editor().set({ exportOpen: false })}>
      <div className="flex w-[760px] max-w-[94vw] flex-col overflow-hidden rounded-md border border-line-strong bg-panel">
        <header className="flex h-10 items-center gap-2 border-b border-line px-4">
          <span className="h-3.5 w-[3px] bg-accent" />
          <span className="text-xs font-medium">Export</span>
          <span className="tnum ml-auto text-[10px] text-fg-3">
            {clock(duration)} · {Math.round(fps * 100) / 100} fps
          </span>
        </header>

        {stage.kind === "setup" && (
          <div className="grid grid-cols-[240px_1fr]">
            <ul className="border-r border-line p-2">
              {PRESETS.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => setSaved((s) => ({ ...s, preset: p.id }))}
                    className={cx("relative mb-1 flex w-full flex-col items-start border px-3 py-2 text-left", saved.preset === p.id ? "border-line-strong bg-raised" : "border-transparent hover:bg-hover")}
                  >
                    {saved.preset === p.id && <span className="absolute inset-y-0 left-0 w-[2px] bg-accent" />}
                    <span className="text-xs font-medium text-fg">{p.label}</span>
                    <span className="text-[10px] text-fg-3">{p.detail}</span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex flex-col gap-3 p-4">
              <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                <Field label="Resolution">
                  {custom ? (
                    <div className="flex items-center gap-1">
                      <NumberField value={saved.custom.width} min={320} max={7680} step={2} onChange={(v) => setCustom({ width: Math.round(v / 2) * 2 })} />
                      <span className="text-fg-4">×</span>
                      <NumberField value={saved.custom.height} min={240} max={7680} step={2} onChange={(v) => setCustom({ height: Math.round(v / 2) * 2 })} />
                    </div>
                  ) : (
                    <Value>
                      {width} × {height}
                    </Value>
                  )}
                </Field>
                <Field label="Frame rate">
                  <Value>{Math.round(fps * 1000) / 1000} fps (project)</Value>
                </Field>
                <Field label="Codec">
                  {custom ? (
                    <Select<Codec> value={codec} onChange={(v) => setCustom({ codec: v, encoder: "" })} options={[{ value: "h264", label: "H.264 / AVC" }, { value: "hevc", label: "HEVC / H.265" }]} />
                  ) : (
                    <Value>{codec === "hevc" ? "HEVC / H.265" : "H.264 / AVC"}</Value>
                  )}
                </Field>
                <Field label="Encoder">
                  {custom ? (
                    <Select<string> value={saved.custom.encoder} onChange={(v) => setCustom({ encoder: v })} options={encoderOptions} />
                  ) : (
                    <Value>
                      <EncoderBadge name={encoder} />
                    </Value>
                  )}
                </Field>
                <Field label="Video bitrate">
                  {custom ? <NumberField value={saved.custom.kbps} min={1000} max={200000} step={500} suffix="kb/s" onChange={(v) => setCustom({ kbps: v })} /> : <Value>{(kbps / 1000).toFixed(0)} Mb/s VBR</Value>}
                </Field>
                <Field label="Audio">
                  {custom ? (
                    <Select<number> value={saved.custom.audioKbps} onChange={(v) => setCustom({ audioKbps: v })} options={[192, 256, 320].map((b) => ({ value: b, label: `AAC ${b} kb/s` }))} />
                  ) : (
                    <Value>AAC 320 kb/s · 48 kHz</Value>
                  )}
                </Field>
              </div>

              <div className="flex items-center justify-between border-y border-line py-2">
                <Switch on={saved.loudnorm} onChange={(v) => setSaved((s) => ({ ...s, loudnorm: v }))} label="Normalize loudness (two-pass EBU R128)" />
                <div className={cx("w-28", !saved.loudnorm && "pointer-events-none opacity-40")}>
                  <NumberField value={saved.targetLufs} min={-24} max={-9} step={0.5} precision={1} suffix="LU" onChange={(v) => setSaved((s) => ({ ...s, targetLufs: v }))} />
                </div>
              </div>

              <Field label="Output">
                <div className="flex min-w-0 items-center gap-2">
                  <span className={cx("min-w-0 flex-1 truncate font-mono text-[11px]", output ? "text-fg" : "text-fg-4")} title={output ?? ""}>
                    {output ?? "Choose where to save…"}
                  </span>
                  <Button disabled={!native} onClick={() => void chooseOutput()}>
                    Browse
                  </Button>
                </div>
              </Field>

              <div className="flex flex-col gap-1 text-[11px]">
                <span className="tnum text-fg-3">Estimated size ≈ {mb(estBytes)}</span>
                {aspectMismatch && <span className="text-gold">Project aspect differs from the output; the frame will be letterboxed.</span>}
                {encoders && !encoders.ffmpegFound && <span className="text-accent">ffmpeg was not found. Run npm run fetch-ffmpeg and rebuild.</span>}
                {offline.length > 0 && <span className="text-accent">{offline.length} clip source(s) are offline. Relink them before exporting.</span>}
                {!native && <span className="text-fg-4">Export runs in the desktop app.</span>}
              </div>
            </div>
          </div>
        )}

        {running && (
          <div className="flex flex-col gap-4 p-6">
            <div className="flex items-baseline justify-between">
              <span className="label-sm text-fg-2">
                {stage.p?.phase === "loudness" ? "Pass 1/2 · Measuring loudness" : saved.loudnorm ? "Pass 2/2 · Rendering" : "Rendering"}
              </span>
              <EncoderBadge name={stage.p?.encoder ?? stage.encoder} />
            </div>
            <div className="flex items-end gap-4">
              <span className="tnum text-5xl leading-none font-medium">{(overall * 100).toFixed(1)}%</span>
              <span className="tnum pb-1 text-xs text-fg-3">
                {!stage.p ? "starting…" : stage.p.phase === "loudness" ? "measuring programme loudness…" : stage.p.etaSec != null ? `${clock(stage.p.etaSec)} left` : "…"}
              </span>
            </div>
            <div className="h-[3px] bg-line">
              <div className="h-full bg-accent transition-[width] duration-200" style={{ width: `${overall * 100}%` }} />
            </div>
            <div className="grid grid-cols-4 rounded-sm border border-line">
              <Stat label="FPS" value={stage.p ? stage.p.fps.toFixed(0) : "—"} />
              <Stat label="Speed" value={stage.p ? `${stage.p.speed.toFixed(2)}×` : "—"} />
              <Stat label="Elapsed" value={stage.p ? clock(stage.p.elapsedSec) : "0:00"} />
              <Stat label="Output" value={`${width}×${height}`} />
            </div>
            <p className="truncate font-mono text-[10px] text-fg-4" title={output ?? ""}>
              → {output}
            </p>
          </div>
        )}

        {stage.kind === "done" && (
          <div className="flex flex-col gap-3 p-6">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 bg-ok" />
              <span className="text-sm font-medium">Export complete</span>
            </div>
            <div className="grid grid-cols-4 rounded-sm border border-line">
              <Stat label="Time" value={clock(stage.d.elapsedSec)} />
              <Stat label="Size" value={mb(stage.d.bytes)} />
              <Stat label="Encoder" value={stage.d.encoder} />
              <Stat label="Loudness" value={stage.d.measuredLufs != null ? `${stage.d.measuredLufs.toFixed(1)} → ${saved.targetLufs}` : "—"} />
            </div>
            {stage.d.fellBack && <p className="text-[11px] text-gold">The GPU encoder failed to start, so this file was encoded on the CPU.</p>}
            <p className="truncate font-mono text-[11px] text-fg-2" title={stage.d.output}>
              {stage.d.output}
            </p>
          </div>
        )}

        {stage.kind === "failed" && (
          <div className="flex flex-col gap-3 p-6">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 bg-accent" />
              <span className="text-sm font-medium">Export failed</span>
            </div>
            <p className="font-mono text-[11px] break-words text-accent select-text">{stage.f.error}</p>
            {stage.f.log && (
              <>
                <button type="button" onClick={() => setShowLog(!showLog)} className="self-start font-mono text-[10px] text-fg-3 hover:text-fg">
                  {showLog ? "Hide" : "Show"} ffmpeg log
                </button>
                {showLog && <pre className="max-h-48 overflow-auto rounded-sm border border-line bg-void p-2 font-mono text-[10px] text-fg-3 select-text">{stage.f.log}</pre>}
              </>
            )}
          </div>
        )}

        <footer className="flex h-12 items-center justify-end gap-2 border-t border-line px-4">
          {stage.kind === "setup" && (
            <>
              <Button variant="ghost" onClick={() => editor().set({ exportOpen: false })}>
                Close
              </Button>
              <button
                type="button"
                disabled={!native || duration <= 0 || offline.length > 0 || (encoders !== null && !encoders.ffmpegFound)}
                onClick={() => void render()}
                className="flex h-7 items-center gap-1.5 rounded-xs border border-accent bg-accent px-4 text-xs font-semibold text-white hover:bg-accent-hi disabled:opacity-40"
              >
                <IExport size={13} />
                {output ? "Render" : "Choose file & render"}
              </button>
            </>
          )}
          {running && (
            <Button onClick={() => void cancelExport()}>Cancel</Button>
          )}
          {stage.kind === "done" && (
            <>
              <Button variant="ghost" onClick={() => setStage({ kind: "setup" })}>
                Export again
              </Button>
              <Button variant="primary" onClick={() => void revealFile(stage.d.output)}>
                Open in Explorer
              </Button>
              <Button onClick={() => editor().set({ exportOpen: false })}>Done</Button>
            </>
          )}
          {stage.kind === "failed" && (
            <>
              <Button variant="ghost" onClick={() => editor().set({ exportOpen: false })}>
                Close
              </Button>
              <Button variant="primary" onClick={() => setStage({ kind: "setup" })}>
                Back
              </Button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="label-sm">{label}</span>
      {children}
    </div>
  );
}

const Value = ({ children }: { children: React.ReactNode }) => <span className="tnum flex h-6 items-center text-xs text-fg">{children}</span>;

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5 border-r border-line px-3 py-2 last:border-r-0">
      <span className="label-sm">{label}</span>
      <span className="tnum truncate text-sm text-fg">{value}</span>
    </div>
  );
}

function EncoderBadge({ name }: { name: string }) {
  const gpu = /_(nvenc|qsv|amf)$/.test(name);
  const label = name.endsWith("_nvenc") ? "NVENC" : name.endsWith("_qsv") ? "QSV" : name.endsWith("_amf") ? "AMF" : name === "auto" ? "Auto" : "CPU";
  return (
    <span className="flex items-center gap-1.5 font-mono text-[10px]">
      <span className={cx("rounded-xs px-1.5 leading-4 font-medium", gpu ? "bg-ok text-black" : "border border-line-strong text-fg-2")}>{label}</span>
      <span className="text-fg-3">{name}</span>
    </span>
  );
}
