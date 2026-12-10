import { create } from "zustand";
import { pickTrackFor } from "../engine/edit";
import type { AudioLicenseMeta, Id, Project } from "../engine/model";
import { downloadLibraryItem, itemKey, onDownloadProgress, searchLibrary, type LengthFilter, type LibraryItem, type LibraryProvider, type Receipt } from "../ipc";
import { editor } from "../state/store";
import type { DropHit } from "../ui/timeline/dropZone";
import { importPaths, placeAsset } from "./assets";

// ---------------------------------------------------------------------------
// Search state, kept outside React so results survive tab switches.

export interface TabState {
  query: string;
  length: LengthFilter;
  allowAttribution: boolean;
  items: LibraryItem[];
  page: number;
  total: number;
  hasMore: boolean;
  loading: boolean;
  error: string | null;
  searched: string | null;
}

const blank = (): TabState => ({ query: "", length: "any", allowAttribution: false, items: [], page: 0, total: 0, hasMore: false, loading: false, error: null, searched: null });

interface LibraryState {
  tab: LibraryProvider;
  tabs: Record<LibraryProvider, TabState>;
  hoverAudition: boolean;
}

export const useLibrary = create<LibraryState>()(() => ({
  tab: "freesound",
  tabs: { freesound: blank(), openverse: blank() },
  hoverAudition: localStorage.getItem("sbe.hoverAudition") === "1",
}));

export function patchTab(p: LibraryProvider, patch: Partial<TabState>) {
  useLibrary.setState((s) => ({ tabs: { ...s.tabs, [p]: { ...s.tabs[p], ...patch } } }));
}

export function setHoverAudition(on: boolean) {
  localStorage.setItem("sbe.hoverAudition", on ? "1" : "0");
  useLibrary.setState({ hoverAudition: on });
}

let seq = 0;

/** Runs a search for the tab's current query/filters. `more` appends the next page. */
export async function runSearch(p: LibraryProvider, more = false) {
  const t = useLibrary.getState().tabs[p];
  const query = t.query.trim();
  if (!query) return patchTab(p, { items: [], total: 0, hasMore: false, searched: null, error: null });
  const page = more ? t.page + 1 : 1;
  const id = ++seq;
  patchTab(p, { loading: true, error: null });
  try {
    const r = await searchLibrary(p, query, page, { length: t.length, allowAttribution: t.allowAttribution });
    if (id !== seq) return;
    const items = more ? [...t.items, ...r.items.filter((i) => !t.items.some((x) => x.id === i.id))] : r.items;
    patchTab(p, { items, page: r.page, total: r.total, hasMore: r.hasMore, loading: false, searched: query });
  } catch (e) {
    if (id !== seq) return;
    patchTab(p, { loading: false, error: String(e), ...(more ? {} : { items: [], searched: query }) });
  }
}

// ---------------------------------------------------------------------------
// Import

export function licenseFromReceipt(r: Receipt): AudioLicenseMeta {
  const i = r.item;
  return {
    provider: i.provider,
    sourceId: i.id,
    sourceUrl: i.sourceUrl,
    title: i.title,
    creator: i.creator,
    creatorUrl: i.creatorUrl ?? undefined,
    license: i.license,
    licenseUrl: i.licenseUrl,
    attributionRequired: i.attributionRequired,
    attribution: i.attribution ?? undefined,
    platform: i.platform ?? undefined,
    retrievedAt: r.retrievedAt,
    fileSha256: r.sha256,
  };
}

/** SFX land on A2 and music on A3 (the spec's track roles) unless an audio track is selected. */
export function defaultAudioTrack(p: Project, provider: LibraryProvider, selectedTrackId: Id | null): Id | undefined {
  const selected = p.tracks.find((t) => t.id === selectedTrackId && t.kind === "audio" && !t.locked);
  if (selected) return selected.id;
  const role = p.tracks.find((t) => t.name === (provider === "freesound" ? "A2" : "A3") && t.kind === "audio" && !t.locked);
  return role?.id ?? p.tracks.find((t) => t.kind === "audio" && !t.locked)?.id;
}

