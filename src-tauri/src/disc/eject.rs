//! Ejects the disc in the drive, using the OS's own eject so a mounted data or MP3 disc is unmounted first.
//! See `devdocs/eject.md`.
//!
//! - macOS: `drutil eject` (the first optical drive).
//! - Linux: `eject` from util-linux (the default drive, `/dev/cdrom`). Run as a program, not linked.
//! - Windows: the MCI command `set cdaudio door open` (the default CD drive). Untested on a real drive.

#[cfg(unix)]
use std::time::Duration;
use std::time::Instant;

/// How long the OS eject may take before it is treated as stuck. A drive spinning down can take a few seconds.
#[cfg(unix)]
const EJECT_TIMEOUT: Duration = Duration::from_secs(20);

/// Opens the tray. Blocks on the drive, so call off the main thread.
pub fn eject_disc() -> Result<(), String> {
    let started = Instant::now();
    let result = platform_eject();
    log::debug!("[eject] eject -> {result:?} in {} ms", started.elapsed().as_millis());
    result
}

// ---- Per platform ----

fn platform_eject() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return run_with_timeout("drutil", &["eject"], EJECT_TIMEOUT);
    #[cfg(target_os = "linux")]
    return run_with_timeout("eject", &[], EJECT_TIMEOUT);
    #[cfg(windows)]
    return windows_eject();
    #[allow(unreachable_code)]
    Err("eject is not supported on this platform".to_string())
}

/// Runs `program` and waits at most `timeout` for it. A drive that never answers would otherwise keep the
/// command waiting for ever; past the timeout the program is killed and the eject reported as failed.
#[cfg(unix)]
fn run_with_timeout(program: &str, args: &[&str], timeout: Duration) -> Result<(), String> {
    use std::process::{Command, Stdio};

    let mut child = Command::new(program)
        .args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("can't run {program}: {error}"))?;
    let deadline = Instant::now() + timeout;

    loop {
        match child.try_wait().map_err(|error| format!("{program} failed: {error}"))? {
            Some(status) if status.success() => return Ok(()),
            Some(status) => {
                let mut stderr = String::new();
                if let Some(mut pipe) = child.stderr.take() {
                    let _ = std::io::Read::read_to_string(&mut pipe, &mut stderr);
                }
                return Err(format!("{program} failed ({status}): {}", stderr.trim()));
            }
            None if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{program} did not finish within {} s", timeout.as_secs()));
            }
            None => std::thread::sleep(Duration::from_millis(50)),
        }
    }
}

#[cfg(windows)]
fn windows_eject() -> Result<(), String> {
    use windows_sys::Win32::Media::Multimedia::mciSendStringW;

    let command: Vec<u16> = "set cdaudio door open".encode_utf16().chain(Some(0)).collect();
    let error = unsafe { mciSendStringW(command.as_ptr(), std::ptr::null_mut(), 0, std::ptr::null_mut()) };
    if error == 0 { Ok(()) } else { Err(format!("the drive refused to eject (MCI error {error})")) }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn a_program_that_succeeds_is_ok() {
        assert_eq!(run_with_timeout("true", &[], Duration::from_secs(5)), Ok(()));
    }

    #[test]
    fn a_failing_program_reports_its_error() {
        let error = run_with_timeout("sh", &["-c", "echo no disc >&2; exit 1"], Duration::from_secs(5)).unwrap_err();
        assert!(error.contains("no disc"), "{error}");
    }

    #[test]
    fn a_stuck_program_is_killed_at_the_timeout() {
        let started = Instant::now();
        let error = run_with_timeout("sleep", &["10"], Duration::from_millis(200)).unwrap_err();
        assert!(error.contains("did not finish"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_missing_program_is_an_error() {
        assert!(run_with_timeout("no-such-eject-program", &[], Duration::from_secs(1)).is_err());
    }
}
