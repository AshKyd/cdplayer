//! Windows 11 Snap Layouts for the page's own maximise button. See `devdocs/window-controls.md`.
//!
//! On Windows the main window has no native title bar; the page draws its own buttons. Windows only shows the
//! Snap Layouts flyout over a window that answers `WM_NCHITTEST` with `HTMAXBUTTON`, and WebView2 covers the page
//! with its own child window, so the page can never answer it. This puts a transparent child window over the
//! page's maximise button that does. It paints nothing, so the page's button shows through, and it reports hover,
//! press and click to the page as `snap-overlay://enter`, `leave`, `press` and `click`. The page decides what a
//! click does. Other platforms do nothing.

use tauri::{Runtime, WebviewWindow};

/// Where the page's maximise button is, in CSS pixels from the top left of the window.
/// Only the Windows overlay reads the fields; elsewhere they are deserialised and dropped.
#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Puts the overlay over `bounds`, creating it the first time.
pub fn set<R: Runtime>(window: &WebviewWindow<R>, bounds: Bounds) -> Result<(), String> {
    #[cfg(windows)]
    return platform::set(window, bounds);
    #[cfg(not(windows))]
    {
        let _ = (window, bounds);
        Ok(())
    }
}

/// Takes the overlay away, if there is one.
pub fn remove<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    #[cfg(windows)]
    return platform::remove(window);
    #[cfg(not(windows))]
    {
        let _ = window;
        Ok(())
    }
}

