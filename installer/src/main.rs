#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod payload;
mod platform;
mod wizard;

use std::ffi::OsStr;

/// ERROR_INSTALL_ALREADY_RUNNING
const ALREADY_RUNNING: i32 = 1618;

// WebView2 reads debugger, profile, browser and argument overrides from WEBVIEW2_* variables.
fn webview2_override(key: &OsStr) -> bool {
    key.to_string_lossy()
        .to_ascii_uppercase()
        .starts_with("WEBVIEW2_")
}

fn interactive() -> i32 {
    // One interactive setup window per session, like the NSIS branding hook.
    let Some(instance) = platform::SetupInstance::acquire() else {
        platform::already_running();
        return ALREADY_RUNNING;
    };
    match wizard::run() {
        Ok(code) => code,
        Err(_) => {
            // If WebView2 is unavailable, fall back to the verified embedded NSIS UI
            // (which also includes Tauri's WebView2 bootstrapper). That UI takes the
            // same session mutex, so release it first.
            drop(instance);
            match payload::run_fallback_nsis() {
                Ok(code) => code,
                Err(_) => {
                    platform::unavailable();
                    1603
                }
            }
        }
    }
}

fn main() {
    // The wizard owns its WebView2 profile and runtime settings. Never inherit caller
    // overrides, and never pass them on to the installer or the app it starts.
    let overrides: Vec<_> = std::env::vars_os()
        .map(|(key, _)| key)
        .filter(|key| webview2_override(key))
        .collect();
    for key in overrides {
        std::env::remove_var(key);
    }

    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let code = if let Some(result) = payload::headless(&args) {
        result.unwrap_or_else(payload::Failure::code)
    } else {
        interactive()
    };
    std::process::exit(code);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_webview2_override_is_stripped() {
        for key in [
            "WEBVIEW2_USER_DATA_FOLDER",
            "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER",
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "WEBVIEW2_WAIT_FOR_SCRIPT_DEBUGGER",
            "WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER",
            "WEBVIEW2_RELEASE_CHANNEL_PREFERENCE",
            "webview2_additional_browser_arguments",
        ] {
            assert!(webview2_override(OsStr::new(key)), "{key}");
        }
        for key in ["PATH", "LOCALAPPDATA", "WEBVIEW", "MY_WEBVIEW2_FLAG"] {
            assert!(!webview2_override(OsStr::new(key)), "{key}");
        }
    }
}
