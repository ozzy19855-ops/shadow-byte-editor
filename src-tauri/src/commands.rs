//! IPC surface. Every command is async and pushes file or process work onto
//! the blocking pool so the WebView thread is never stalled.

use crate::encoders::{self, EncoderReport};
use crate::media::{self, jobs::JobQueue, AssetStatus, ProbeResult};
use crate::library::{self, download::Receipt, Endpoints, LibraryError, LibraryItem, SearchOptions, SearchPage};
use crate::model::{LicenseProvider, MediaAsset, Project};
use crate::settings::{PublicSettings, SettingsStore};
use crate::process::Tools;
use crate::error::{AppError, AppResult};
use crate::paths::AppPaths;
use crate::store::{self, ProjectSummary, SavedProject};
use std::path::PathBuf;
use tauri::async_runtime::spawn_blocking;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::OnceCell;

#[derive(Default)]
pub struct EncoderCache(OnceCell<EncoderReport>);

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    spawn_blocking(f).await.map_err(|e| AppError::Join(e.to_string()))?
}

#[tauri::command]
pub async fn get_app_paths(paths: State<'_, AppPaths>) -> AppResult<AppPaths> {
    Ok(paths.inner().clone())
}

#[tauri::command]
pub async fn save_project(paths: State<'_, AppPaths>, project: Project, path: Option<String>) -> AppResult<SavedProject> {
    let target = match path {
        Some(p) if !p.is_empty() => PathBuf::from(p),
        _ => store::default_path(&paths.projects, &project),
    };
    blocking(move || store::save(project, &target)).await
}

#[tauri::command]
pub async fn load_project(path: String) -> AppResult<Project> {
    blocking(move || store::load(&PathBuf::from(path))).await
}

#[tauri::command]
pub async fn list_recent_projects(paths: State<'_, AppPaths>) -> AppResult<Vec<ProjectSummary>> {
    let dir = paths.projects.clone();
    blocking(move || store::list(&dir)).await
}

/// Runs once per launch; later calls return the cached report.
#[tauri::command]
pub async fn detect_encoders(cache: State<'_, EncoderCache>) -> AppResult<EncoderReport> {
    cache
        .0
        .get_or_try_init(|| blocking(|| Ok(encoders::detect())))
        .await
        .cloned()
}

/// Probes files picked or dropped by the user. Video thumbnails are cut here
/// too, so the bin can show them as soon as the call returns.
#[tauri::command]
pub async fn probe_media(paths: State<'_, AppPaths>, files: Vec<String>) -> AppResult<Vec<ProbeResult>> {
    let paths = paths.inner().clone();
    blocking(move || Ok(media::probe_all(Tools::find().as_ref(), &paths, files))).await
}

/// Grants the WebView read access to each original file and queues any
/// missing proxy, waveform or thumbnail. Called after import and on load.
#[tauri::command]
pub async fn register_assets(app: AppHandle, paths: State<'_, AppPaths>, queue: State<'_, Arc<JobQueue>>, assets: Vec<MediaAsset>) -> AppResult<Vec<AssetStatus>> {
    let (paths, queue) = (paths.inner().clone(), queue.inner().clone());
    blocking(move || {
        let scope = app.asset_protocol_scope();
        let allow = |p: &std::path::Path| {
            let _ = scope.allow_file(p);
        };
        Ok(media::register(&assets, &paths, &queue, &allow))
    })
    .await
}

pub struct Http(pub reqwest::Client);

#[tauri::command]
pub async fn library_search(
    http: State<'_, Http>,
    endpoints: State<'_, Endpoints>,
    settings: State<'_, SettingsStore>,
    provider: LicenseProvider,
    query: String,
    page: u32,
    options: SearchOptions,
) -> Result<SearchPage, LibraryError> {
    let page = page.max(1);
    match provider {
        LicenseProvider::Freesound => {
            let key = settings.get().freesound_key;
            library::freesound::search(&http.0, &endpoints.freesound, key.as_deref(), &query, page, &options).await
        }
        LicenseProvider::Openverse => library::openverse::search(&http.0, &endpoints.openverse, &query, page, &options).await,
        _ => Err(LibraryError::Invalid("unsupported provider".into())),
    }
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    key: String,
    received: u64,
    total: Option<u64>,
}

/// Downloads into the audio cache (or reuses a verified copy) and returns the receipt.
#[tauri::command]
pub async fn library_download(app: AppHandle, http: State<'_, Http>, paths: State<'_, AppPaths>, item: LibraryItem) -> Result<Receipt, LibraryError> {
    let key = item.key();
    let mut last = std::time::Instant::now();
    let receipt = library::download::fetch(&http.0, &paths.audio, &item, |received, total| {
        if last.elapsed().as_millis() >= 100 {
            last = std::time::Instant::now();
            let _ = app.emit("library://download", DownloadProgress { key: key.clone(), received, total });
        }
    })
    .await?;
    let _ = app.asset_protocol_scope().allow_file(&receipt.file);
    Ok(receipt)
}

#[tauri::command]
pub async fn get_library_settings(settings: State<'_, SettingsStore>) -> AppResult<PublicSettings> {
    Ok(settings.public())
}

/// Stores the Freesound key after proving it works with a one-result search.
#[tauri::command]
pub async fn set_freesound_key(http: State<'_, Http>, endpoints: State<'_, Endpoints>, settings: State<'_, SettingsStore>, key: Option<String>) -> Result<PublicSettings, String> {
    let key = key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
    if let Some(k) = &key {
        library::freesound::search(&http.0, &endpoints.freesound, Some(k), "click", 1, &SearchOptions::default()).await.map_err(|e| e.to_string())?;
    }
    settings.update(|s| s.freesound_key = key).map_err(|e| e.to_string())?;
    Ok(settings.public())
}

