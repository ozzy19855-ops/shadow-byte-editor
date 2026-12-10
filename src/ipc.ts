import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import type { MediaAsset, MediaKind, MediaProbe, Project, ProxyStatus } from "./engine/model";

export type Vendor = "nvidia" | "intel" | "amd" | "software";

export interface EncoderReport {
  ffmpegFound: boolean;
  ffmpegPath: string | null;
  ffmpegVersion: string | null;
  available: { name: string; codec: string; vendor: Vendor }[];
  preferredH264: string;
  preferredHevc: string;
  badge: string;
}

export interface SavedProject {
  path: string;
  updatedAt: string;
}

export interface ProjectSummary {
  id: string;
  title: string;
  updatedAt: string;
  path: string;
}

export const native = isTauri();

// Browser fallback keeps `npm run dev` usable without the Rust side.
const LS_KEY = "sbe.projects";
const lsRead = (): Record<string, Project> => {
  try {
    return JSON.parse(localStorage.getItem(LS_KEY) ?? "{}");
  } catch {
    return {};
  }
};

export async function saveProject(project: Project, path: string | null): Promise<SavedProject> {
  if (native) return invoke<SavedProject>("save_project", { project, path });
  const updatedAt = new Date().toISOString();
  const all = lsRead();
  const key = path ?? `browser://${project.id}`;
  all[key] = { ...project, updatedAt };
  localStorage.setItem(LS_KEY, JSON.stringify(all));
  return { path: key, updatedAt };
}

export async function loadProject(path: string): Promise<Project> {
  if (native) return invoke<Project>("load_project", { path });
  const p = lsRead()[path];
  if (!p) throw new Error("project not found");
  return p;
}

