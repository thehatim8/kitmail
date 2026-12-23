pub mod commands;
pub mod db;
pub mod logger;
pub mod mail;
pub mod models;
pub mod secrets;
pub mod sync_worker;

use std::sync::Arc;

use commands::AppState;
use db::Database;
use logger::AppLogger;
use sync_worker::{spawn_background_sync_worker, SyncCoordinator};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Failed to resolve app data dir: {e}"))?;
            let logger = Arc::new(AppLogger::open(&data_dir)?);
            logger.log("INFO", "startup", "KitMail v1.0.0 starting");
            let db = Arc::new(Database::open(&data_dir)?);
            let coordinator = Arc::new(SyncCoordinator::new());
            app.manage(AppState {
                db: db.clone(),
                coordinator: coordinator.clone(),
                logger,
            });
            spawn_background_sync_worker(app.handle().clone(), db, coordinator);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_accounts,
            commands::save_account,
            commands::delete_account,
            commands::test_connection,
            commands::list_folders,
            commands::list_messages,
            commands::get_message_detail,
            commands::get_thread_messages,
            commands::sync_account,
            commands::sync_all_accounts,
            commands::send_email,
            commands::queue_send_email,
            commands::cancel_outbox_send,
            commands::retry_outbox_send,
            commands::list_unfinished_outbox,
            commands::save_draft,
            commands::get_latest_draft,
            commands::delete_draft,
            commands::read_diagnostic_logs,
            commands::get_logs_dir,
            commands::set_message_read,
            commands::set_message_flagged,
            commands::move_message,
            commands::delete_message,
            commands::get_signature,
            commands::save_signature,
            commands::get_settings,
            commands::save_settings,
            commands::save_attachment_as,
            commands::open_attachment_safe,
            commands::search_contact_suggestions,
            commands::hide_contact_suggestion,
            commands::get_image_trust_rules,
            commands::allow_remote_images_sender,
            commands::allow_remote_images_domain,
            commands::remove_image_trust_rule,
            commands::set_auto_load_remote_images,
        ]);

    if let Err(err) = builder.run(tauri::generate_context!()) {
        eprintln!("KitMail failed to start: {err}");
    }
}