#[tauri::command]
pub async fn write_text_file(path: String, contents: String) -> AppResult<()> {
    blocking(move || crate::settings::write_text(std::path::Path::new(&path), &contents)).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompiledAss {
    pub path: String,
    pub events: usize,
    pub fonts_dir: String,
}

fn write_ass(app: &AppHandle, paths: &AppPaths, project: &Project, metrics: &crate::text::ass::MetricsMap) -> AppResult<(PathBuf, usize, PathBuf)> {
    let script = crate::text::ass::compile(project, metrics);
    let events = script.lines().filter(|l| l.starts_with("Dialogue:")).count();
    let dir = paths.root.join("cache").join("text");
    std::fs::create_dir_all(&dir)?;
    let path = dir.join(format!("{}.ass", project.id));
    std::fs::write(&path, script)?;
    Ok((path, events, crate::text::fonts_dir(app.path().resource_dir().ok())))
}

/// Writes the kinetic-text script the export pipeline burns in with libass.
#[tauri::command]
pub async fn compile_ass(app: AppHandle, paths: State<'_, AppPaths>, project: Project, metrics: crate::text::ass::MetricsMap) -> AppResult<CompiledAss> {
    let paths = paths.inner().clone();
    blocking(move || {
        let (path, events, fonts) = write_ass(&app, &paths, &project, &metrics)?;
        Ok(CompiledAss { path: path.to_string_lossy().into_owned(), events, fonts_dir: fonts.to_string_lossy().into_owned() })
    })
    .await
}

/// Renders the text layers at one frame through libass exactly as export will.
#[tauri::command]
pub async fn render_text_frame(app: AppHandle, paths: State<'_, AppPaths>, project: Project, metrics: crate::text::ass::MetricsMap, frame: i64) -> AppResult<String> {
    let paths = paths.inner().clone();
    blocking(move || {
        let tools = Tools::find().ok_or_else(|| AppError::Invalid("ffmpeg was not found".into()))?;
        let (ass, _, fonts) = write_ass(&app, &paths, &project, &metrics)?;
        let out = ass.with_file_name(format!("{}-f{}.png", project.id, frame));
        let s = &project.settings;
        crate::text::render_frame(&tools.ffmpeg, &ass, &fonts, crate::text::Raster { width: s.width, height: s.height, fps: (s.fps.num, s.fps.den) }, frame, &out).map_err(AppError::Invalid)?;
        Ok(out.to_string_lossy().into_owned())
    })
    .await
}

#[derive(Default)]
pub struct ExportState(std::sync::Mutex<Option<Arc<std::sync::atomic::AtomicBool>>>);

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportStarted {
    pub encoder: String,
    pub duration: f64,
}

/// Starts an export on a background thread. Progress, completion and failure
/// arrive as `export://progress`, `export://done` and `export://failed`.
#[tauri::command]
pub async fn start_export(
    app: AppHandle,
    paths: State<'_, AppPaths>,
    cache: State<'_, EncoderCache>,
    state: State<'_, ExportState>,
    project: Project,
    settings: crate::export::ExportSettings,
    metrics: crate::text::ass::MetricsMap,
) -> AppResult<ExportStarted> {
    use crate::export::{compiler, runner};
    let tools = Tools::find().ok_or_else(|| AppError::Invalid("ffmpeg was not found next to the app or on PATH".into()))?;
    let report = cache.0.get_or_try_init(|| blocking(|| Ok(encoders::detect()))).await?.clone();
    let encoder = settings.encoder.clone().filter(|e| !e.is_empty()).unwrap_or_else(|| match settings.codec {
        crate::export::Codec::H264 => report.preferred_h264.clone(),
        crate::export::Codec::Hevc => report.preferred_hevc.clone(),
    });
    let frames = compiler::programme_frames(&project);
    if frames <= 0 {
        return Err(AppError::Invalid("the timeline is empty".into()));
    }
    let duration = frames as f64 / project.settings.fps.as_f64();

    let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let mut slot = state.0.lock().unwrap();
        if slot.is_some() {
            return Err(AppError::Invalid("an export is already running".into()));
        }
        *slot = Some(cancel.clone());
    }

    let has_text = project.clips.values().any(|c| matches!(c, crate::model::Clip::Text(_)));
    let ass = if has_text {
        let (path, _, fonts) = write_ass(&app, &paths, &project, &metrics)?;
        Some((path, fonts))
    } else {
        None
    };
    let req = runner::Request { tools, project, settings, encoder: encoder.clone(), ass, work_dir: paths.root.join("cache").join("export") };
    let handle = app.clone();
    std::thread::Builder::new()
        .name("sbe-export".into())
        .spawn(move || {
            let emitter = handle.clone();
            let mut emit = |p: runner::Progress| {
                let _ = emitter.emit("export://progress", p);
            };
            let result = runner::run(req, &cancel, &mut emit);
            *handle.state::<ExportState>().0.lock().unwrap() = None;
            match result {
                Ok(done) => {
                    let _ = handle.emit("export://done", done);
                }
                Err(f) => {
                    let _ = handle.emit("export://failed", f);
                }
            }
        })
        .map_err(|e| AppError::Invalid(e.to_string()))?;
    Ok(ExportStarted { encoder, duration })
}

#[tauri::command]
pub async fn cancel_export(state: State<'_, ExportState>) -> AppResult<bool> {
    let slot = state.0.lock().unwrap();
    if let Some(c) = slot.as_ref() {
        c.store(true, std::sync::atomic::Ordering::SeqCst);
        return Ok(true);
    }
    Ok(false)
}
