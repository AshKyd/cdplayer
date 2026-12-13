mod commands;
mod debug_log;
mod disc;
mod files;
mod panic_guard;
mod protocol;
mod snap_overlay;
mod timings;
mod volumes;

use commands::DiscState;
use files::FileRegistry;
use panic_guard::catch_panic;
use tauri::{
    Manager,
    http::{Response, StatusCode},
};

/// The answer to a protocol request whose handler panicked.
fn internal_error(message: &str) -> Response<Vec<u8>> {
    protocol::text_response(StatusCode::INTERNAL_SERVER_ERROR, &format!("internal error: {message}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        // No static scope: `list_optical_volumes` opens up each mounted disc as it appears.
        .plugin(tauri_plugin_fs::init())
        .setup(|app| {
            // First, so everything after it is logged.
            debug_log::start(app.handle())?;
            app.manage(DiscState(disc::reader::spawn_reader()?));
            app.manage(FileRegistry::default());
            Ok(())
        })
        // Each request blocks on the drive, so it's answered from its own thread. A panic is answered with a
        // 500; otherwise the request would never be answered and the page's fetch would wait for nothing.
        .register_asynchronous_uri_scheme_protocol("cd-track", |context, request, responder| {
            let disc_state = context.app_handle().state::<DiscState>();
            let disc = disc_state.0.clone();
            std::thread::spawn(move || {
                let uri = request.uri();
                let response = catch_panic("cd-track", || protocol::respond(&disc, uri.path(), uri.query()))
                    .unwrap_or_else(|message| internal_error(&message));
                responder.respond(response);
            });
        })
        // Decoding a chunk takes a moment, so these too are answered from their own threads.
        .register_asynchronous_uri_scheme_protocol("file-track", |context, request, responder| {
            let registry = context.app_handle().state::<FileRegistry>().inner().clone();
            std::thread::spawn(move || {
                let uri = request.uri();
                let response = catch_panic("file-track", || files::protocol::respond(&registry, uri.path(), uri.query()))
                    .unwrap_or_else(|message| internal_error(&message));
                responder.respond(response);
            });
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_toc,
            commands::get_cd_text,
            commands::eject_disc,
            commands::open_audio_file,
            commands::close_audio_file,
            commands::get_metadata,
            commands::list_optical_volumes,
            commands::get_drive_speed,
            commands::set_drive_speed,
            commands::set_snap_overlay,
            commands::remove_snap_overlay
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
