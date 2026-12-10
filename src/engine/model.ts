// Timeline data model. All timeline positions are integer frames at the
// project frame rate; source offsets are expressed in the same unit.

export type Id = string;

export interface Rational {
  num: number;
  den: number;
}

export type AspectPreset = "16:9" | "9:16";

export interface ProjectSettings {
  width: number;
  height: number;
  fps: Rational;
  sampleRate: number;
  aspect: AspectPreset;
}

export type TrackKind = "video" | "audio";

export interface Track {
  id: Id;
  kind: TrackKind;
  /** Display label, e.g. V1 or A2. */
  name: string;
  muted: boolean;
  solo: boolean;
  locked: boolean;
  /** Track fader in dB (audio) / opacity multiplier is per clip for video. */
  gainDb: number;
}

export type MediaKind = "video" | "audio" | "image";

export interface MediaProbe {
  durationSec: number;
  width?: number;
  height?: number;
  fps?: Rational;
  videoCodec?: string;
  audioCodec?: string;
  sampleRate?: number;
  channels?: number;
  bitRate?: number;
}

export type ProxyStatus = "none" | "pending" | "ready" | "failed";

export type LicenseProvider = "freesound" | "openverse" | "jamendo" | "pixabay" | "local";

/** Proof-of-license record stored with every downloaded audio asset. */
export interface AudioLicenseMeta {
  provider: LicenseProvider;
  sourceId: string;
  sourceUrl: string;
  title: string;
  creator: string;
  creatorUrl?: string;
  /** Human-readable license name, e.g. "CC0 1.0". */
  license: string;
  licenseUrl: string;
  attributionRequired: boolean;
  /** Credit line to paste when attribution is required. */
  attribution?: string;
  /** Hosting platform behind an aggregator, e.g. "jamendo" via Openverse. */
  platform?: string;
  /** ISO-8601 timestamp of when the file was fetched. */
  retrievedAt: string;
  fileSha256?: string;
}

export interface MediaAsset {
  id: Id;
  kind: MediaKind;
  name: string;
  /** Absolute path to the original file. Exports always read from here. */
  path: string;
  probe?: MediaProbe;
  proxyStatus: ProxyStatus;
  proxyPath?: string;
  /** Peak file: one u8 per 1/100 s, see PEAKS_PER_SEC. */
  waveformPath?: string;
  thumbnailPath?: string;
  license?: AudioLicenseMeta;
}

export interface Transform {
  /** Center position, normalized to the frame (0..1). */
  x: number;
  y: number;
  scale: number;
  /** Degrees, clockwise. */
  rotation: number;
  opacity: number;
}

export type Easing =
  | { type: "linear" }
  | { type: "hold" }
  | { type: "cubicBezier"; x1: number; y1: number; x2: number; y2: number }
  | { type: "steps"; count: number };

export type KeyframeProperty =
  | "x"
  | "y"
  | "scale"
  | "rotation"
  | "opacity"
  | "letterSpacing"
  | "reveal"
  | "rgbSplit"
  | "shake";

export interface TextKeyframe {
  id: Id;
  /** Frame offset relative to the clip start. */
  frame: number;
  property: KeyframeProperty;
  value: number;
  /** Easing used when interpolating from this keyframe to the next. */
  easing: Easing;
}

export type TextPresetId =
  | "popOvershoot"
  | "maskedSlideUp"
  | "typewriterCrisp"
  | "rgbSplitGlitch"
  | "wordHighlight"
  | "lowerThirdMinimal"
  | "impactSlam"
  | "fadeTrack"
  | "none";

export interface TextStyle {
  fontFamily: string;
  fontWeight: number;
  /** Pixel size at project resolution. */
  fontSize: number;
  fill: string;
  strokeEnabled: boolean;
  stroke: string;
  strokeWidth: number;
  backgroundEnabled: boolean;
  background: string;
  align: "left" | "center" | "right";
  letterSpacing: number;
  /** Active-word colour for word-highlight captions. */
  highlight?: string;
}

/** Per-clip grade, applied in this order: crop, exposure, contrast, saturation, vignette. */
export interface ClipEffects {
  /** Stops; multiplies RGB by 2^exposure. */
  exposure: number;
  /** 1 = unchanged; (C - 0.5) * contrast + 0.5. */
  contrast: number;
  /** 1 = unchanged; CSS saturate() matrix. */
  saturation: number;
  /** 0..1 darkening at the corners. */
  vignette: number;
  /** Fractions of the source trimmed from each edge. */
  crop: { left: number; top: number; right: number; bottom: number };
}

export type TransitionKind = "crossfade" | "dipBlack" | "dipWhite";

/** Transition into a clip from the clip that ends at its start on the same track. */
export interface Transition {
  kind: TransitionKind;
  /** Total length in frames, centred on the cut. */
  duration: number;
}

interface ClipBase {
  id: Id;
  trackId: Id;
  name: string;
  /** Timeline start frame. */
  start: number;
  /** Length on the timeline in frames (>= 1). */
  duration: number;
}

export interface MediaClip extends ClipBase {
  type: "media";
  assetId: Id;
  /** Source offset in frames (project rate) where playback begins. */
  sourceIn: number;
  speed: number;
  volumeDb: number;
  fadeIn: number;
  fadeOut: number;
  transform: Transform;
  effects?: ClipEffects;
  transitionIn?: Transition;
  /** Silences the file's own audio (e.g. after detaching it to an audio track). */
  audioMuted?: boolean;
}

export interface TextClip extends ClipBase {
  type: "text";
  text: string;
  style: TextStyle;
  preset: TextPresetId;
  animIn: number;
  animOut: number;
  transform: Transform;
  keyframes: TextKeyframe[];
}

export type Clip = MediaClip | TextClip;

export interface Marker {
  id: Id;
  frame: number;
  label: string;
  color: string;
}

export const PROJECT_FORMAT_VERSION = 1;

export interface Project {
  version: number;
  id: Id;
  title: string;
  createdAt: string;
  updatedAt: string;
  settings: ProjectSettings;
  /** Ordered top-to-bottom as displayed: V3, V2, V1, A1, A2, A3. */
  tracks: Track[];
  clips: Record<Id, Clip>;
  assets: Record<Id, MediaAsset>;
  markers: Marker[];
}

export const clipEnd = (c: { start: number; duration: number }) => c.start + c.duration;
