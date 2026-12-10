import {
  PROJECT_FORMAT_VERSION,
  type Clip,
  type Id,
  type MediaClip,
  type Project,
  type ProjectSettings,
  type TextClip,
  type TextPresetId,
  type Track,
  type TrackKind,
  type Transform,
} from "./model";
import { DEFAULT_TEXT_STYLE, presetById } from "../text/presets";
import { msToFrames } from "./time";

export function newId(prefix = ""): Id {
  const c = globalThis.crypto;
  const raw = c?.randomUUID ? c.randomUUID().replace(/-/g, "") : Math.random().toString(16).slice(2) + Date.now().toString(16);
  return prefix + raw.slice(0, 16);
}

export const DEFAULT_SETTINGS: ProjectSettings = {
  width: 1920,
  height: 1080,
  fps: { num: 60, den: 1 },
  sampleRate: 48000,
  aspect: "16:9",
};

export const NEUTRAL_EFFECTS: import("./model").ClipEffects = {
  exposure: 0,
  contrast: 1,
  saturation: 1,
  vignette: 0,
  crop: { left: 0, top: 0, right: 0, bottom: 0 },
};

export const IDENTITY_TRANSFORM: Transform = { x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1 };

function track(kind: TrackKind, name: string): Track {
  return { id: newId("trk_"), kind, name, muted: false, solo: false, locked: false, gainDb: 0 };
}

export function createProject(title = "Untitled Project", settings: ProjectSettings = DEFAULT_SETTINGS): Project {
  const now = new Date().toISOString();
  return {
    version: PROJECT_FORMAT_VERSION,
    id: newId("prj_"),
    title,
    createdAt: now,
    updatedAt: now,
    settings: { ...settings, fps: { ...settings.fps } },
    tracks: [
      track("video", "V3"),
      track("video", "V2"),
      track("video", "V1"),
      track("audio", "A1"),
      track("audio", "A2"),
      track("audio", "A3"),
    ],
    clips: {},
    assets: {},
    markers: [],
  };
}

export function createTextClip(project: Project, trackId: Id, start: number, presetId: TextPresetId, durationFrames?: number): TextClip {
  const preset = presetById(presetId);
  const fps = project.settings.fps;
  const duration = durationFrames ?? Math.round((fps.num / fps.den) * 3);
  return {
    id: newId("clp_"),
    type: "text",
    trackId,
    name: preset?.label ?? "Text",
    start,
    duration,
    text: preset?.sample ?? "Text",
    style: { ...DEFAULT_TEXT_STYLE, ...preset?.style },
    preset: presetId,
    animIn: preset ? msToFrames(preset.inMs, fps) : 0,
    animOut: preset ? msToFrames(preset.outMs, fps) : 0,
    transform: { ...IDENTITY_TRANSFORM, ...preset?.position },
    keyframes: [],
  };
}

export function createMediaClip(trackId: Id, assetId: Id, name: string, start: number, duration: number): MediaClip {
  return {
    id: newId("clp_"),
    type: "media",
    trackId,
    assetId,
    name,
    start,
    duration,
    sourceIn: 0,
    speed: 1,
    volumeDb: 0,
    fadeIn: 0,
    fadeOut: 0,
    transform: { ...IDENTITY_TRANSFORM },
  };
}

export const cloneClip = <T extends Clip>(c: T): T => structuredClone(c);
