//! Per-machine settings (API keys) kept in `%LOCALAPPDATA%\…\settings.json`,
//! never in project files and never handed back to the WebView in full.

use crate::error::AppResult;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub freesound_key: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicSettings {
    pub freesound_connected: bool,
    /// Last four characters, for display only.
    pub freesound_key_hint: Option<String>,
}

pub struct SettingsStore {
    path: PathBuf,
    inner: Mutex<Settings>,
}

impl SettingsStore {
    pub fn open(root: &Path) -> Self {
        let path = root.join("settings.json");
        let inner = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Self { path, inner: Mutex::new(inner) }
    }

    pub fn get(&self) -> Settings {
        self.inner.lock().unwrap().clone()
    }

    pub fn update(&self, f: impl FnOnce(&mut Settings)) -> AppResult<()> {
        let mut s = self.inner.lock().unwrap();
        f(&mut s);
        let json = serde_json::to_vec_pretty(&*s)?;
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, json)?;
        std::fs::rename(&tmp, &self.path)?;
        Ok(())
    }

    pub fn public(&self) -> PublicSettings {
        let s = self.inner.lock().unwrap();
        let key = s.freesound_key.as_deref().filter(|k| !k.is_empty());
        PublicSettings {
            freesound_connected: key.is_some(),
            freesound_key_hint: key.map(|k| k.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect()),
        }
    }
}

/// Writes a user-chosen text export (credits list). Only .txt and .md.
pub fn write_text(path: &Path, contents: &str) -> AppResult<()> {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("txt" | "md") => Ok(std::fs::write(path, contents)?),
        _ => Err(crate::error::AppError::Invalid("credits can only be saved as .txt or .md".into())),
    }
}