export async function listRecentProjects(): Promise<ProjectSummary[]> {
  if (native) return invoke<ProjectSummary[]>("list_recent_projects");
  return Object.entries(lsRead())
    .map(([path, p]) => ({ id: p.id, title: p.title, updatedAt: p.updatedAt, path }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function detectEncoders(): Promise<EncoderReport | null> {
  if (!native) return null;
  return invoke<EncoderReport>("detect_encoders");
}

// ---------------------------------------------------------------------------
// Media


export interface ProbeResult {
  path: string;
  media: { path: string; name: string; kind: MediaKind; probe: MediaProbe } | null;
  thumbnailPath: string | null;
  error: string | null;
}

export interface AssetStatus {
  id: string;
  missing: boolean;
  proxyStatus: ProxyStatus;
  proxyPath: string | null;
  waveformPath: string | null;
  thumbnailPath: string | null;
}

export type JobKind = "proxy" | "waveform" | "thumbnail";

export interface JobEvent {
  assetId: string;
  job: JobKind;
  state: "queued" | "running" | "done" | "failed";
  progress: number;
  path: string | null;
  error: string | null;
}

export const MEDIA_EXTENSIONS = ["mp4", "mkv", "mov", "webm", "m4v", "avi", "mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "png", "jpg", "jpeg", "webp", "bmp"];

/** URL the WebView can load. In the browser build paths are already URLs. */
export const mediaUrl = (path: string) => (native ? convertFileSrc(path) : path);

export async function probeMedia(files: string[]): Promise<ProbeResult[]> {
  if (!native) return files.map((path) => ({ path, media: null, thumbnailPath: null, error: "Import needs the desktop app" }));
  return invoke<ProbeResult[]>("probe_media", { files });
}

export async function registerAssets(assets: MediaAsset[]): Promise<AssetStatus[]> {
  if (!native || !assets.length) return [];
  return invoke<AssetStatus[]>("register_assets", { assets });
}

export async function onJobEvent(cb: (e: JobEvent) => void): Promise<() => void> {
  if (!native) return () => undefined;
  const { listen } = await import("@tauri-apps/api/event");
  return listen<JobEvent>("media://job", (e) => cb(e.payload));
}

export async function pickMediaFiles(): Promise<string[]> {
  if (!native) return [];
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: true, directory: false, filters: [{ name: "Media", extensions: MEDIA_EXTENSIONS }] });
  return Array.isArray(r) ? r : r ? [r] : [];
}

/** OS file drops onto the window. Position is in CSS pixels. */
export async function onFileDrop(cb: (paths: string[], x: number, y: number) => void, over?: (x: number, y: number) => void, leave?: () => void): Promise<() => void> {
  if (!native) return () => undefined;
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  return getCurrentWebview().onDragDropEvent((e) => {
    const dpr = window.devicePixelRatio || 1;
    const p = e.payload;
    if (p.type === "drop") cb(p.paths, p.position.x / dpr, p.position.y / dpr);
    else if (p.type === "over") over?.(p.position.x / dpr, p.position.y / dpr);
    else if (p.type === "leave") leave?.();
  });
}

// ---------------------------------------------------------------------------
// Safe Audio library

export type LibraryProvider = "freesound" | "openverse";

export interface LibraryItem {
  provider: LibraryProvider;
  id: string;
  title: string;
  creator: string;
  creatorUrl: string | null;
  durationSec: number;
  license: string;
  licenseUrl: string;
  attributionRequired: boolean;
  attribution: string | null;
  sourceUrl: string;
  previewUrl: string;
  downloadUrl: string;
  fileExt: string;
  waveformImage: string | null;
  platform: string | null;
  tags: string[];
}

export interface SearchPage {
  items: LibraryItem[];
  total: number;
  page: number;
  hasMore: boolean;
}

export type LengthFilter = "any" | "short" | "medium" | "long";

export interface Receipt {
  item: LibraryItem;
  retrievedAt: string;
  sha256: string;
  bytes: number;
  file: string;
}

export interface LibrarySettings {
  freesoundConnected: boolean;
  freesoundKeyHint: string | null;
}

export const itemKey = (i: Pick<LibraryItem, "provider" | "id">) => `${i.provider}:${i.id}`;

export async function searchLibrary(provider: LibraryProvider, query: string, page: number, options: { length: LengthFilter; allowAttribution: boolean }): Promise<SearchPage> {
  if (!native) throw new Error("Library search runs in the desktop app");
  return invoke<SearchPage>("library_search", { provider, query, page, options });
}

export async function downloadLibraryItem(item: LibraryItem): Promise<Receipt> {
  return invoke<Receipt>("library_download", { item });
}

export async function onDownloadProgress(cb: (key: string, received: number, total: number | null) => void): Promise<() => void> {
  if (!native) return () => undefined;
  const { listen } = await import("@tauri-apps/api/event");
  return listen<{ key: string; received: number; total: number | null }>("library://download", (e) => cb(e.payload.key, e.payload.received, e.payload.total));
}

export async function getLibrarySettings(): Promise<LibrarySettings> {
  if (!native) return { freesoundConnected: false, freesoundKeyHint: null };
  return invoke<LibrarySettings>("get_library_settings");
}

export async function setFreesoundKey(key: string | null): Promise<LibrarySettings> {
  return invoke<LibrarySettings>("set_freesound_key", { key });
}

export async function openExternal(url: string) {
  if (!/^https?:\/\//i.test(url)) return;
  if (!native) {
    window.open(url, "_blank", "noopener");
    return;
  }
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}

export async function revealFile(path: string) {
  if (!native) return;
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path);
}

/** Save dialog + write. Returns the chosen path, or null if cancelled. */
export async function saveTextAs(defaultName: string, contents: string): Promise<string | null> {
  if (!native) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  const path = await save({ defaultPath: defaultName, filters: [{ name: "Text", extensions: ["txt", "md"] }] });
  if (!path) return null;
  await invoke("write_text_file", { path, contents });
  return path;
}

// ---------------------------------------------------------------------------
// Kinetic text export

export interface TextMetrics {
  lines: number[];
  chunks: number[];
}

export interface CompiledAss {
  path: string;
  events: number;
  fontsDir: string;
}

export async function compileAss(project: Project, metrics: Record<string, TextMetrics>): Promise<CompiledAss> {
  return invoke<CompiledAss>("compile_ass", { project, metrics });
}

export async function renderTextFrame(project: Project, metrics: Record<string, TextMetrics>, frame: number): Promise<string> {
  return invoke<string>("render_text_frame", { project, metrics, frame });
}

// ---------------------------------------------------------------------------
// Export

export type Codec = "h264" | "hevc";

export interface ExportSettings {
  width: number;
  height: number;
  codec: Codec;
  encoder: string | null;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  loudnorm: boolean;
  targetLufs: number;
  output: string;
}

export interface ExportProgress {
  phase: "loudness" | "render";
  progress: number;
  fps: number;
  speed: number;
  etaSec: number | null;
  elapsedSec: number;
  encoder: string;
}

export interface ExportDone {
  output: string;
  bytes: number;
  elapsedSec: number;
  encoder: string;
  fellBack: boolean;
  measuredLufs: number | null;
}

export interface ExportFailure {
  error: string;
  log: string;
}

export async function startExport(project: Project, settings: ExportSettings, metrics: Record<string, TextMetrics>) {
  return invoke<{ encoder: string; duration: number }>("start_export", { project, settings, metrics });
}

export const cancelExport = () => invoke<boolean>("cancel_export");

export async function onExportEvents(h: { progress: (p: ExportProgress) => void; done: (d: ExportDone) => void; failed: (f: ExportFailure) => void }) {
  if (!native) return () => undefined;
  const { listen } = await import("@tauri-apps/api/event");
  const offs = await Promise.all([
    listen<ExportProgress>("export://progress", (e) => h.progress(e.payload)),
    listen<ExportDone>("export://done", (e) => h.done(e.payload)),
    listen<ExportFailure>("export://failed", (e) => h.failed(e.payload)),
  ]);
  return () => offs.forEach((f) => f());
}

export async function pickExportPath(defaultName: string): Promise<string | null> {
  if (!native) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  const { videoDir, join } = await import("@tauri-apps/api/path");
  let defaultPath = defaultName;
  try {
    defaultPath = await join(await videoDir(), defaultName);
  } catch {
    /* no Videos folder */
  }
  return (await save({ defaultPath, filters: [{ name: "MP4 video", extensions: ["mp4"] }] })) ?? null;
}
