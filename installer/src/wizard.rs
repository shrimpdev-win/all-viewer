use crate::{
    payload::{self, Failure, Progress, CANCELLED, NEWER_INSTALLED},
    platform::{self, Lang},
};
use serde::{Deserialize, Serialize};
use std::{
    error::Error,
    time::{Duration, Instant},
};
use tao::{
    dpi::{PhysicalPosition, PhysicalSize},
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    platform::{
        run_return::EventLoopExtRunReturn,
        windows::{IconExtWindows, WindowExtWindows},
    },
    window::{Icon, WindowBuilder},
};
use wry::{NewWindowResponse, WebContext, WebViewBuilder, WebViewBuilderExtWindows};

// Keep in sync with the fixed layout in wizard.css.
pub const WINDOW_WIDTH: f64 = 424.0;
pub const WINDOW_HEIGHT: f64 = 540.0;

#[derive(Deserialize, Debug)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Action {
    // Empty struct variants, not unit variants: serde only applies deny_unknown_fields
    // to variants that have a field list.
    Close {},
    Drag {},
    FitSize { css_width: f64, css_height: f64 },
    Install { desktop_shortcut: bool, lang: Lang },
    RetryOptions { desktop_shortcut: bool, lang: Lang },
    Launch {},
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BootConfig<'a> {
    lang: Lang,
    theme: &'a str,
    version: &'a str,
    installed_version: Option<&'a str>,
    path: &'a str,
    newer_installed: bool,
    desktop_shortcut: bool,
}

enum Update {
    User(Action),
    Stage(Progress),
    InstallDone(Result<i32, Failure>),
    OptionsDone(Result<(), Failure>),
}

fn escape_markup(json: String) -> String {
    json.replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029")
}

fn literal(value: &str) -> String {
    escape_markup(serde_json::to_string(value).expect("strings are serializable"))
}

fn json_literal<T: Serialize>(value: &T) -> String {
    escape_markup(serde_json::to_string(value).expect("config is serializable"))
}

fn html(config: &BootConfig<'_>) -> String {
    include_str!("wizard.html")
        .replace(
            "__ICON__",
            include_str!(concat!(env!("OUT_DIR"), "/mark.txt")),
        )
        .replace("__CSS__", include_str!("wizard.css"))
        .replace("__JS__", include_str!("wizard.js"))
        .replace("__BOOT__", &json_literal(config))
}

// WebView2 reports NavigateToString as either about:blank or an HTML data URL.
// Only the first navigation, initiated by with_html, may load a document.
fn initial_document() -> impl Fn(String) -> bool {
    use std::sync::atomic::{AtomicBool, Ordering};
    let pending = AtomicBool::new(true);
    move |url| {
        pending.swap(false, Ordering::Relaxed)
            && (url == "about:blank" || url.starts_with("data:text/html;charset=utf-8"))
    }
}

