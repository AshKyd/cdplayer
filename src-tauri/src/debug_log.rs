//! The debug log users can send us: one file per launch, shared by Rust and both webviews. See
//! `devdocs/debug-log.md`.
//!
//! The log dir is Tauri's `app_log_dir()`, which needs the app handle, so all of this runs in `setup`.

use std::path::Path;

use log::LevelFilter;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy, WEBVIEW_TARGET};

/// The file name without `.log`, as `TargetKind::LogDir` wants it.
pub const LOG_FILE_STEM: &str = "cdplayer";
/// Last launch's log, kept so a crash isn't wiped by the relaunch the user makes to find the button.
const PREVIOUS_LOG_FILE: &str = "cdplayer-previous.log";
/// A safety cap for one launch. Past it the plugin starts the file again (`KeepOne`).
const MAX_LOG_BYTES: u128 = 5 * 1024 * 1024;

/// Starts this launch's log: moves the last one aside, then sets up the plugin and the panic hook.
pub fn start<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    if let Ok(log_dir) = app.path().app_log_dir() {
        rotate_previous_log(&log_dir);
    }
    app.plugin(plugin())?;
    install_panic_hook();
    let package = app.package_info();
    log::info!(
        "{} {} on {} {}",
        package.name,
        package.version,
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    Ok(())
}

/// Renames `cdplayer.log` to `cdplayer-previous.log`, replacing the older one. Fails quietly: on first launch
/// there is nothing to move, and a missing previous log isn't worth stopping the app for.
fn rotate_previous_log(log_dir: &Path) {
    let current = log_dir.join(format!("{LOG_FILE_STEM}.log"));
    let _ = std::fs::rename(current, log_dir.join(PREVIOUS_LOG_FILE));
}

/// Our own code and the webviews log at debug; other crates (symphonia, wry, …) only from info up.
fn is_wanted(metadata: &log::Metadata) -> bool {
    let target = metadata.target();
    metadata.level() <= log::Level::Info || target.starts_with("cdplayer_lib") || target.starts_with(WEBVIEW_TARGET)
}

/**
 * The target as shown in the file. A webview line's target carries the JS location the plugin took from the stack,
 * which is always `tauriLogWriter.ts` (the plugin records its caller, and we are always the caller). It says
 * nothing, so only `webview` is kept; our `[scope]` prefixes say where a line came from.
 */
fn shown_target(target: &str) -> &str {
    if target.starts_with(WEBVIEW_TARGET) { WEBVIEW_TARGET } else { target }
}

fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri_plugin_log::Builder::new()
        .clear_targets()
        .target(Target::new(TargetKind::LogDir { file_name: Some(LOG_FILE_STEM.into()) }))
        .target(Target::new(TargetKind::Stdout))
        .level(LevelFilter::Debug)
        .filter(is_wanted)
        .max_file_size(MAX_LOG_BYTES)
        .rotation_strategy(RotationStrategy::KeepOne)
        // Sets the local time for rotated file names. Its own line format is replaced by `format` below.
        .timezone_strategy(TimezoneStrategy::UseLocal)
        .format(|out, message, record| {
            let now = TimezoneStrategy::UseLocal.get_now();
            out.finish(format_args!(
                "[{}-{:02}-{:02}][{:02}:{:02}:{:02}][{}][{}] {}",
                now.year(),
                now.month() as u8,
                now.day(),
                now.hour(),
                now.minute(),
                now.second(),
                record.level(),
                shown_target(record.target()),
                message
            ))
        })
        .build()
}

/// Logs a panic with its backtrace before the default hook runs. Most panics are then caught by
/// `panic_guard::catch_panic`; for one that isn't, this is the only record. Each line is written straight to the
/// file, so it lands even if the app then ends.
fn install_panic_hook() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let backtrace = std::backtrace::Backtrace::force_capture();
        log::error!("panic: {info}\n{backtrace}");
        default_hook(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_the_last_log_aside_and_replaces_the_older_one() {
        let dir = std::env::temp_dir().join(format!("cdplayer-log-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("cdplayer.log"), "last launch").unwrap();
        std::fs::write(dir.join(PREVIOUS_LOG_FILE), "older").unwrap();

        rotate_previous_log(&dir);

        assert!(!dir.join("cdplayer.log").exists());
        assert_eq!(std::fs::read_to_string(dir.join(PREVIOUS_LOG_FILE)).unwrap(), "last launch");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn webview_lines_drop_the_writer_location() {
        assert_eq!(
            shown_target("webview::tauriLogWriter@http://localhost:1420/src/lib/debugLog/tauriLogWriter.ts:12:73"),
            "webview"
        );
        assert_eq!(shown_target("cdplayer_lib::debug_log"), "cdplayer_lib::debug_log");
    }

    #[test]
    fn first_launch_has_nothing_to_move() {
        let dir = std::env::temp_dir().join(format!("cdplayer-log-empty-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        rotate_previous_log(&dir);
        assert!(!dir.join(PREVIOUS_LOG_FILE).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
