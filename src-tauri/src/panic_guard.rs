//! Keeps one bad file or drive reply from taking the whole app down. See `devdocs/hang-protection.md`.
//!
//! Release builds unwind on panic (the default), so a panic only ends the work it happened in. The panic hook in
//! `debug_log` logs its backtrace first; `catch_panic` then turns it into an error the caller can answer with.

use std::panic::{AssertUnwindSafe, catch_unwind};

/// Runs `work`, turning a panic into `Err` with the panic's message.
///
/// `AssertUnwindSafe` is fine for our callers: each throws away the state the work touched (the drive handle, the
/// file session) or only returns a value.
pub fn catch_panic<T>(scope: &str, work: impl FnOnce() -> T) -> Result<T, String> {
    catch_unwind(AssertUnwindSafe(work)).map_err(|payload| {
        let message = payload
            .downcast_ref::<&str>()
            .map(|text| text.to_string())
            .or_else(|| payload.downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "unknown panic".into());
        log::error!("[{scope}] recovered from a panic: {message}");
        message
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passes_a_result_through() {
        assert_eq!(catch_panic("test", || 5), Ok(5));
    }

    #[test]
    fn turns_a_panic_into_its_message() {
        assert_eq!(catch_panic("test", || -> u8 { panic!("bad file") }), Err("bad file".to_string()));
        let name = "x";
        assert_eq!(catch_panic("test", || -> u8 { panic!("bad {name}") }), Err("bad x".to_string()));
    }
}