pub fn run() -> Result<i32, Box<dyn Error>> {
    let path = platform::install_dir().ok_or("LocalAppData unavailable")?;
    let installed_ver = platform::installed_version();
    let dark = platform::system_dark_mode();
    // An upgrade keeps the Desktop shortcut as it is; a fresh install leaves it opt-in.
    let default_desktop = installed_ver.is_some() && platform::existing_desktop_shortcut();
    let path_string = path.to_string_lossy().into_owned();
    let config = BootConfig {
        lang: platform::preferred_language(),
        theme: if dark { "dark" } else { "light" },
        version: env!("CARGO_PKG_VERSION"),
        installed_version: installed_ver.as_deref(),
        path: &path_string,
        newer_installed: payload::newer_installed(
            installed_ver.as_deref(),
            env!("CARGO_PKG_VERSION"),
        ),
        desktop_shortcut: default_desktop,
    };

    let profile = platform::TempDir::webview()?;
    let mut events = EventLoopBuilder::<Update>::with_user_event().build();
    let target = platform::cursor_monitor();
    let mut builder = WindowBuilder::new()
        .with_title("All Viewer Setup")
        .with_window_icon(Icon::from_resource(32512, None).ok())
        .with_decorations(false)
        .with_resizable(false)
        .with_maximizable(false)
        .with_visible(false);
    if let Some(m) = target {
        let (pw, ph) = m.physical_size(WINDOW_WIDTH, WINDOW_HEIGHT);
        let (px, py) = m.centered_position(pw, ph);
        builder = builder
            .with_inner_size(PhysicalSize::new(pw, ph))
            .with_position(PhysicalPosition::new(px, py));
    } else {
        builder =
            builder.with_inner_size(PhysicalSize::new(WINDOW_WIDTH as u32, WINDOW_HEIGHT as u32));
    }
    let window = builder.build(&events)?;

    // Synchronously align the initial client rect to the actual monitor DPI before creating
    // WebView2; once WebView2 paints, Action::FitSize locks the client rect to exact CSS pixels.
    let mut last_scale = window.scale_factor();
    let exact_w = (WINDOW_WIDTH * last_scale).round().max(1.0) as i32;
    let exact_h = (WINDOW_HEIGHT * last_scale).round().max(1.0) as i32;
    platform::resize_and_center_client(window.hwnd(), exact_w, exact_h, true);
    platform::style_window(window.hwnd(), dark);

    // --bg in wizard.css, so nothing flashes before the first paint.
    let bg = if dark {
        (24, 27, 36, 255)
    } else {
        (247, 248, 251, 255)
    };
    let mut context = WebContext::new(Some(profile.path().to_owned()));
    let sender = events.create_proxy();
    let view = WebViewBuilder::new_with_web_context(&mut context)
        .with_html(html(&config))
        .with_background_color(bg)
        .with_devtools(false)
        .with_browser_extensions_enabled(false)
        .with_hotkeys_zoom(false)
        .with_browser_accelerator_keys(false)
        .with_default_context_menus(false)
        .with_navigation_handler(initial_document())
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_ipc_handler(move |ipc| {
            if ipc.body().len() <= 256 {
                if let Ok(action) = serde_json::from_str::<Action>(ipc.body()) {
                    let _ = sender.send_event(Update::User(action));
                }
            }
        })
        .build(&window)?;

    let mut shown = false;
    let show_deadline = Instant::now() + Duration::from_millis(1200);
    let mut fit_passes = 0u8;
    let mut busy = false;
    let mut nsis_installed = false;
    let mut fully_done = false;
    let mut launched = false;
    let mut exit = 1602;
    let notify = |stage: &str, code: i32| {
        let _ = view.evaluate_script(&format!("window.setupUpdate({}, {code})", literal(stage)));
    };
    let mut worker: Option<std::thread::JoinHandle<()>> = None;
    let updates = events.create_proxy();

    events.run_return(|event, _, flow| {
        *flow = if shown {
            ControlFlow::Wait
        } else {
            ControlFlow::WaitUntil(show_deadline)
        };
        if !shown && Instant::now() >= show_deadline {
            window.set_visible(true);
            shown = true;
            *flow = ControlFlow::Wait;
        }
        match event {
            Event::UserEvent(Update::User(Action::FitSize {
                css_width,
                css_height,
            })) => {
                if fit_passes < 6 {
                    if let Some((cur_w, cur_h)) = platform::client_size(window.hwnd()) {
                        if let Some((want_w, want_h)) = platform::fit_physical_size(
                            cur_w,
                            cur_h,
                            css_width,
                            css_height,
                            WINDOW_WIDTH,
                            WINDOW_HEIGHT,
                        ) {
                            fit_passes += 1;
                            platform::resize_and_center_client(
                                window.hwnd(),
                                want_w,
                                want_h,
                                !shown,
                            );
                        }
                    }
                }
                if !shown {
                    window.set_visible(true);
                    shown = true;
                    *flow = ControlFlow::Wait;
                }
            }
            Event::WindowEvent {
                event:
                    WindowEvent::ScaleFactorChanged {
                        scale_factor,
                        new_inner_size,
                    },
                ..
            } => {
                last_scale = scale_factor;
                fit_passes = 0;
                *new_inner_size = PhysicalSize::new(
                    (WINDOW_WIDTH * scale_factor).round().max(1.0) as u32,
                    (WINDOW_HEIGHT * scale_factor).round().max(1.0) as u32,
                );
                let _ = view.evaluate_script("window.recheckFit && window.recheckFit()");
            }
            Event::WindowEvent {
                event: WindowEvent::Moved(_),
                ..
            } => {
                let sf = window.scale_factor();
                if (sf - last_scale).abs() > 0.01 {
                    last_scale = sf;
                    fit_passes = 0;
                    let _ = view.evaluate_script("window.recheckFit && window.recheckFit()");
                }
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            }
            | Event::UserEvent(Update::User(Action::Close {}))
                if !busy =>
            {
                *flow = ControlFlow::Exit
            }
            Event::UserEvent(Update::User(Action::Drag {})) => {
                let _ = window.drag_window();
            }
            Event::UserEvent(Update::User(Action::Launch {})) if fully_done && !launched => {
                if platform::launch() {
                    launched = true;
                    *flow = ControlFlow::Exit;
                } else {
                    notify("launchError", 0);
                }
            }
            Event::UserEvent(Update::User(Action::Install {
                desktop_shortcut,
                lang,
            })) if !busy && !fully_done => {
                busy = true;
                notify("verify", 0);
                let proxy = updates.clone();
                let options = payload::Options {
                    desktop_shortcut,
                    language: lang,
                };
                if let Some(prev) = worker.take() {
                    let _ = prev.join();
                }
                match std::thread::Builder::new()
                    .name("all-viewer-setup".into())
                    .spawn(move || {
                        let result = payload::install(options, |p| {
                            let _ = proxy.send_event(Update::Stage(p));
                        });
                        let _ = proxy.send_event(Update::InstallDone(result));
                    }) {
                    Ok(handle) => worker = Some(handle),
                    Err(_) => {
                        busy = false;
                        exit = 1603;
                        notify("failed", exit);
                    }
                }
            }
            Event::UserEvent(Update::User(Action::RetryOptions {
                desktop_shortcut,
                lang,
            })) if !busy && nsis_installed && !fully_done => {
                busy = true;
                notify("options", 0);
                let proxy = updates.clone();
                let options = payload::Options {
                    desktop_shortcut,
                    language: lang,
                };
                if let Some(prev) = worker.take() {
                    let _ = prev.join();
                }
                match std::thread::Builder::new()
                    .name("all-viewer-options".into())
                    .spawn(move || {
                        let result = payload::apply_options(options);
                        let _ = proxy.send_event(Update::OptionsDone(result));
                    }) {
                    Ok(handle) => worker = Some(handle),
                    Err(_) => {
                        busy = false;
                        exit = 1603;
                        notify("optionsError", exit);
                    }
                }
            }
            Event::UserEvent(Update::Stage(phase)) => notify(
                match phase {
                    Progress::Verify => "verify",
                    Progress::Installing => "installing",
                    Progress::Options => "options",
                },
                0,
            ),
            Event::UserEvent(Update::InstallDone(result)) => {
                busy = false;
                exit = result.unwrap_or_else(Failure::code);
                match result {
                    Ok(0) => {
                        nsis_installed = true;
                        fully_done = true;
                        notify("done", 0);
                    }
                    Ok(CANCELLED) => {
                        notify("cancelled", 0);
                    }
                    Err(Failure::Options) => {
                        nsis_installed = true;
                        notify("optionsError", exit);
                    }
                    Err(Failure::Missing) => notify("missing", exit),
                    Err(Failure::Integrity) => notify("integrity", exit),
                    Err(Failure::Extract) => notify("extract", exit),
                    Err(Failure::Start) => notify("startError", exit),
                    Err(Failure::Failed(NEWER_INSTALLED)) => notify("newer", exit),
                    _ => notify("failed", exit),
                }
            }
            Event::UserEvent(Update::OptionsDone(result)) => {
                busy = false;
                match result {
                    Ok(()) => {
                        fully_done = true;
                        exit = 0;
                        notify("done", 0);
                    }
                    Err(err) => {
                        exit = err.code();
                        notify("optionsError", exit);
                    }
                }
            }
            _ => {}
        }
    });

    if let Some(handle) = worker {
        let _ = handle.join();
    }
    drop(view);
    drop(context);
    drop(window);
    drop(events);
    drop(profile);
    Ok(exit)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_embedded_initial_navigation_is_allowed() {
        for first in ["about:blank", "data:text/html;charset=utf-8;base64,WA=="] {
            let allow = initial_document();
            assert!(allow(first.into()));
            assert!(!allow(first.into()));
            assert!(!allow("https://example.org/".into()));
        }
        for blocked in [
            "file:///setup",
            "https://example.org/",
            "javascript:alert(1)",
        ] {
            assert!(!initial_document()(blocked.into()));
        }
    }

    #[test]
    fn html_and_js_literals_never_interpolate_markup() {
        let attack = "</script><script>&\\\"\n\u{2028}\u{2029}";
        let value = literal(attack);
        assert_eq!(serde_json::from_str::<String>(&value).unwrap(), attack);
        assert!(!value.contains(['<', '>', '&', '\n', '\u{2028}', '\u{2029}']));
        let cfg = BootConfig {
            lang: Lang::Ko,
            theme: "light",
            version: "2.6.1",
            installed_version: Some(attack),
            path: attack,
            newer_installed: false,
            desktop_shortcut: false,
        };
        let page = html(&cfg);
        assert_eq!(page.matches("</script>").count(), 1);
        for placeholder in ["__BOOT__", "__ICON__", "__CSS__", "__JS__"] {
            assert!(!page.contains(placeholder), "{placeholder}");
        }
        assert!(page.contains(r#""lang":"ko""#));
    }

    #[test]
    fn the_page_cannot_load_or_reach_anything_external() {
        let page = include_str!("wizard.html");
        assert!(page.contains(
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; \
             img-src data:; base-uri 'none'; form-action 'none'"
        ));
        let assets = [page, include_str!("wizard.css"), include_str!("wizard.js")];
        for asset in assets {
            for external in ["http://", "https://", "<a ", "url(", "@import", "fetch("] {
                assert!(!asset.contains(external), "{external}");
            }
        }
    }

    #[test]
    fn every_language_defines_the_same_labels() {
        let script = include_str!("wizard.js");
        let keys = |lang: &str| -> Vec<&str> {
            let heading = format!("    {lang}: {{");
            script
                .lines()
                .skip_while(|line| *line != heading)
                .skip(1)
                .take_while(|line| line.trim() != "},")
                .map(|line| line.trim().split(':').next().unwrap())
                .collect()
        };
        let korean = keys("ko");
        assert!(korean.len() > 20);
        for lang in ["en", "zh", "ja"] {
            assert_eq!(keys(lang), korean, "{lang}");
        }
    }

    #[test]
    fn only_typed_choices_cross_ipc() {
        assert!(matches!(
            serde_json::from_str::<Action>(
                r#"{"action":"fitSize","cssWidth":564,"cssHeight":678}"#
            ),
            Ok(Action::FitSize {
                css_width,
                css_height
            }) if (css_width - 564.0).abs() < 0.1 && (css_height - 678.0).abs() < 0.1
        ));
        assert!(matches!(
            serde_json::from_str::<Action>(
                r#"{"action":"install","desktopShortcut":true,"lang":"ko"}"#
            ),
            Ok(Action::Install {
                desktop_shortcut: true,
                lang: Lang::Ko
            })
        ));
        assert!(matches!(
            serde_json::from_str::<Action>(
                r#"{"action":"retryOptions","desktopShortcut":false,"lang":"zh"}"#
            ),
            Ok(Action::RetryOptions {
                desktop_shortcut: false,
                lang: Lang::Zh
            })
        ));
        assert!(matches!(
            serde_json::from_str::<Action>(r#"{"action":"launch"}"#),
            Ok(Action::Launch {})
        ));
        for input in [
            r#"{"action":"install"}"#,
            r#"{"action":"install","desktopShortcut":true}"#,
            r#"{"action":"install","desktopShortcut":true,"lang":"fr"}"#,
            r#"{"action":"install","desktopShortcut":true,"lang":"ko","args":"/S"}"#,
            r#"{"action":"launch","path":"C:\\evil.exe"}"#,
            r#"{"action":"close","force":true}"#,
            r#"{"action":"drag","x":1}"#,
            r#"{"action":"exec"}"#,
        ] {
            assert!(serde_json::from_str::<Action>(input).is_err(), "{input}");
        }
    }
}
