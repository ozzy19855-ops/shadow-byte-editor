pub mod compiler;
pub mod loudness;
pub mod runner;
pub mod transitions;
pub mod vignette;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Codec {
    H264,
    Hevc,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSettings {
    pub width: u32,
    pub height: u32,
    pub codec: Codec,
    /// Explicit encoder (e.g. "libx264"); `None` picks the detected GPU encoder.
    #[serde(default)]
    pub encoder: Option<String>,
    pub video_bitrate_kbps: u32,
    pub audio_bitrate_kbps: u32,
    pub loudnorm: bool,
    #[serde(default = "default_lufs")]
    pub target_lufs: f64,
    pub output: String,
}

fn default_lufs() -> f64 {
    -14.0
}

pub fn is_hardware(encoder: &str) -> bool {
    encoder.ends_with("_nvenc") || encoder.ends_with("_qsv") || encoder.ends_with("_amf")
}

pub fn software_for(codec: Codec) -> &'static str {
    match codec {
        Codec::H264 => "libx264",
        Codec::Hevc => "libx265",
    }
}
