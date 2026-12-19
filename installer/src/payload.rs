use crate::platform::{self, Lang, TempDir};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    fs::File,
    io::{self, Write},
    process::Command,
};

include!(concat!(env!("OUT_DIR"), "/payload.rs"));

static PAYLOAD: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/payload.bin"));

pub const CANCELLED: i32 = 1223;
/// ERROR_PRODUCT_VERSION: a newer All Viewer is already installed.
pub const NEWER_INSTALLED: i32 = 1638;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    Missing,
    InvalidArgs,
    Extract,
    Integrity,
    Start,
    Failed(i32),
    Options,
}

impl Failure {
    pub fn code(self) -> i32 {
        match self {
            Self::Missing => 2,
            Self::InvalidArgs => 87,
            Self::Extract => 110,
            Self::Integrity => 23,
            Self::Start => 193,
            Self::Failed(code) => code,
            Self::Options => 1603,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Progress {
    Verify,
    Installing,
    Options,
}

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
pub struct Options {
    pub desktop_shortcut: bool,
    pub language: Lang,
}

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
struct HeadlessArgs {
    no_shortcuts: bool,
    update_mode: bool,
    relaunch: bool,
    desktop_shortcut: Option<bool>,
}

impl HeadlessArgs {
    fn parse(args: &[OsString]) -> Result<Self, Failure> {
        let mut parsed = Self::default();
        for arg in args {
            match arg.to_str() {
                Some("/NS") if !parsed.no_shortcuts => parsed.no_shortcuts = true,
                Some("/UPDATE") if !parsed.update_mode => parsed.update_mode = true,
                Some("/R") if !parsed.relaunch => parsed.relaunch = true,
                Some("/AV_DESKTOP=1") if parsed.desktop_shortcut.is_none() => {
                    parsed.desktop_shortcut = Some(true)
                }
                Some("/AV_DESKTOP=0") if parsed.desktop_shortcut.is_none() => {
                    parsed.desktop_shortcut = Some(false)
                }
                _ => return Err(Failure::InvalidArgs),
            }
        }
        if parsed.no_shortcuts && parsed.desktop_shortcut.is_some() {
            return Err(Failure::InvalidArgs);
        }
        Ok(parsed)
    }

    fn nsis_args(self) -> Vec<&'static str> {
        let mut args = vec!["/S"];
        if self.no_shortcuts || self.desktop_shortcut.is_some() {
            args.push("/NS");
        }
        if self.update_mode {
            args.push("/UPDATE");
        }
        if self.relaunch {
            args.push("/R");
        }
        args
    }
}

pub fn newer_installed(installed: Option<&str>, candidate: &str) -> bool {
    fn components(s: &str) -> Option<[u32; 4]> {
        let mut parts = [0; 4];
        for (i, num) in s
            .trim()
            .trim_start_matches('v')
            .split(['-', '+'])
            .next()?
            .split('.')
            .enumerate()
        {
            *parts.get_mut(i)? = num.parse().ok()?;
        }
        Some(parts)
    }
    matches!((installed.and_then(components), components(candidate)), (Some(old), Some(new)) if old > new)
}

pub fn headless(args: &[OsString]) -> Option<Result<i32, Failure>> {
    let is_silent = |a: &OsString| a == "/S" || a == "--silent";
    if !args.iter().any(is_silent) {
        return None;
    }
    let rest: Vec<_> = args.iter().filter(|a| !is_silent(a)).cloned().collect();
    Some(HeadlessArgs::parse(&rest).and_then(run_silent))
}

fn verify(mut input: impl io::Read, expected_hash: &str) -> Result<(), Failure> {
    let mut sha = Sha256::new();
    io::copy(&mut input, &mut sha).map_err(|_| Failure::Extract)?;
    if format!("{:x}", sha.finalize()) != expected_hash {
        return Err(Failure::Integrity);
    }
    Ok(())
}

/// The staged payload and the read lock that has pinned it since verification.
type Staged = (TempDir, File);

fn stage_and_verify() -> Result<Staged, Failure> {
    if HAS_PAYLOAD
        && newer_installed(
            platform::installed_version().as_deref(),
            env!("CARGO_PKG_VERSION"),
        )
    {
        return Err(Failure::Failed(NEWER_INSTALLED));
    }
    if !HAS_PAYLOAD {
        return Err(Failure::Missing);
    }
    if PAYLOAD.len() as u64 != PAYLOAD_BYTES {
        return Err(Failure::Integrity);
    }
    let mut dir = TempDir::staging().map_err(|_| Failure::Extract)?;
    {
        let mut file = dir.create_payload().map_err(|_| Failure::Extract)?;
        file.write_all(PAYLOAD)
            .and_then(|_| file.sync_all())
            .map_err(|_| Failure::Extract)?;
    }
    let mut image = dir.lock_payload().map_err(|_| Failure::Integrity)?;
    verify(&mut image, PAYLOAD_SHA256)?;
    Ok((dir, image))
}

fn run_staged((mut dir, image): Staged, nsis_args: &[&str]) -> Result<i32, Failure> {
    // The NSIS hook moves the 2.0.0-2.2.0 install record only when its own UI opens.
    // Best effort: without it a silent run still installs, into the default folder.
    let _ = platform::migrate_legacy_install_key();
    let mut command = Command::new(dir.payload_path());
    command.current_dir(dir.path()).args(nsis_args);
    let launch_guard = dir.lock_payload().map_err(|_| Failure::Integrity)?;
    let mut child = command.spawn().map_err(|_| Failure::Start)?;
    drop(launch_guard);
    let status = child.wait().map_err(|_| Failure::Failed(1603))?;
    drop(image);
    drop(dir);
    Ok(status.code().unwrap_or(1603))
}

fn run_silent(args: HeadlessArgs) -> Result<i32, Failure> {
    let code = run_staged(stage_and_verify()?, &args.nsis_args())?;
    if code != 0 {
        return Ok(code);
    }
    if let Some(desktop) = args.desktop_shortcut {
        let exe = platform::installed_exe().ok_or(Failure::Options)?;
        platform::apply_shortcuts(&exe, desktop).map_err(|_| Failure::Options)?;
    }
    Ok(0)
}

pub fn install(options: Options, progress: impl Fn(Progress)) -> Result<i32, Failure> {
    progress(Progress::Verify);
    let staged = stage_and_verify()?;
    progress(Progress::Installing);
    // Use /S /NS so NSIS performs the silent install or upgrade, and this wrapper applies
    // the exact Start Menu and Desktop choices. /UPDATE keeps the upgrade in place.
    let mut nsis_args = vec!["/S", "/NS"];
    if platform::installed_version().is_some() {
        nsis_args.push("/UPDATE");
    }
    let code = run_staged(staged, &nsis_args)?;
    if code == CANCELLED {
        return Ok(CANCELLED);
    }
    if code != 0 {
        return Err(Failure::Failed(code));
    }
    progress(Progress::Options);
    apply_options(options)?;
    Ok(0)
}

pub fn apply_options(options: Options) -> Result<(), Failure> {
    let exe = platform::installed_exe().ok_or(Failure::Options)?;
    if !exe.is_file() {
        return Err(Failure::Options);
    }
    platform::apply_shortcuts(&exe, options.desktop_shortcut).map_err(|_| Failure::Options)?;
    // Only the uninstaller's display language depends on this.
    let _ = platform::remember_language(options.language);
    Ok(())
}

pub fn run_fallback_nsis() -> Result<i32, Failure> {
    run_staged(stage_and_verify()?, &[])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_downgrade_a_newer_installation() {
        assert!(newer_installed(Some("2.10.0"), "2.6.1"));
        assert!(newer_installed(Some("3.0.0"), "2.6.1"));
        assert!(newer_installed(Some("2.6.1.1"), "2.6.1"));
        assert!(!newer_installed(Some("2.6.1.0"), "2.6.1"));
        assert!(!newer_installed(Some("2.6.0"), "2.6.1"));
        assert!(!newer_installed(Some("2.0.0"), "2.6.1"));
        assert!(!newer_installed(Some("unknown"), "2.6.1"));
        assert!(!newer_installed(None, "2.6.1"));
    }

    #[test]
    fn exact_bytes_and_embedded_digest() {
        let expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        verify(&b"abc"[..], expected).unwrap();
        assert_eq!(verify(&b"abd"[..], expected), Err(Failure::Integrity));
        assert_eq!(HAS_PAYLOAD, !PAYLOAD.is_empty());
        if HAS_PAYLOAD {
            verify(PAYLOAD, PAYLOAD_SHA256).unwrap();
        } else {
            assert_eq!(install(Options::default(), |_| {}), Err(Failure::Missing));
            assert_eq!(run_fallback_nsis(), Err(Failure::Missing));
        }
    }

    #[test]
    fn headless_flags_are_strictly_allowlisted() {
        assert_eq!(headless(&[]), None);
        assert_eq!(headless(&["/NS".into()]), None);
        assert_eq!(
            headless(&["/S".into(), "/NS".into(), "/AV_DESKTOP=1".into()]),
            Some(Err(Failure::InvalidArgs))
        );
        for bad in ["/D=C:\\other", "--evil", "/AV_DESKTOP=2", "/ARGS", "/P", ""] {
            assert_eq!(
                headless(&["/S".into(), bad.into()]),
                Some(Err(Failure::InvalidArgs))
            );
        }
        assert_eq!(
            headless(&["/S".into(), "/NS".into(), "/NS".into()]),
            Some(Err(Failure::InvalidArgs))
        );
        if !HAS_PAYLOAD {
            for silent in ["/S", "--silent"] {
                assert_eq!(
                    headless(&[silent.into(), "/AV_DESKTOP=0".into()]),
                    Some(Err(Failure::Missing))
                );
            }
        }
    }

    #[test]
    fn silent_runs_only_pass_known_nsis_switches() {
        let parse = |args: &[&str]| {
            let args: Vec<OsString> = args.iter().map(Into::into).collect();
            HeadlessArgs::parse(&args).unwrap().nsis_args()
        };
        assert_eq!(parse(&[]), ["/S"]);
        assert_eq!(parse(&["/NS"]), ["/S", "/NS"]);
        assert_eq!(parse(&["/AV_DESKTOP=0"]), ["/S", "/NS"]);
        assert_eq!(
            parse(&["/R", "/UPDATE", "/AV_DESKTOP=1"]),
            ["/S", "/NS", "/UPDATE", "/R"]
        );
    }
}