export async function addLibraryItem(item: LibraryItem, at?: DropHit) {
  const key = itemKey(item);
  const s = editor();
  if (s.downloads[key] !== undefined) return;
  s.set({ downloads: { ...s.downloads, [key]: 0 } });
  try {
    const receipt = await downloadLibraryItem(item);
    const [asset] = await importPaths([receipt.file]);
    if (!asset) throw new Error("import failed");
    editor().patchAssets([{ id: asset.id, name: item.title, license: licenseFromReceipt(receipt) }]);
    const p = editor().project;
    const target = at ?? (() => {
      const trackId = defaultAudioTrack(p, item.provider, editor().selectedTrackId) ?? pickTrackFor(p, asset, editor().playhead)?.id;
      return trackId ? { trackId, start: editor().playhead } : undefined;
    })();
    placeAsset(asset.id, target);
    editor().notify(`Added ${item.title}`);
  } catch (e) {
    editor().notify(`Download failed: ${String(e)}`);
  } finally {
    const d = { ...editor().downloads };
    delete d[key];
    editor().set({ downloads: d });
  }
}

export function installLibrary() {
  let off: (() => void) | null = null;
  let disposed = false;
  void onDownloadProgress((key, received, total) => {
    const s = editor();
    if (s.downloads[key] === undefined) return;
    s.set({ downloads: { ...s.downloads, [key]: total ? received / total : 0.5 } });
  }).then((f) => (disposed ? f() : (off = f)));
  return () => {
    disposed = true;
    off?.();
  };
}

// ---------------------------------------------------------------------------
// Credits

interface Credit {
  name: string;
  meta: AudioLicenseMeta;
}

export function licensedAssets(p: Project, onlyUsed = true): Credit[] {
  const used = new Set(Object.values(p.clips).flatMap((c) => (c.type === "media" ? [c.assetId] : [])));
  return Object.values(p.assets)
    .filter((a) => a.license && (!onlyUsed || used.has(a.id)))
    .map((a) => ({ name: a.name, meta: a.license! }))
    .sort((a, b) => a.meta.title.localeCompare(b.meta.title));
}

const PROVIDER_LABEL: Record<string, string> = { freesound: "Freesound", openverse: "Openverse", jamendo: "Jamendo", pixabay: "Pixabay", local: "Local" };

/** Full proof-of-licence document for every library asset used in the project. */
export function buildCredits(p: Project, now = new Date()): string {
  const credits = licensedAssets(p);
  const lines = [`Audio licence receipts: ${p.title}`, `Generated ${now.toISOString().slice(0, 10)}`, ""];
  if (!credits.length) lines.push("No library audio is used in this project.");
  for (const { meta: m } of credits) {
    const via = m.platform && m.platform !== m.provider ? `${PROVIDER_LABEL[m.provider] ?? m.provider} (${m.platform})` : PROVIDER_LABEL[m.provider] ?? m.provider;
    lines.push(`"${m.title}" by ${m.creator}`);
    lines.push(`  Licence:   ${m.license}${m.attributionRequired ? " (attribution required)" : " (no attribution required)"}`);
    lines.push(`  Licence URL: ${m.licenseUrl}`);
    lines.push(`  Source:    ${m.sourceUrl} via ${via}`);
    if (m.creatorUrl) lines.push(`  Creator:   ${m.creatorUrl}`);
    lines.push(`  Retrieved: ${m.retrievedAt}`);
    if (m.fileSha256) lines.push(`  SHA-256:   ${m.fileSha256}`);
    if (m.attribution) lines.push(`  Credit:    ${m.attribution}`);
    lines.push("");
  }
  return lines.join("\n");
}

/** Short block for a video description: credits only where the licence asks for them. */
export function buildDescriptionCredits(p: Project): string {
  const credits = licensedAssets(p);
  if (!credits.length) return "";
  const required = credits.filter((c) => c.meta.attributionRequired);
  const free = credits.length - required.length;
  const lines = ["Music & sound:"];
  for (const { meta: m } of required) lines.push(m.attribution ?? `"${m.title}" by ${m.creator} (${m.license}) ${m.sourceUrl}`);
  if (free) lines.push(`${required.length ? "Other audio" : "All audio"}: public domain (CC0) via ${[...new Set(credits.filter((c) => !c.meta.attributionRequired).map((c) => PROVIDER_LABEL[c.meta.provider] ?? c.meta.provider))].join(", ")}.`);
  return lines.join("\n");
}
