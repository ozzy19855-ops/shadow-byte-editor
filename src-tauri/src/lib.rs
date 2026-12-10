pub mod commands;
pub mod encoders;
pub mod error;
pub mod export;
pub mod library;
pub mod media;
pub mod model;
pub mod paths;
pub mod process;
pub mod settings;
pub mod store;
pub mod text;

use media::jobs::JobQueue;
use std::sync::Arc;
use tauri::{Emitter, Manager, RunEvent};

pub const JOB_EVENT: &str = "media://job";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let paths = paths::AppPaths::resolve(app.handle())?;
            paths.ensure()?;
            app.asset_protocol_scope().allow_directory(&paths.root, true)?;
            app.manage(settings::SettingsStore::open(&paths.root));
            app.manage(paths);
            app.manage(library::Endpoints::default());
            app.manage(commands::Http(library::client()));
            app.manage(commands::EncoderCache::default());
            app.manage(commands::ExportState::default());
            let handle = app.handle().clone();
            let emit: media::jobs::Emit = Arc::new(move |e| {
                let _ = handle.emit(JOB_EVENT, e);
            });
            app.manage(Arc::new(JobQueue::new(process::Tools::find(), emit)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_app_paths,
            commands::save_project,
            commands::load_project,
            commands::list_recent_projects,
            commands::detect_encoders,
            commands::probe_media,
            commands::register_assets,
            commands::library_search,
            commands::library_download,
            commands::get_library_settings,
            commands::set_freesound_key,
            commands::write_text_file,
            commands::compile_ass,
            commands::render_text_frame,
            commands::start_export,
            commands::cancel_export,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build application");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            handle.state::<Arc<JobQueue>>().shutdown();
        }
    });
}
