import { memo, useEffect, useRef, useState } from "react";
import { getLibrarySettings, itemKey, native, openExternal, saveTextAs, setFreesoundKey, type LengthFilter, type LibraryItem, type LibraryProvider, type LibrarySettings } from "../ipc";
import { hoverEnd, hoverStart, play, seekFraction, stop, useAudition } from "../media/audition";
import { addLibraryItem, buildCredits, buildDescriptionCredits, patchTab, runSearch, setHoverAudition, useLibrary } from "../media/library";
import { editor, useEditor } from "../state/store";
import { resolveDrop } from "./timeline/dropZone";
import { Button, cx } from "./kit";
import { IPause, IPlay, IPlus, ISearch } from "./icons";

const LENGTHS: Record<LibraryProvider, { id: LengthFilter; label: string }[]> = {
  freesound: [
    { id: "any", label: "Any" },
    { id: "short", label: "<2s" },
    { id: "medium", label: "2–10s" },
    { id: "long", label: "10s+" },
  ],
  openverse: [
    { id: "any", label: "Any" },
    { id: "short", label: "<2m" },
    { id: "medium", label: "2–10m" },
    { id: "long", label: "10m+" },
  ],
};

const fmt = (sec: number) => {
  if (!sec) return "--:--";
  const s = Math.round(sec);
  return sec < 10 ? `${sec.toFixed(1)}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function IHeadphones({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.25}>
      <path d="M3 10V8a5 5 0 0 1 10 0v2M3 10h2.5v4H3zM10.5 10H13v4h-2.5z" />
    </svg>
  );
}

function startLibraryDrag(e: React.PointerEvent, item: LibraryItem) {
  if (e.button !== 0) return;
  const x0 = e.clientX;
  const y0 = e.clientY;
  let dragging = false;
  const spec = { kind: "audio" as const, durationSec: item.durationSec };
  const move = (ev: PointerEvent) => {
    if (!dragging && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
    if (!dragging) hoverEnd(itemKey(item));
    dragging = true;
    editor().set({ binDrag: { item, label: item.title, ...spec, x: ev.clientX, y: ev.clientY } });
  };
  const up = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    if (!dragging) return;
    const hit = ev.type === "pointerup" ? resolveDrop(spec, ev.clientX, ev.clientY) : null;
    editor().set({ binDrag: null });
    if (hit) void addLibraryItem(item, hit);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

const ResultRow = memo(function ResultRow({ item }: { item: LibraryItem }) {
  const key = itemKey(item);
  const a = useAudition();
  const hover = useLibrary((s) => s.hoverAudition);
  const dl = useEditor((s) => s.downloads[key]);
  const active = a.key === key;
  const progress = active ? a.progress : 0;

  return (
    <li
      onPointerDown={(e) => startLibraryDrag(e, item)}
      onPointerEnter={() => hover && hoverStart(key, item.previewUrl)}
      onPointerLeave={() => hover && hoverEnd(key)}
      onDoubleClick={() => void addLibraryItem(item)}
      className={cx("group relative flex h-[52px] cursor-grab items-center gap-2 overflow-hidden border-b border-line px-2 active:cursor-grabbing", active ? "bg-raised" : "hover:bg-hover")}
    >
      {item.waveformImage && <img src={item.waveformImage} alt="" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full object-fill opacity-[0.13] mix-blend-screen grayscale" />}
      {active && (
        <div
          className="absolute inset-y-0 left-0 cursor-pointer bg-accent/10"
          style={{ width: `${progress * 100}%` }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className="absolute inset-y-0 right-0 w-px bg-accent" />
        </div>
      )}
      <button
        type="button"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => play(key, item.previewUrl)}
        title="Audition"
        className={cx("relative grid h-7 w-7 shrink-0 place-items-center rounded-xs border", active && a.playing ? "border-accent bg-accent text-white" : "border-line-strong text-fg-2 hover:border-fg-3 hover:text-fg")}
      >
        {active && a.loading ? <span className="h-2 w-2 animate-pulse bg-current" /> : active && a.playing ? <IPause size={12} /> : <IPlay size={12} />}
      </button>
      <div
        className="relative min-w-0 flex-1"
        onClick={(e) => {
          if (!active) return;
          const r = e.currentTarget.getBoundingClientRect();
          seekFraction(key, (e.clientX - r.left) / r.width);
        }}
      >
        <div className="truncate text-xs text-fg">{item.title}</div>
        <div className="flex items-center gap-1.5 text-[10px] text-fg-3">
          <span className="truncate">{item.creator}</span>
          {item.platform && item.platform !== item.provider && <span className="shrink-0 font-mono text-fg-4">{item.platform.replace(/_audio$/, "")}</span>}
        </div>
      </div>
      <div className="relative flex shrink-0 flex-col items-end gap-0.5">
        <span className="tnum text-[10px] text-fg-2">{fmt(item.durationSec)}</span>
        <span className={cx("font-mono text-[10px] leading-none font-medium", item.attributionRequired ? "text-gold" : "text-ok")} title={item.attributionRequired ? "Credit required in your description" : "No attribution required"}>
          {item.license.replace("Public Domain Mark", "PDM")}
        </span>
      </div>
      <button
        type="button"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => void addLibraryItem(item)}
        disabled={dl !== undefined}
        title="Add at playhead"
        className="relative grid h-6 w-6 shrink-0 place-items-center rounded-xs border border-line-strong text-fg-2 opacity-0 group-hover:opacity-100 hover:border-accent hover:text-fg disabled:opacity-100"
      >
        {dl !== undefined ? <span className="tnum text-[8px]">{Math.round(dl * 100)}</span> : <IPlus size={11} />}
      </button>
      {dl !== undefined && (
        <span className="absolute inset-x-0 bottom-0 h-[2px] bg-line-strong">
          <span className="block h-full bg-accent transition-[width] duration-100" style={{ width: `${Math.max(3, dl * 100)}%` }} />
        </span>
      )}
    </li>
  );
});

function ConnectFreesound({ onDone }: { onDone: (s: LibrarySettings) => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-line bg-raised p-3">
      <span className="label-sm text-fg-2">Connect Freesound</span>
      <p className="text-[11px] leading-snug text-fg-3">SFX search needs a free Freesound API key. It stays on this machine and never goes into project files.</p>
      <button type="button" onClick={() => void openExternal("https://freesound.org/apiv2/apply")} className="self-start font-mono text-[10px] text-accent hover:text-accent-hi">
        GET A KEY ↗
      </button>
      <form
        className="flex gap-1.5"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr(null);
          try {
            onDone(await setFreesoundKey(key));
          } catch (x) {
            setErr(String(x));
          } finally {
            setBusy(false);
          }
        }}
      >
        <input
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="Client secret / API key"
          spellCheck={false}
          className="h-6 min-w-0 flex-1 rounded-xs border border-line bg-void px-1.5 font-mono text-[11px] text-fg outline-none focus:border-accent"
        />
        <Button type="submit" variant="primary" disabled={busy || key.trim().length < 8}>
          {busy ? "…" : "Save"}
        </Button>
      </form>
      {err && <p className="text-[11px] text-accent">{err}</p>}
    </div>
  );
}

function CreditsBar() {
  const [copied, setCopied] = useState(false);
  const count = useEditor((s) => {
    const used = new Set(Object.values(s.project.clips).flatMap((c) => (c.type === "media" ? [c.assetId] : [])));
    return Object.values(s.project.assets).filter((a) => a.license && used.has(a.id)).length;
  });
  return (
    <div className="flex shrink-0 items-center gap-1.5 border-t border-line bg-panel px-3 py-2">
      <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-fg-4" title="Library tracks on the timeline">
        {count} IN USE
      </span>
      <Button
        variant="ghost"
        disabled={!count}
        title="Copy credits for your video description"
        onClick={async () => {
          const text = buildDescriptionCredits(editor().project);
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }}
      >
        {copied ? "Copied" : "Copy credits"}
      </Button>
      <Button
        variant="outline"
        disabled={!count || !native}
        title="Save every licence receipt as a text file"
        onClick={async () => {
          const p = editor().project;
          const path = await saveTextAs(`${p.title.replace(/[^\w\- ]+/g, "").trim() || "project"} - audio licences.txt`, buildCredits(p));
          if (path) editor().notify("Licence receipts saved");
        }}
      >
        Receipts
      </Button>
    </div>
  );
}

export function SafeAudioTab() {
  const tab = useLibrary((s) => s.tab);
  const t = useLibrary((s) => s.tabs[s.tab]);
  const hover = useLibrary((s) => s.hoverAudition);
  const [settings, setSettings] = useState<LibrarySettings | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    void getLibrarySettings().then(setSettings);
    return () => stop();
  }, []);

  const locked = tab === "freesound" && settings !== null && !settings.freesoundConnected;
  const search = (more = false) => {
    clearTimeout(debounce.current);
    void runSearch(tab, more);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-2 border-b border-line p-3">
        <div className="grid grid-cols-2 rounded-xs border border-line p-0.5">
          {(["freesound", "openverse"] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => {
                stop();
                useLibrary.setState({ tab: p });
              }}
              className={cx("h-6 rounded-xs text-xs font-medium", tab === p ? "bg-raised text-fg" : "text-fg-3 hover:text-fg-2")}
            >
              {p === "freesound" ? "SFX · Freesound" : "Music · Openverse"}
            </button>
          ))}
        </div>

        {locked ? (
          <ConnectFreesound onDone={setSettings} />
        ) : (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                search();
              }}
              className="flex h-7 items-center gap-2 rounded-xs border border-line bg-void px-2 text-fg-3 focus-within:border-accent"
            >
              <ISearch size={12} />
              <input
                value={t.query}
                disabled={!native}
                onChange={(e) => {
                  patchTab(tab, { query: e.target.value });
                  clearTimeout(debounce.current);
                  if (e.target.value.trim().length >= 2) debounce.current = setTimeout(() => void runSearch(tab), 450);
                }}
                placeholder={!native ? "Search runs in the desktop app" : tab === "freesound" ? "whoosh, riser, bass hit, click…" : "lofi, cinematic, upbeat, ambient…"}
                className="min-w-0 flex-1 bg-transparent text-xs text-fg outline-none placeholder:text-fg-4"
              />
              {t.loading && <span className="h-1.5 w-1.5 animate-pulse bg-accent" />}
            </form>
            <div className="flex items-center gap-1">
              {LENGTHS[tab].map((l) => (
                <button
                  key={l.id}
                  type="button"
                  onClick={() => {
                    patchTab(tab, { length: l.id });
                    search();
                  }}
                  className={cx("h-5 rounded-xs border px-1.5 font-mono text-[10px]", t.length === l.id ? "border-fg-3 bg-raised text-fg" : "border-line text-fg-3 hover:text-fg-2")}
                >
                  {l.label}
                </button>
              ))}
              <button
                type="button"
                title={hover ? "Hover audition on" : "Hover audition off"}
                onClick={() => setHoverAudition(!hover)}
                className={cx("ml-auto grid h-5 w-6 place-items-center rounded-xs border", hover ? "border-accent text-accent" : "border-line text-fg-3 hover:text-fg-2")}
              >
                <IHeadphones size={12} />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded-xs border border-ok/50 px-1.5 font-mono text-[10px] leading-4 text-ok">{tab === "freesound" ? "CC0 only" : t.allowAttribution ? "CC0 · PDM · CC BY" : "CC0 · PDM"}</span>
              <span className="rounded-xs border border-line px-1.5 font-mono text-[10px] leading-4 text-fg-3">Human-made</span>
              {tab === "freesound" && settings?.freesoundKeyHint && (
                <button
                  type="button"
                  title="Remove the saved Freesound key"
                  onClick={async () => setSettings(await setFreesoundKey(null))}
                  className="ml-auto font-mono text-[10px] text-fg-4 hover:text-accent"
                >
                  KEY ••{settings.freesoundKeyHint} ✕
                </button>
              )}
              {tab === "openverse" && (
                <label className="ml-auto flex cursor-pointer items-center gap-1 text-[10px] text-fg-3 hover:text-fg-2">
                  <input
                    type="checkbox"
                    checked={t.allowAttribution}
                    onChange={(e) => {
                      patchTab(tab, { allowAttribution: e.target.checked });
                      search();
                    }}
                    className="accent-accent"
                  />
                  Include CC BY
                </label>
              )}
            </div>
          </>
        )}
      </div>

      {!locked && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {t.error && <p className="border-b border-line px-3 py-2 text-[11px] text-accent">{t.error}</p>}
          {t.searched && !t.loading && !t.items.length && !t.error && <p className="px-3 py-6 text-center text-xs text-fg-3">No results for “{t.searched}”.</p>}
          {!t.searched && !t.loading && (
            <p className="px-3 py-6 text-center text-[11px] leading-relaxed text-fg-4">
              {tab === "freesound" ? "Public-domain sound effects from Freesound. No credit needed." : "Openly licensed music indexed by Openverse (Jamendo, Wikimedia Commons, ccMixter and more)."}
              <br />
              Click ▶ to audition, drag onto a track to use.
            </p>
          )}
          <ul>
            {t.items.map((it) => (
              <ResultRow key={itemKey(it)} item={it} />
            ))}
          </ul>
          {t.items.length > 0 && (
            <div className="flex items-center justify-between px-3 py-2">
              <span className="tnum text-[10px] text-fg-4">
                {t.items.length} / {t.total.toLocaleString()}
              </span>
              {t.hasMore && (
                <Button variant="ghost" disabled={t.loading} onClick={() => search(true)}>
                  {t.loading ? "Loading…" : "Load more"}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {locked && <div className="flex-1" />}
      <CreditsBar />
    </div>
  );
}
