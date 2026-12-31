pub mod bridge;
pub mod commands;
pub mod downloader;
pub mod state;
pub mod storage;
pub mod torrent;
pub mod worker;

use state::Engine;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};

/// Creates the system-tray icon with a control menu. Left-click toggles the
/// main window; close-to-tray means the app keeps running in the tray.
fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let show = tauri::menu::MenuItem::with_id(app, "tray-show", "Show GoGet", true, None::<&str>)?;
    let pause_all = tauri::menu::MenuItem::with_id(
        app,
        "pause-all",
        "Pause all",
        true,
        None::<&str>,
    )?;
    let resume_all = tauri::menu::MenuItem::with_id(
        app,
        "resume-all",
        "Resume all",
        true,
        None::<&str>,
    )?;
    let quit = tauri::menu::MenuItem::with_id(app, "tray-quit", "Quit GoGet", true, None::<&str>)?;
    let sep_a = tauri::menu::PredefinedMenuItem::separator(app)?;
    let sep_b = tauri::menu::PredefinedMenuItem::separator(app)?;
    let menu = tauri::menu::Menu::with_items(app, &[&show, &sep_a, &pause_all, &resume_all, &sep_b, &quit])?;

    TrayIconBuilder::with_id("goget-tray")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("GoGet")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            match id {
                "tray-show" => {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    }
                }
                "tray-quit" => app.exit(0),
                // Reuse the frontend's existing menu shortcuts for bulk actions.
                _ => {
                    let _ = app.emit("goget://menu", id);
                }
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button, .. } = event {
                if button == tauri::tray::MouseButton::Left {
                    let app = tray.app_handle();
                    if let Some(window) = app.get_webview_window("main") {
                        if window.is_visible().unwrap_or(false) {
                            let _ = window.hide();
                        } else {
                            let _ = window.show();
                            let _ = window.unminimize();
                            let _ = window.set_focus();
                        }
                    }
                }
            }
        })
        .build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .setup(|app| {
            let engine =
                Engine::new(app.handle().clone()).map_err(Box::<dyn std::error::Error>::from)?;
            #[cfg(feature = "torrent")]
            {
                let restore_engine = engine.clone();
                tauri::async_runtime::spawn(async move {
                    let records = restore_engine.list().await;
                    if records.iter().any(|r| r.kind == state::DownloadKind::Torrent) {
                        if let Err(error) = restore_engine.torrent.restore_handles().await {
                            eprintln!("goget: could not restore torrent session: {error}");
                        }
                        for record in records.into_iter().filter(|r| r.kind == state::DownloadKind::Torrent) {
                            if let Some(hash) = record.info_hash { let _ = restore_engine.torrent.pause(&hash).await; }
                        }
                    }
                });
            }
            app.manage(engine);

            // Local handoff bridge for the browser extension (additive; failure
            // to bind only disables the extension integration).
            bridge::spawn(app.handle().clone());

            let new_download =
                MenuItem::with_id(app, "new", "Add download…", true, Some("CmdOrCtrl+N"))?;
            let from_clipboard = MenuItem::with_id(
                app,
                "clipboard",
                "Add from clipboard",
                true,
                Some("CmdOrCtrl+Shift+V"),
            )?;
            let import_urls =
                MenuItem::with_id(app, "import", "Import URLs…", true, None::<&str>)?;
            let exit = MenuItem::with_id(app, "exit", "Exit", true, Some("CmdOrCtrl+Q"))?;
            let file_sep = PredefinedMenuItem::separator(app)?;
            let file = Submenu::with_items(
                app,
                "File",
                true,
                &[&new_download, &from_clipboard, &import_urls, &file_sep, &exit],
            )?;

            let pause = MenuItem::with_id(app, "pause", "Pause", true, None::<&str>)?;
            let resume = MenuItem::with_id(app, "resume", "Resume", true, None::<&str>)?;
            let pause_all = MenuItem::with_id(
                app,
                "pause-all",
                "Pause all",
                true,
                Some("CmdOrCtrl+Shift+P"),
            )?;
            let resume_all = MenuItem::with_id(
                app,
                "resume-all",
                "Resume all",
                true,
                Some("CmdOrCtrl+Shift+R"),
            )?;
            let remove = MenuItem::with_id(app, "remove", "Remove", true, None::<&str>)?;
            let open_file = MenuItem::with_id(app, "open-file", "Open file", true, None::<&str>)?;
            let open_folder = MenuItem::with_id(
                app,
                "open-folder",
                "Open containing folder",
                true,
                Some("CmdOrCtrl+O"),
            )?;
            let copy_url = MenuItem::with_id(
                app,
                "copy-url",
                "Copy download address",
                true,
                Some("CmdOrCtrl+C"),
            )?;
            let copy_path = MenuItem::with_id(
                app,
                "copy-path",
                "Copy file path",
                true,
                Some("CmdOrCtrl+Shift+C"),
            )?;
            let select_all = MenuItem::with_id(
                app,
                "select-all",
                "Select all",
                true,
                Some("CmdOrCtrl+A"),
            )?;
            let dl_sep_a = PredefinedMenuItem::separator(app)?;
            let dl_sep_b = PredefinedMenuItem::separator(app)?;
            let downloads = Submenu::with_items(
                app,
                "Downloads",
                true,
                &[
                    &pause,
                    &resume,
                    &pause_all,
                    &resume_all,
                    &remove,
                    &dl_sep_a,
                    &open_file,
                    &open_folder,
                    &dl_sep_b,
                    &copy_url,
                    &copy_path,
                    &select_all,
                ],
            )?;

            let category_all = MenuItem::with_id(
                app,
                "category:all",
                "All downloads",
                true,
                Some("CmdOrCtrl+1"),
            )?;
            let category_unfinished = MenuItem::with_id(
                app,
                "category:unfinished",
                "Unfinished",
                true,
                Some("CmdOrCtrl+2"),
            )?;
            let category_finished = MenuItem::with_id(
                app,
                "category:finished",
                "Finished",
                true,
                Some("CmdOrCtrl+3"),
            )?;
            let category_failed = MenuItem::with_id(
                app,
                "category:failed",
                "Failed",
                true,
                Some("CmdOrCtrl+4"),
            )?;
            let category = Submenu::with_items(
                app,
                "Category",
                true,
                &[
                    &category_all,
                    &category_unfinished,
                    &category_finished,
                    &category_failed,
                ],
            )?;
            let details = MenuItem::with_id(
                app,
                "details",
                "Details",
                true,
                Some("CmdOrCtrl+I"),
            )?;
            let density_compact = MenuItem::with_id(
                app,
                "density:compact",
                "Compact (26px)",
                true,
                None::<&str>,
            )?;
            let density_default = MenuItem::with_id(
                app,
                "density:default",
                "Default (30px)",
                true,
                None::<&str>,
            )?;
            let density_comfortable = MenuItem::with_id(
                app,
                "density:comfortable",
                "Comfortable (34px)",
                true,
                None::<&str>,
            )?;
            let density = Submenu::with_items(
                app,
                "Row density",
                true,
                &[&density_compact, &density_default, &density_comfortable],
            )?;

            let appearance_system = MenuItem::with_id(
                app,
                "appearance:system",
                "System",
                true,
                None::<&str>,
            )?;
            let appearance_dark =
                MenuItem::with_id(app, "appearance:dark", "Dark", true, None::<&str>)?;
            let appearance_light =
                MenuItem::with_id(app, "appearance:light", "Light", true, None::<&str>)?;
            let appearance = Submenu::with_items(
                app,
                "Appearance",
                true,
                &[&appearance_system, &appearance_dark, &appearance_light],
            )?;

            let col_host = MenuItem::with_id(app, "columns:host", "Host", true, None::<&str>)?;
            let col_added = MenuItem::with_id(app, "columns:added", "Added", true, None::<&str>)?;
            let col_completed = MenuItem::with_id(
                app,
                "columns:completed",
                "Completed",
                true,
                None::<&str>,
            )?;
            let columns = Submenu::with_items(
                app,
                "Columns",
                true,
                &[&col_host, &col_added, &col_completed],
            )?;

            let view_sep_a = PredefinedMenuItem::separator(app)?;
            let view = Submenu::with_items(
                app,
                "View",
                true,
                &[
                    &category,
                    &details,
                    &view_sep_a,
                    &density,
                    &appearance,
                    &columns,
                ],
            )?;

            let options_connections = MenuItem::with_id(
                app,
                "options:connections",
                "Connections…",
                true,
                None::<&str>,
            )?;
            let options_save = MenuItem::with_id(
                app,
                "options:save-location",
                "Save location…",
                true,
                None::<&str>,
            )?;
            let options_network = MenuItem::with_id(
                app,
                "options:network",
                "Network…",
                true,
                None::<&str>,
            )?;
            let options = Submenu::with_items(
                app,
                "Options",
                true,
                &[&options_connections, &options_save, &options_network],
            )?;

            let about = MenuItem::with_id(app, "about", "About GoGet", true, None::<&str>)?;
            let help = Submenu::with_items(app, "Help", true, &[&about])?;

            #[cfg(target_os = "macos")]
            let app_menu = {
                let about_item = PredefinedMenuItem::about(app, Some("About GoGet"), None)?;
                let sep_a = PredefinedMenuItem::separator(app)?;
                let hide = PredefinedMenuItem::hide(app, None)?;
                let hide_others = PredefinedMenuItem::hide_others(app, None)?;
                let sep_b = PredefinedMenuItem::separator(app)?;
                let quit = PredefinedMenuItem::quit(app, None)?;
                Submenu::with_items(
                    app,
                    "GoGet",
                    true,
                    &[&about_item, &sep_a, &hide, &hide_others, &sep_b, &quit],
                )?
            };

            #[cfg(target_os = "macos")]
            let edit = {
                let undo = PredefinedMenuItem::undo(app, None)?;
                let redo = PredefinedMenuItem::redo(app, None)?;
                let sep_a = PredefinedMenuItem::separator(app)?;
                let cut = PredefinedMenuItem::cut(app, None)?;
                let copy = PredefinedMenuItem::copy(app, None)?;
                let paste = PredefinedMenuItem::paste(app, None)?;
                let select_all = PredefinedMenuItem::select_all(app, None)?;
                Submenu::with_items(
                    app,
                    "Edit",
                    true,
                    &[&undo, &redo, &sep_a, &cut, &copy, &paste, &select_all],
                )?
            };

            #[cfg(target_os = "macos")]
            let menu = Menu::with_items(
                app,
                &[&app_menu, &file, &edit, &downloads, &view, &options, &help],
            )?;

            #[cfg(not(target_os = "macos"))]
            let menu = Menu::with_items(app, &[&file, &downloads, &view, &options, &help])?;

            app.set_menu(menu)?;

            build_tray(app)?;

            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            // Handled natively here so close-to-tray cannot swallow it.
            if id == "exit" {
                app.exit(0);
                return;
            }
            let _ = app.emit("goget://menu", id);
        })
        .on_window_event(|window, event| {
            // Close hides to tray; Exit is only via menu or tray icon.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_downloads,
            commands::probe_url,
            commands::start_download,
            #[cfg(feature = "torrent")]
            commands::add_torrent,
            #[cfg(feature = "torrent")]
            commands::get_dht_status,
            #[cfg(feature = "torrent")]
            commands::set_global_torrent_limits,
            #[cfg(feature = "torrent")]
            commands::get_torrent_details,
            #[cfg(feature = "torrent")]
            commands::set_torrent_files,
            #[cfg(feature = "torrent")]
            commands::force_recheck_torrent,
            #[cfg(feature = "torrent")]
            commands::open_torrent_file,
            commands::resume_download,
            commands::pause_download,
            commands::cancel_download,
            commands::remove_download,
            commands::remove_download_with_data,
            commands::download_file_exists,
            commands::open_download_folder,
            commands::open_download_file,
            commands::default_download_dir,
            commands::get_engine_stats,
            commands::get_settings,
            commands::set_setting,
            commands::get_autostart,
            commands::set_autostart,
            commands::set_http_limit,
            commands::bridge_status,
            commands::bridge_token,
            #[cfg(feature = "torrent")]
            commands::read_torrent_file,
        ])
        .build(tauri::generate_context!())
        .expect("error while building GoGet")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(engine) = app.try_state::<Engine>() {
                    tauri::async_runtime::block_on(engine.persist_all());
                }
            }
        });
}
