//! Safe Audio library: human-made, commercially usable audio from public
//! catalogues. Every provider normalizes into `LibraryItem`, and every item
//! is re-checked against the allowed licence set here, so a provider-side
//! filter bug can never let a restricted file through.

pub mod download;
pub mod freesound;
pub mod openverse;

use crate::model::LicenseProvider;
use serde::{Deserialize, Serialize};
use std::time::Duration;

pub const USER_AGENT: &str = concat!("ShadowByteEditor/", env!("CARGO_PKG_VERSION"));

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryItem {
    pub provider: LicenseProvider,
    pub id: String,
    pub title: String,
    pub creator: String,
    pub creator_url: Option<String>,
    pub duration_sec: f64,
    /// Human-readable licence, e.g. "CC0 1.0".
    pub license: String,
    pub license_url: String,
    pub attribution_required: bool,
    /// Ready-to-paste credit line when the licence asks for one.
    pub attribution: Option<String>,
    /// Landing page for the work, kept as proof of origin.
    pub source_url: String,
    pub preview_url: String,
    pub download_url: String,
    pub file_ext: String,
    pub waveform_image: Option<String>,
    /// Hosting platform when it differs from the provider (Openverse indexes Jamendo, Wikimedia, ...).
    pub platform: Option<String>,
    pub tags: Vec<String>,
}

impl LibraryItem {
    /// Stable key shared with the frontend, e.g. "freesound:12345".
    pub fn key(&self) -> String {
        let p = serde_json::to_value(self.provider).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default();
        format!("{p}:{}", self.id)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPage {
    pub items: Vec<LibraryItem>,
    pub total: u64,
    pub page: u32,
    pub has_more: bool,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LengthFilter {
    #[default]
    Any,
    Short,
    Medium,
    Long,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    #[serde(default)]
    pub length: LengthFilter,
    /// Also return CC BY works (credit required, still monetization-safe).
    #[serde(default)]
    pub allow_attribution: bool,
}

#[derive(Debug, Clone)]
pub struct Endpoints {
    pub freesound: String,
    pub openverse: String,
}

impl Default for Endpoints {
    fn default() -> Self {
        Self { freesound: "https://freesound.org/apiv2".into(), openverse: "https://api.openverse.org/v1".into() }
    }
}

pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(20))
        .build()
        .expect("http client")
}

#[derive(Debug, thiserror::Error)]
pub enum LibraryError {
    #[error("Freesound API key missing")]
    NoKey,
    #[error("Freesound rejected the API key")]
    BadKey,
    #[error("rate limited by {0}; try again in a minute")]
    RateLimited(&'static str),
    #[error("{0} returned HTTP {1}")]
    Status(&'static str, u16),
    #[error("network: {0}")]
    Network(String),
    #[error("{0}")]
    Invalid(String),
}

impl From<reqwest::Error> for LibraryError {
    fn from(e: reqwest::Error) -> Self {
        if e.is_timeout() {
            LibraryError::Network("request timed out".into())
        } else if e.is_connect() {
            LibraryError::Network("could not connect (offline?)".into())
        } else {
            LibraryError::Network(e.to_string())
        }
    }
}

impl Serialize for LibraryError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub(crate) fn check_status(service: &'static str, status: reqwest::StatusCode) -> Result<(), LibraryError> {
    match status.as_u16() {
        200..=299 => Ok(()),
        401 | 403 if service == "Freesound" => Err(LibraryError::BadKey),
        429 => Err(LibraryError::RateLimited(service)),
        code => Err(LibraryError::Status(service, code)),
    }
}

pub(crate) const AUDIO_EXT: &[&str] = &["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus"];

pub(crate) fn ext_from_url(url: &str) -> Option<String> {
    let path = url.split(['?', '#']).next()?;
    let ext = path.rsplit('/').next()?.rsplit_once('.')?.1.to_ascii_lowercase();
    AUDIO_EXT.contains(&ext.as_str()).then_some(ext)
}
