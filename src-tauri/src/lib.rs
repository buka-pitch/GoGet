pub mod commands;
pub mod downloader;
pub mod state;
pub mod worker;

use state::Engine;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let engine =
                Engine::new(app.handle().clone()).map_err(Box::<dyn std::error::Error>::from)?;
            app.manage(engine);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_downloads,
            commands::probe_url,
            commands::start_download,
            commands::resume_download,
            commands::pause_download,
            commands::cancel_download,
            commands::remove_download,
            commands::open_download_folder,
            commands::default_download_dir,
            commands::get_engine_stats,
        ])
        .run(tauri::generate_context!())
        .expect("error while running GoGet");
}
