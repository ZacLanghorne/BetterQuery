use tauri::{Theme, WebviewWindow};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowTitleBarColors {
    pub dark_mode: bool,
    pub caption_colorref: u32,
    pub text_colorref: u32,
    pub border_colorref: u32,
}

/// Converts 8-bit RGB channels into a Win32 `COLORREF` (`0x00BBGGRR`).
pub const fn rgb_to_colorref(r: u8, g: u8, b: u8) -> u32 {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
}

pub fn colors_for_effective_theme(theme: &str) -> WindowTitleBarColors {
    match theme.trim().to_ascii_lowercase().as_str() {
        "light" => WindowTitleBarColors {
            dark_mode: false,
            // Matches globals.css light mode: zinc-950 (#ffffff), zinc-100 (#09090b), zinc-700 (#d4d4d8)
            caption_colorref: rgb_to_colorref(0xff, 0xff, 0xff),
            text_colorref: rgb_to_colorref(0x09, 0x09, 0x0b),
            border_colorref: rgb_to_colorref(0xd4, 0xd4, 0xd8),
        },
        "dark-modern" => WindowTitleBarColors {
            dark_mode: true,
            // Matches globals.css dark-modern: zinc-950 (#181818), zinc-100 (#f0f0f0), zinc-800 (#2b2b2b)
            caption_colorref: rgb_to_colorref(0x18, 0x18, 0x18),
            text_colorref: rgb_to_colorref(0xf0, 0xf0, 0xf0),
            border_colorref: rgb_to_colorref(0x2b, 0x2b, 0x2b),
        },
        _ => WindowTitleBarColors {
            dark_mode: true,
            // Matches Tailwind default dark: zinc-950 (#09090b), zinc-100 (#f4f4f5), zinc-800 (#27272a)
            caption_colorref: rgb_to_colorref(0x09, 0x09, 0x0b),
            text_colorref: rgb_to_colorref(0xf4, 0xf4, 0xf5),
            border_colorref: rgb_to_colorref(0x27, 0x27, 0x2a),
        },
    }
}

#[cfg(windows)]
mod win_dwm {
    use super::WindowTitleBarColors;
    use std::ffi::c_void;
    use std::mem::size_of;
    use tauri::WebviewWindow;

    const DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1: u32 = 19;
    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWA_TEXT_COLOR: u32 = 36;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut c_void,
            dw_attribute: u32,
            pv_attribute: *const c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    pub fn apply(window: &WebviewWindow, colors: WindowTitleBarColors) {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let raw_hwnd = hwnd.0;
        if raw_hwnd.is_null() {
            return;
        }

        let dark: i32 = if colors.dark_mode { 1 } else { 0 };
        unsafe {
            let hr = DwmSetWindowAttribute(
                raw_hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                (&dark as *const i32).cast::<c_void>(),
                size_of::<i32>() as u32,
            );
            if hr != 0 {
                let _ = DwmSetWindowAttribute(
                    raw_hwnd,
                    DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1,
                    (&dark as *const i32).cast::<c_void>(),
                    size_of::<i32>() as u32,
                );
            }

            // Windows 11 builds (22000+) support explicit caption, text, and border colors;
            // older builds return non-zero HRESULTs which are safely ignored.
            let _ = DwmSetWindowAttribute(
                raw_hwnd,
                DWMWA_CAPTION_COLOR,
                (&colors.caption_colorref as *const u32).cast::<c_void>(),
                size_of::<u32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                raw_hwnd,
                DWMWA_TEXT_COLOR,
                (&colors.text_colorref as *const u32).cast::<c_void>(),
                size_of::<u32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                raw_hwnd,
                DWMWA_BORDER_COLOR,
                (&colors.border_colorref as *const u32).cast::<c_void>(),
                size_of::<u32>() as u32,
            );
        }
    }
}

pub fn apply_window_theme(window: &WebviewWindow, effective_theme: &str) {
    let colors = colors_for_effective_theme(effective_theme);
    let tauri_theme = if colors.dark_mode {
        Theme::Dark
    } else {
        Theme::Light
    };
    let _ = window.set_theme(Some(tauri_theme));

    #[cfg(windows)]
    win_dwm::apply(window, colors);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_rgb_to_win32_colorref() {
        assert_eq!(rgb_to_colorref(0x09, 0x09, 0x0b), 0x000b_0909);
        assert_eq!(rgb_to_colorref(0xff, 0xff, 0xff), 0x00ff_ffff);
        assert_eq!(rgb_to_colorref(0x18, 0x18, 0x18), 0x0018_1818);
    }

    #[test]
    fn maps_effective_themes_to_title_bar_colors() {
        let dark = colors_for_effective_theme("dark");
        assert!(dark.dark_mode);
        assert_eq!(dark.caption_colorref, rgb_to_colorref(0x09, 0x09, 0x0b));

        let modern = colors_for_effective_theme("dark-modern");
        assert!(modern.dark_mode);
        assert_eq!(modern.caption_colorref, rgb_to_colorref(0x18, 0x18, 0x18));

        let light = colors_for_effective_theme("light");
        assert!(!light.dark_mode);
        assert_eq!(light.caption_colorref, rgb_to_colorref(0xff, 0xff, 0xff));
        assert_eq!(light.text_colorref, rgb_to_colorref(0x09, 0x09, 0x0b));

        let fallback = colors_for_effective_theme("system");
        assert_eq!(fallback, dark);
    }
}
