use crate::error::AppResult;
use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Runtime};

/// On Windows the root resolves to `%LOCALAPPDATA%\com.shadowbyte.editor`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPaths {
    pub root: PathBuf,
    pub projects: PathBuf,
    pub proxies: PathBuf,
    pub audio: PathBuf,
    pub waveforms: PathBuf,
    pub thumbnails: PathBuf,
}

impl AppPaths {
    pub fn resolve<R: Runtime>(app: &AppHandle<R>) -> AppResult<Self> {
        let root = app.path().app_local_data_dir()?;
        Ok(Self::under(root))
    }

    pub fn under(root: PathBuf) -> Self {
        let cache = root.join("cache");
        Self {
            projects: root.join("projects"),
            proxies: cache.join("proxies"),
            audio: cache.join("audio"),
            waveforms: cache.join("waveforms"),
            thumbnails: cache.join("thumbnails"),
            root,
        }
    }

    pub fn ensure(&self) -> AppResult<()> {
        for dir in [&self.projects, &self.proxies, &self.audio, &self.waveforms, &self.thumbnails] {
            std::fs::create_dir_all(dir)?;
        }
        Ok(())
    }
}
