//! Serde mirror of `src/engine/model.ts`. Field names and enum tags must stay
//! identical; `tests/project_roundtrip.rs` guards this against the TS fixture.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub type Id = String;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Rational {
    pub num: u32,
    pub den: u32,
}

impl Rational {
    pub fn as_f64(self) -> f64 {
        self.num as f64 / self.den.max(1) as f64
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AspectPreset {
    #[serde(rename = "16:9")]
    Landscape,
    #[serde(rename = "9:16")]
    Portrait,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSettings {
    pub width: u32,
    pub height: u32,
    pub fps: Rational,
    pub sample_rate: u32,
    pub aspect: AspectPreset,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrackKind {
    Video,
    Audio,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: Id,
    pub kind: TrackKind,
    pub name: String,
    pub muted: bool,
    pub solo: bool,
    pub locked: bool,
    pub gain_db: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Video,
    Audio,
    Image,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaProbe {
    pub duration_sec: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fps: Option<Rational>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_codec: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_codec: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sample_rate: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channels: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bit_rate: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProxyStatus {
    None,
    Pending,
    Ready,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LicenseProvider {
    Freesound,
    Openverse,
    Jamendo,
    Pixabay,
    Local,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioLicenseMeta {
    pub provider: LicenseProvider,
    pub source_id: String,
    pub source_url: String,
    pub title: String,
    pub creator: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub creator_url: Option<String>,
    pub license: String,
    pub license_url: String,
    pub attribution_required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attribution: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
    pub retrieved_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaAsset {
    pub id: Id,
    pub kind: MediaKind,
    pub name: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub probe: Option<MediaProbe>,
    pub proxy_status: ProxyStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waveform_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license: Option<AudioLicenseMeta>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Transform {
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    pub rotation: f64,
    pub opacity: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Easing {
    Linear,
    Hold,
    CubicBezier { x1: f64, y1: f64, x2: f64, y2: f64 },
    Steps { count: u32 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum KeyframeProperty {
    X,
    Y,
    Scale,
    Rotation,
    Opacity,
    LetterSpacing,
    Reveal,
    RgbSplit,
    Shake,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextKeyframe {
    pub id: Id,
    pub frame: i64,
    pub property: KeyframeProperty,
    pub value: f64,
    pub easing: Easing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TextPresetId {
    PopOvershoot,
    MaskedSlideUp,
    TypewriterCrisp,
    RgbSplitGlitch,
    WordHighlight,
    LowerThirdMinimal,
    ImpactSlam,
    FadeTrack,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextStyle {
    pub font_family: String,
    pub font_weight: u32,
    pub font_size: f64,
    pub fill: String,
    pub stroke_enabled: bool,
    pub stroke: String,
    pub stroke_width: f64,
    pub background_enabled: bool,
    pub background: String,
    pub align: TextAlign,
    pub letter_spacing: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub highlight: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Crop {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ClipEffects {
    pub exposure: f64,
    pub contrast: f64,
    pub saturation: f64,
    pub vignette: f64,
    pub crop: Crop,
}

impl ClipEffects {
    pub fn has_color(&self) -> bool {
        self.exposure.abs() > 1e-4 || (self.contrast - 1.0).abs() > 1e-4 || (self.saturation - 1.0).abs() > 1e-4
    }
    pub fn has_crop(&self) -> bool {
        self.crop.left + self.crop.top + self.crop.right + self.crop.bottom > 1e-4
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TransitionKind {
    Crossfade,
    DipBlack,
    DipWhite,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Transition {
    pub kind: TransitionKind,
    pub duration: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaClip {
    pub id: Id,
    pub track_id: Id,
    pub name: String,
    pub start: i64,
    pub duration: i64,
    pub asset_id: Id,
    pub source_in: i64,
    pub speed: f64,
    pub volume_db: f64,
    pub fade_in: i64,
    pub fade_out: i64,
    pub transform: Transform,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effects: Option<ClipEffects>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_in: Option<Transition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_muted: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextClip {
    pub id: Id,
    pub track_id: Id,
    pub name: String,
    pub start: i64,
    pub duration: i64,
    pub text: String,
    pub style: TextStyle,
    pub preset: TextPresetId,
    pub anim_in: i64,
    pub anim_out: i64,
    pub transform: Transform,
    pub keyframes: Vec<TextKeyframe>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Clip {
    Media(MediaClip),
    Text(TextClip),
}

impl Clip {
    pub fn id(&self) -> &str {
        match self {
            Clip::Media(c) => &c.id,
            Clip::Text(c) => &c.id,
        }
    }
    pub fn track_id(&self) -> &str {
        match self {
            Clip::Media(c) => &c.track_id,
            Clip::Text(c) => &c.track_id,
        }
    }
    pub fn start(&self) -> i64 {
        match self {
            Clip::Media(c) => c.start,
            Clip::Text(c) => c.start,
        }
    }
    pub fn end(&self) -> i64 {
        match self {
            Clip::Media(c) => c.start + c.duration,
            Clip::Text(c) => c.start + c.duration,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Marker {
    pub id: Id,
    pub frame: i64,
    pub label: String,
    pub color: String,
}

pub const PROJECT_FORMAT_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub version: u32,
    pub id: Id,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    pub settings: ProjectSettings,
    pub tracks: Vec<Track>,
    pub clips: BTreeMap<Id, Clip>,
    pub assets: BTreeMap<Id, MediaAsset>,
    pub markers: Vec<Marker>,
}

impl Project {
    /// Structural checks that serde cannot express.
    pub fn validate(&self) -> Result<(), String> {
        if self.version > PROJECT_FORMAT_VERSION {
            return Err(format!("project format v{} is newer than this app supports (v{})", self.version, PROJECT_FORMAT_VERSION));
        }
        if self.settings.fps.den == 0 || self.settings.fps.num == 0 {
            return Err("invalid frame rate".into());
        }
        for (id, clip) in &self.clips {
            if id != clip.id() {
                return Err(format!("clip key {id} does not match its id"));
            }
            if !self.tracks.iter().any(|t| t.id == clip.track_id()) {
                return Err(format!("clip {id} references a missing track"));
            }
            if clip.end() <= clip.start() || clip.start() < 0 {
                return Err(format!("clip {id} has an invalid range"));
            }
        }
        Ok(())
    }
}