#[cfg(windows)]
mod platform {
    use super::Bounds;
    use std::sync::{Mutex, OnceLock};
    use tauri::{Emitter, Runtime, WebviewWindow};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::ValidateRect;
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::HiDpi::GetDpiForWindow;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT, TrackMouseEvent};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, GWLP_USERDATA, GetWindowLongPtrW, HTMAXBUTTON, IDC_ARROW,
        IsWindow, LoadCursorW, RegisterClassExW, SWP_NOACTIVATE, SetCursor, SetWindowLongPtrW, SetWindowPos,
        WM_ERASEBKGND, WM_NCDESTROY, WM_NCHITTEST, WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP,
        WM_NCMOUSELEAVE, WM_PAINT, WM_SETCURSOR, WNDCLASSEXW, WS_CHILD, WS_CLIPSIBLINGS, WS_VISIBLE,
    };

    /// Each window's overlay, as `(window, overlay)` handles. Stored as `isize`, since `HWND` is not `Send`.
    static OVERLAYS: Mutex<Vec<(isize, isize)>> = Mutex::new(Vec::new());

    /// What the overlay's window procedure needs, kept in its `GWLP_USERDATA` and freed on `WM_NCDESTROY`.
    struct OverlayState {
        hovering: bool,
        emit: Box<dyn Fn(&'static str)>,
    }

    fn class_name() -> &'static [u16] {
        static NAME: OnceLock<Vec<u16>> = OnceLock::new();
        NAME.get_or_init(|| "CdPlayerSnapOverlay\0".encode_utf16().collect())
    }

    /// Registers the overlay's window class once. No background brush, so the overlay paints nothing.
    fn register_class() -> Result<(), String> {
        static REGISTERED: OnceLock<Result<(), String>> = OnceLock::new();
        REGISTERED
            .get_or_init(|| unsafe {
                let class = WNDCLASSEXW {
                    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                    lpfnWndProc: Some(overlay_proc),
                    hInstance: GetModuleHandleW(std::ptr::null()),
                    lpszClassName: class_name().as_ptr(),
                    ..std::mem::zeroed()
                };
                if RegisterClassExW(&class) == 0 {
                    Err(format!("RegisterClassExW failed: {}", std::io::Error::last_os_error()))
                } else {
                    Ok(())
                }
            })
            .clone()
    }

    fn window_handle<R: Runtime>(window: &WebviewWindow<R>) -> Result<isize, String> {
        window.hwnd().map(|hwnd| hwnd.0 as isize).map_err(|error| error.to_string())
    }

    /// CSS pixels to physical pixels at the window's DPI, rounded.
    fn scaled(value: f64, dpi: u32) -> i32 {
        (value * f64::from(dpi) / 96.0).round() as i32
    }

    pub fn set<R: Runtime>(window: &WebviewWindow<R>, bounds: Bounds) -> Result<(), String> {
        register_class()?;
        let parent = window_handle(window)?;
        let emitter = window.clone();
        // Win32 windows belong to the thread that made them: the main thread, like the window itself.
        window
            .run_on_main_thread(move || unsafe {
                let parent_hwnd = parent as HWND;
                if IsWindow(parent_hwnd) == 0 {
                    return;
                }
                let dpi = GetDpiForWindow(parent_hwnd);
                let (x, y) = (scaled(bounds.x, dpi), scaled(bounds.y, dpi));
                let (width, height) = (scaled(bounds.width, dpi).max(1), scaled(bounds.height, dpi).max(1));

                let mut overlays = OVERLAYS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                let existing = overlays.iter().find(|(window, _)| *window == parent).map(|(_, overlay)| *overlay);
                if let Some(overlay) = existing.filter(|overlay| IsWindow(*overlay as HWND) != 0) {
                    // A null `hWndInsertAfter` is `HWND_TOP`: keeps the overlay above the webview.
                    SetWindowPos(overlay as HWND, std::ptr::null_mut(), x, y, width, height, SWP_NOACTIVATE);
                    return;
                }
                overlays.retain(|(window, _)| *window != parent);

                let overlay = CreateWindowExW(
                    0,
                    class_name().as_ptr(),
                    std::ptr::null(),
                    WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                    x,
                    y,
                    width,
                    height,
                    parent_hwnd,
                    std::ptr::null_mut(),
                    GetModuleHandleW(std::ptr::null()),
                    std::ptr::null(),
                );
                if overlay.is_null() {
                    log::error!("[snap-overlay] CreateWindowExW failed: {}", std::io::Error::last_os_error());
                    return;
                }
                let label = emitter.label().to_string();
                let state = Box::new(OverlayState {
                    hovering: false,
                    emit: Box::new(move |event| {
                        if let Err(error) = emitter.emit_to(label.as_str(), event, ()) {
                            log::warn!("[snap-overlay] could not send {event}: {error}");
                        }
                    }),
                });
                SetWindowLongPtrW(overlay, GWLP_USERDATA, Box::into_raw(state) as isize);
                overlays.push((parent, overlay as isize));
                log::debug!("[snap-overlay] created at {x},{y} {width}x{height} (dpi {dpi})");
            })
            .map_err(|error| error.to_string())
    }

    pub fn remove<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
        let parent = window_handle(window)?;
        window
            .run_on_main_thread(move || unsafe {
                let mut overlays = OVERLAYS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                let Some(index) = overlays.iter().position(|(window, _)| *window == parent) else {
                    return;
                };
                let (_, overlay) = overlays.remove(index);
                if IsWindow(overlay as HWND) != 0 {
                    DestroyWindow(overlay as HWND);
                }
                log::debug!("[snap-overlay] removed");
            })
            .map_err(|error| error.to_string())
    }

    unsafe extern "system" fn overlay_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        unsafe {
            let state = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut OverlayState;
            match message {
                // The whole point: Windows shows Snap Layouts while the pointer rests on a "maximise button".
                WM_NCHITTEST => {
                    if let Some(state) = state.as_mut()
                        && !state.hovering
                    {
                        state.hovering = true;
                        (state.emit)("snap-overlay://enter");
                        let mut track = TRACKMOUSEEVENT {
                            cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                            dwFlags: TME_LEAVE | TME_NONCLIENT,
                            hwndTrack: hwnd,
                            dwHoverTime: 0,
                        };
                        TrackMouseEvent(&mut track);
                    }
                    return HTMAXBUTTON as LRESULT;
                }
                WM_NCMOUSELEAVE => {
                    if let Some(state) = state.as_mut() {
                        state.hovering = false;
                        (state.emit)("snap-overlay://leave");
                    }
                    return 0;
                }
                // Handled here rather than by `DefWindowProcW`, whose own button tracking would act on the
                // overlay instead of the window. A double click is a second press.
                WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK if wparam == HTMAXBUTTON as WPARAM => {
                    if let Some(state) = state.as_ref() {
                        (state.emit)("snap-overlay://press");
                    }
                    return 0;
                }
                WM_NCLBUTTONUP if wparam == HTMAXBUTTON as WPARAM => {
                    if let Some(state) = state.as_ref() {
                        (state.emit)("snap-overlay://click");
                    }
                    return 0;
                }
                WM_SETCURSOR => {
                    SetCursor(LoadCursorW(std::ptr::null_mut(), IDC_ARROW));
                    return 1;
                }
                // Paints nothing, so the page's own button shows through.
                WM_ERASEBKGND => return 1,
                WM_PAINT => {
                    ValidateRect(hwnd, std::ptr::null());
                    return 0;
                }
                WM_NCDESTROY => {
                    SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                    if !state.is_null() {
                        drop(Box::from_raw(state));
                    }
                }
                _ => {}
            }
            DefWindowProcW(hwnd, message, wparam, lparam)
        }
    }
}
