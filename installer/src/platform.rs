use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use std::{
    ffi::{c_void, OsStr},
    fs::{self, File, OpenOptions},
    io,
    mem::ManuallyDrop,
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf, Prefix},
    process::Command,
    thread,
    time::Duration,
};
use windows::{
    core::{Interface, GUID, HSTRING, PCWSTR, PWSTR},
    Win32::{
        Foundation::{
            CloseHandle, GetLastError, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, HANDLE, HWND,
            POINT, PROPERTYKEY, RECT,
        },
        Globalization::GetUserDefaultUILanguage,
        Graphics::{
            Dwm::{
                DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE,
                DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
            },
            Gdi::{
                GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, MONITORINFO,
                MONITOR_DEFAULTTONEAREST,
            },
        },
        Security::{
            GetTokenInformation, IsWellKnownSid, TokenElevation, TokenIntegrityLevel,
            WinMediumLabelSid, TOKEN_ELEVATION, TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
        },
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
                StructuredStorage::PROPVARIANT, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
            },
            Threading::{
                CreateMutexW, GetCurrentProcess, OpenProcess, OpenProcessToken,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
            Variant::VT_LPWSTR,
        },
        UI::{
            HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI},
            Shell::{
                FOLDERID_Desktop, FOLDERID_LocalAppData, FOLDERID_Programs, FOLDERID_Windows,
                IShellLinkW, PropertiesSystem::IPropertyStore, SHGetKnownFolderPath, ShellLink,
                KF_FLAG_DEFAULT,
            },
            WindowsAndMessaging::{
                GetClientRect, GetCursorPos, GetShellWindow, GetWindowRect,
                GetWindowThreadProcessId, MessageBoxW, SetWindowPos, MB_ICONERROR,
                MB_ICONINFORMATION, MB_OK, MB_SETFOREGROUND, MB_TOPMOST, MESSAGEBOX_STYLE,
                SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOZORDER,
            },
        },
    },
};

#[link(name = "kernel32")]
extern "system" {
    fn GetFileInformationByHandleEx(file: HANDLE, class: i32, data: *mut c_void, size: u32) -> i32;
    fn SetFileInformationByHandle(file: HANDLE, class: i32, data: *const c_void, size: u32) -> i32;
}

const FILE_READ_ATTRIBUTES: u32 = 0x80;
const FILE_LIST_DIRECTORY: u32 = 1;
const DELETE: u32 = 0x10000;
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x00200000;
const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x02000000;
const FILE_SHARE_READ: u32 = 1;
const FILE_SHARE_WRITE: u32 = 2;
const FILE_SHARE_DELETE: u32 = 4;

// Keep these in sync with src-tauri/tauri.conf.json: Software\<publisher>\<productName>,
// Uninstall\<productName>, identifier and mainBinaryName.
const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\All Viewer";
const INSTALL_KEY: &str = r"Software\All Viewer\All Viewer";
// 2.0.0-2.2.0 were published as "folderpreview" and recorded their folder here.
const LEGACY_INSTALL_KEY: &str = r"Software\folderpreview\All Viewer";
const LANGUAGE_VALUE: &str = "Installer Language";
const THEME_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";
const APP_USER_MODEL_ID: &str = "com.folderpreview.desktop";
const PRODUCT_NAME: &str = "All Viewer";
const SHORTCUT_FILE: &str = "All Viewer.lnk";
const MAIN_EXE: &str = "AllViewer.exe";
const UNINSTALLER: &str = "uninstall.exe";
// Shared with AllViewerGuiInit in src-tauri/installer/branding.nsh.
const SETUP_MUTEX: &str = r"Local\AllViewerSetup";

fn unsafe_path() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "untrusted setup path")
}

fn wide(value: &str) -> Vec<u16> {
    OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

use winreg::{
    enums::{HKEY_CURRENT_USER, KEY_SET_VALUE},
    RegKey,
};

fn hkcu() -> RegKey {
    RegKey::predef(HKEY_CURRENT_USER)
}

fn read_hkcu_string(key: &str, name: Option<&str>) -> Option<String> {
    hkcu()
        .open_subkey(key)
        .ok()?
        .get_value(name.unwrap_or(""))
        .ok()
}

fn read_hkcu_dword(key: &str, name: &str) -> Option<u32> {
    hkcu().open_subkey(key).ok()?.get_value(name).ok()
}

/// Session-wide marker shared with the NSIS UI, so a second double-click never opens
/// another setup window.
pub struct SetupInstance(HANDLE);

impl SetupInstance {
    /// `None` when another interactive setup is already open.
    pub fn acquire() -> Option<Self> {
        Self::named(SETUP_MUTEX)
    }

    fn named(name: &str) -> Option<Self> {
        let name = wide(name);
        // SAFETY: `name` is NUL-terminated and outlives the call; the handle is owned here.
        unsafe {
            match CreateMutexW(None, false, PCWSTR(name.as_ptr())) {
                Ok(handle) if GetLastError() == ERROR_ALREADY_EXISTS => {
                    let _ = CloseHandle(handle);
                    None
                }
                Ok(handle) => Some(Self(handle)),
                // A setup running elevated owns the marker.
                Err(e) if e.code() == ERROR_ACCESS_DENIED.to_hresult() => None,
                // Never block setup on a marker that could not be created.
                Err(_) => Some(Self(HANDLE::default())),
            }
        }
    }
}

impl Drop for SetupInstance {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            // SAFETY: The handle was returned by CreateMutexW and is closed once.
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

pub fn elevated() -> io::Result<bool> {
    let mut token = HANDLE::default();
    let mut elevation = TOKEN_ELEVATION::default();
    let mut len = 0;
    // SAFETY: Query only this process and close the owned token even on error.
    unsafe {
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token)?;
        let result = GetTokenInformation(
            token,
            TokenElevation,
            Some((&raw mut elevation).cast()),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut len,
        );
        let _ = CloseHandle(token);
        result?;
    }
    Ok(elevation.TokenIsElevated != 0)
}

#[repr(C)]
#[derive(Default, PartialEq, Eq, Clone, Copy)]
struct FileId {
    volume: u64,
    id: [u8; 16],
}

impl FileId {
    fn read(file: &File, directory: bool) -> io::Result<Self> {
        let meta = file.metadata()?;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || (directory && !meta.is_dir())
            || (!directory && !meta.is_file())
        {
            return Err(unsafe_path());
        }
        const FILE_ID_INFO: i32 = 18;
        let mut id = Self::default();
        // SAFETY: FILE_ID_INFO is a 64-bit volume serial followed by a 128-bit file ID.
        if unsafe {
            GetFileInformationByHandleEx(
                HANDLE(file.as_raw_handle()),
                FILE_ID_INFO,
                (&raw mut id).cast(),
                size_of::<Self>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(id)
    }

    fn check(self, file: &File, directory: bool) -> io::Result<()> {
        if self != Self::read(file, directory)? {
            return Err(unsafe_path());
        }
        Ok(())
    }
}

fn delete_by_handle(file: &File) -> io::Result<()> {
    const FILE_DISPOSITION_INFO: i32 = 4;
    let delete = 1u8;
    // SAFETY: FILE_DISPOSITION_INFO contains one BOOLEAN.
    if unsafe {
        SetFileInformationByHandle(
            HANDLE(file.as_raw_handle()),
            FILE_DISPOSITION_INFO,
            (&raw const delete).cast(),
            size_of_val(&delete) as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

struct PinnedDir {
    path: PathBuf,
    handle: File,
    id: FileId,
}

impl PinnedDir {
    fn open(path: &Path, access: u32, share: u32) -> io::Result<File> {
        OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES | access)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | share)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
    }

    fn pin(path: PathBuf, owned: bool) -> io::Result<Self> {
        let access = if owned { DELETE } else { FILE_LIST_DIRECTORY };
        let handle = Self::open(&path, access, 0)?;
        let id = FileId::read(&handle, true)?;
        Ok(Self { path, handle, id })
    }

    fn check(&self) -> io::Result<()> {
        let current = Self::open(&self.path, 0, FILE_SHARE_DELETE)?;
        self.id.check(&current, true)
    }

    fn ancestors(root: &Path) -> io::Result<Vec<Self>> {
        let mut parts = root.components();
        let Some(Component::Prefix(prefix)) = parts.next() else {
            return Err(unsafe_path());
        };
        if !matches!(prefix.kind(), Prefix::Disk(_)) || parts.next() != Some(Component::RootDir) {
            return Err(unsafe_path());
        }
        let mut path = PathBuf::from(prefix.as_os_str());
        path.push(r"\");
        let mut pins = vec![Self::pin(path.clone(), false)?];
        for part in parts {
            let Component::Normal(name) = part else {
                return Err(unsafe_path());
            };
            path.push(name);
            pins.push(Self::pin(path.clone(), false)?);
        }
        Ok(pins)
    }
}

pub struct TempDir {
    ancestors: Vec<PinnedDir>,
    dir: PinnedDir,
    payload: Option<FileId>,
    cleanup: bool,
}

impl TempDir {
    pub fn webview() -> io::Result<Self> {
        Self::create(user_temp_root()?, "AllViewerSetup-wv2")
    }

    pub fn staging() -> io::Result<Self> {
        Self::create(user_temp_root()?, "AllViewerSetup")
    }

    fn create(root: PathBuf, prefix: &str) -> io::Result<Self> {
        let ancestors = PinnedDir::ancestors(&root)?;
        let mut random = [0; 16];
        OsRng
            .try_fill_bytes(&mut random)
            .map_err(io::Error::other)?;
        let path = root.join(format!("{prefix}-{:032x}", u128::from_ne_bytes(random)));
        fs::create_dir(&path)?;
        let dir = PinnedDir::pin(path, true)?;
        Ok(Self {
            ancestors,
            dir,
            payload: None,
            cleanup: true,
        })
    }

    pub fn path(&self) -> &Path {
        &self.dir.path
    }

    pub fn payload_path(&self) -> PathBuf {
        self.path().join("all-viewer-nsis-payload.exe")
    }

    fn check_dirs(&self) -> io::Result<()> {
        for parent in &self.ancestors {
            parent.check()?;
        }
        self.dir.check()
    }

    pub fn create_payload(&mut self) -> io::Result<File> {
        self.cleanup = false;
        self.check_dirs()?;
        let writer = OpenOptions::new()
            .write(true)
            .create_new(true)
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(self.payload_path())?;
        self.payload = Some(FileId::read(&writer, false)?);
        self.cleanup = true;
        Ok(writer)
    }

    fn checked_payload(&self, deleting: bool) -> io::Result<File> {
        let mut opts = OpenOptions::new();
        if deleting {
            opts.access_mode(FILE_READ_ATTRIBUTES | DELETE);
        } else {
            opts.read(true);
        }
        let file = opts
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(self.payload_path())?;
        self.payload.ok_or_else(unsafe_path)?.check(&file, false)?;
        Ok(file)
    }

    pub fn lock_payload(&mut self) -> io::Result<File> {
        self.cleanup = false;
        self.check_dirs()?;
        let file = self.checked_payload(false)?;
        self.cleanup = true;
        Ok(file)
    }

    fn remove_profile_contents(&self) -> io::Result<()> {
        for entry in fs::read_dir(self.path())? {
            let entry = entry?;
            let meta = entry.metadata()?;
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err(unsafe_path());
            }
            if meta.is_dir() {
                fs::remove_dir_all(entry.path())?;
            } else {
                fs::remove_file(entry.path())?;
            }
        }
        Ok(())
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        if !self.cleanup {
            return;
        }
        for _ in 0..150 {
            if self.check_dirs().is_err() {
                return;
            }
            if self.payload.is_some() {
                let Ok(file) = self.checked_payload(true) else {
                    return;
                };
                if delete_by_handle(&file).is_ok() {
                    drop(file);
                    let _ = delete_by_handle(&self.dir.handle);
                }
                return;
            }
            match self
                .remove_profile_contents()
                .and_then(|_| delete_by_handle(&self.dir.handle))
            {
                Ok(()) => return,
                Err(e) if e.kind() == io::ErrorKind::InvalidData => return,
                Err(_) => thread::sleep(Duration::from_millis(100)),
            }
        }
    }
}

fn user_temp_root() -> io::Result<PathBuf> {
    // Prefer LocalAppData\Temp directly from SHGetKnownFolderPath so caller TEMP overrides
    // cannot redirect staging to an untrusted or network path.
    if let Some(local) = folder(&FOLDERID_LocalAppData) {
        let temp = local.join("Temp");
        if temp.is_dir() {
            return Ok(temp);
        }
        if fs::create_dir_all(&temp).is_ok() {
            return Ok(temp);
        }
    }
    Ok(std::env::temp_dir())
}

/// The four languages All Viewer and its NSIS package ship.
#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Lang {
    Ko,
    #[default]
    En,
    Zh,
    Ja,
}

impl Lang {
    const ALL: [Self; 4] = [Self::Ko, Self::En, Self::Zh, Self::Ja];

    /// Maps a Windows UI language the way the app maps its locale: every Chinese
    /// variant uses the Simplified Chinese strings, everything unknown uses English.
    pub fn from_langid(id: u16) -> Self {
        match id & 0x3ff {
            0x12 => Self::Ko,
            0x11 => Self::Ja,
            0x04 => Self::Zh,
            _ => Self::En,
        }
    }

    /// Identifier of the NSIS Korean, English, SimpChinese and Japanese string tables.
    fn nsis_id(self) -> u16 {
        match self {
            Self::Ko => 1042,
            Self::En => 1033,
            Self::Zh => 2052,
            Self::Ja => 1041,
        }
    }

    fn from_nsis_id(value: &str) -> Option<Self> {
        let id: u16 = value.trim().parse().ok()?;
        Self::ALL.into_iter().find(|lang| lang.nsis_id() == id)
    }
}

/// A language chosen in an earlier setup wins over the Windows UI language, exactly as
/// the NSIS language dialog reuses its stored choice.
pub fn preferred_language() -> Lang {
    [INSTALL_KEY, LEGACY_INSTALL_KEY]
        .into_iter()
        .find_map(|key| Lang::from_nsis_id(&read_hkcu_string(key, Some(LANGUAGE_VALUE))?))
        // SAFETY: GetUserDefaultUILanguage takes no parameters.
        .unwrap_or_else(|| Lang::from_langid(unsafe { GetUserDefaultUILanguage() }))
}

/// Stores the setup language where the uninstaller looks for it.
pub fn remember_language(language: Lang) -> io::Result<()> {
    hkcu()
        .open_subkey_with_flags(INSTALL_KEY, KEY_SET_VALUE)?
        .set_value(LANGUAGE_VALUE, &language.nsis_id().to_string())
}

pub fn system_dark_mode() -> bool {
    read_hkcu_dword(THEME_KEY, "AppsUseLightTheme").is_some_and(|v| v == 0)
}

fn folder(id: &GUID) -> Option<PathBuf> {
    // SAFETY: The shell allocation is copied before CoTaskMemFree.
    unsafe {
        let p = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
        let path = p.to_string().ok().map(PathBuf::from);
        CoTaskMemFree(Some(p.0.cast()));
        path.filter(|p| p.is_absolute())
    }
}

// A legacy record counts only while its installation is still there, as in branding.nsh.
fn legacy_install(dir: &str) -> bool {
    let dir = Path::new(dir);
    dir.is_absolute() && dir.join(UNINSTALLER).is_file()
}

fn resolve_install_dir(
    current: Option<String>,
    legacy: Option<String>,
    default: Option<PathBuf>,
) -> Option<PathBuf> {
    current
        .filter(|dir| Path::new(dir).is_absolute())
        .or(legacy.filter(|dir| legacy_install(dir)))
        .map(PathBuf::from)
        .or(default)
}

pub fn install_dir() -> Option<PathBuf> {
    resolve_install_dir(
        read_hkcu_string(INSTALL_KEY, None),
        read_hkcu_string(LEGACY_INSTALL_KEY, None),
        folder(&FOLDERID_LocalAppData).map(|local| local.join(PRODUCT_NAME)),
    )
}

/// Copies the 2.0.0-2.2.0 install record to the current key, like
/// AllViewerMigrateLegacyInstallKey in branding.nsh. That hook only runs when the NSIS
/// UI opens, and a silent NSIS run reads the current key alone to find the folder.
pub fn migrate_legacy_install_key() -> io::Result<()> {
    if read_hkcu_string(INSTALL_KEY, None).is_some_and(|dir| !dir.is_empty()) {
        return Ok(());
    }
    let Some(dir) = read_hkcu_string(LEGACY_INSTALL_KEY, None).filter(|dir| legacy_install(dir))
    else {
        return Ok(());
    };
    let (key, _) = hkcu().create_subkey(INSTALL_KEY)?;
    key.set_value("", &dir)?;
    if let Some(language) =
        read_hkcu_string(LEGACY_INSTALL_KEY, Some(LANGUAGE_VALUE)).filter(|id| !id.is_empty())
    {
        key.set_value(LANGUAGE_VALUE, &language)?;
    }
    Ok(())
}

pub fn installed_exe() -> Option<PathBuf> {
    Some(install_dir()?.join(MAIN_EXE))
}

/// The uninstall entry is keyed by product name, so it also reports 2.0.0-2.2.0.
pub fn installed_version() -> Option<String> {
    read_hkcu_string(UNINSTALL_KEY, Some("DisplayVersion"))
}

pub fn existing_desktop_shortcut() -> bool {
    let Some(exe) = installed_exe() else {
        return false;
    };
    folder(&FOLDERID_Desktop)
        .is_some_and(|d| owned_shortcut(&d.join(SHORTCUT_FILE), &exe).unwrap_or(false))
}

struct ComGuard(bool);
impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: Matches successful CoInitializeEx on this thread.
            unsafe { CoUninitialize() };
        }
    }
}

fn initialize_com() -> io::Result<ComGuard> {
    let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    // S_OK (0) or S_FALSE (1) means we must call CoUninitialize; RPC_E_CHANGED_MODE means COM is already initialized.
    let initialized = hr.0 == 0 || hr.0 == 1;
    if !initialized && hr.0 != -2147417850i32 {
        return Err(io::Error::other(format!("CoInitializeEx failed: {hr:?}")));
    }

    Ok(ComGuard(initialized))
}

// Inspect the stored target without resolving the link or opening its destination.
fn owned_shortcut(path: &Path, exe: &Path) -> io::Result<bool> {
    use windows::Win32::{System::Com::STGM_READ, UI::Shell::SLGP_RAWPATH};
    let _guard = initialize_com()?;
    let path_w = wide(&path.to_string_lossy());
    let mut target = vec![0u16; 32768];
    unsafe {
        let link: IShellLinkW =
            CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).map_err(io::Error::other)?;
        let persist: IPersistFile = link.cast().map_err(io::Error::other)?;
        persist
            .Load(PCWSTR(path_w.as_ptr()), STGM_READ)
            .map_err(io::Error::other)?;
        link.GetPath(&mut target, std::ptr::null_mut(), SLGP_RAWPATH.0 as u32)
            .map_err(io::Error::other)?;
    }
    let end = target.iter().position(|c| *c == 0).unwrap_or(target.len());
    let target = String::from_utf16_lossy(&target[..end]);
    Ok(target.eq_ignore_ascii_case(&exe.to_string_lossy()))
}

fn sync_shortcut(path: &Path, exe: &Path, enabled: bool) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(info) => {
            if !info.is_file()
                || info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
                || !owned_shortcut(path, exe).unwrap_or(false)
            {
                return if enabled {
                    Err(io::ErrorKind::AlreadyExists.into())
                } else {
                    Ok(())
                };
            }
            if !enabled {
                return fs::remove_file(path);
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    if enabled {
        create_shortcut(path, exe)
    } else {
        Ok(())
    }
}

fn create_shortcut(link_path: &Path, target_exe: &Path) -> io::Result<()> {
    let _guard = initialize_com()?;
    let target_w = wide(&target_exe.to_string_lossy());
    let workdir_w = wide(
        &target_exe
            .parent()
            .unwrap_or_else(|| Path::new(""))
            .to_string_lossy(),
    );
    let desc_w = wide(PRODUCT_NAME);
    let link_w = wide(&link_path.to_string_lossy());

    // SAFETY: All UTF-16 buffers stay alive for the synchronous COM calls.
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| io::Error::other(e.to_string()))?;
        link.SetPath(PCWSTR(target_w.as_ptr()))
            .map_err(|e| io::Error::other(e.to_string()))?;
        link.SetWorkingDirectory(PCWSTR(workdir_w.as_ptr()))
            .map_err(|e| io::Error::other(e.to_string()))?;
        link.SetDescription(PCWSTR(desc_w.as_ptr()))
            .map_err(|e| io::Error::other(e.to_string()))?;
        link.SetIconLocation(PCWSTR(target_w.as_ptr()), 0)
            .map_err(|e| io::Error::other(e.to_string()))?;

        // Set PKEY_AppUserModel_ID so Windows taskbar grouping matches Tauri NSIS.
        if let Ok(store) = link.cast::<IPropertyStore>() {
            let key = PROPERTYKEY {
                fmtid: GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3),
                pid: 5,
            };
            let mut app_id_w = wide(APP_USER_MODEL_ID);
            let mut variant = ManuallyDrop::new(PROPVARIANT::default());
            let inner = &mut *variant.Anonymous.Anonymous;
            inner.vt = VT_LPWSTR;
            inner.Anonymous.pwszVal = PWSTR(app_id_w.as_mut_ptr());
            let _ = store.SetValue(&key, &*variant);
            let _ = store.Commit();
        }

        let persist: IPersistFile = link.cast().map_err(|e| io::Error::other(e.to_string()))?;
        persist
            .Save(PCWSTR(link_w.as_ptr()), true)
            .map_err(|e| io::Error::other(e.to_string()))?;
    }
    Ok(())
}

/// The Start Menu shortcut is always ensured; the Desktop one follows the user's choice.
pub fn apply_shortcuts(exe: &Path, desktop_shortcut: bool) -> io::Result<()> {
    let start_menu = folder(&FOLDERID_Programs)
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "Start Menu folder unavailable"))?;
    sync_shortcut(&start_menu.join(SHORTCUT_FILE), exe, true)?;
    match folder(&FOLDERID_Desktop) {
        Some(d) => sync_shortcut(&d.join(SHORTCUT_FILE), exe, desktop_shortcut),
        None if !desktop_shortcut => Ok(()),
        None => Err(io::ErrorKind::NotFound.into()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TargetMonitor {
    pub work_left: i32,
    pub work_top: i32,
    pub work_width: u32,
    pub work_height: u32,
    pub scale_factor: f64,
}

impl TargetMonitor {
    pub fn physical_size(self, logical_w: f64, logical_h: f64) -> (u32, u32) {
        (
            (logical_w * self.scale_factor).round().max(1.0) as u32,
            (logical_h * self.scale_factor).round().max(1.0) as u32,
        )
    }

    pub fn centered_position(self, outer_w: u32, outer_h: u32) -> (i32, i32) {
        (
            self.work_left + self.work_width.saturating_sub(outer_w) as i32 / 2,
            self.work_top + self.work_height.saturating_sub(outer_h) as i32 / 2,
        )
    }
}

/// Returns the monitor currently containing the user's cursor, along with its exact DPI scale
/// and work area. Passing its explicit PhysicalPosition + PhysicalSize to WindowBuilder avoids
/// tao's CW_USEDEFAULT + primary_monitor() DPI mismatch on mixed-DPI multi-monitor setups.
pub fn cursor_monitor() -> Option<TargetMonitor> {
    unsafe {
        let mut pt = POINT::default();
        if GetCursorPos(&mut pt).is_err() {
            return None;
        }
        let hmon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
        if hmon.is_invalid() {
            return None;
        }
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(hmon, &mut info).as_bool() {
            return None;
        }
        let mut dpi_x = 96u32;
        let mut dpi_y = 96u32;
        let _ = GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y);
        let scale = if dpi_x >= 96 {
            f64::from(dpi_x) / 96.0
        } else {
            1.0
        };
        let r = info.rcWork;
        let w = (r.right - r.left).max(1) as u32;
        let h = (r.bottom - r.top).max(1) as u32;
        Some(TargetMonitor {
            work_left: r.left,
            work_top: r.top,
            work_width: w,
            work_height: h,
            scale_factor: scale,
        })
    }
}

pub fn client_size(raw: isize) -> Option<(i32, i32)> {
    let hwnd = HWND(raw as _);
    let mut rc = RECT::default();
    // SAFETY: `hwnd` is a live top-level window owned by the wizard thread.
    unsafe { GetClientRect(hwnd, &mut rc).ok()? };
    let w = rc.right - rc.left;
    let h = rc.bottom - rc.top;
    (w > 0 && h > 0).then_some((w, h))
}

/// Computes the exact physical client size needed so WebView2's CSS viewport matches
/// `(target_css_w, target_css_h)` using the actual measured `(cur_phys_w, cur_phys_h)` and
/// `(cur_css_w, cur_css_h)` ratio. Returns `None` when already within 2 CSS pixels.
pub fn fit_physical_size(
    cur_phys_w: i32,
    cur_phys_h: i32,
    cur_css_w: f64,
    cur_css_h: f64,
    target_css_w: f64,
    target_css_h: f64,
) -> Option<(i32, i32)> {
    if cur_phys_w <= 0
        || cur_phys_h <= 0
        || !cur_css_w.is_finite()
        || !cur_css_h.is_finite()
        || cur_css_w < 100.0
        || cur_css_h < 100.0
    {
        return None;
    }
    if (cur_css_w - target_css_w).abs() <= 2.0 && (cur_css_h - target_css_h).abs() <= 2.0 {
        return None;
    }
    let want_w = ((cur_phys_w as f64) * (target_css_w / cur_css_w))
        .round()
        .clamp(240.0, 1400.0) as i32;
    let want_h = ((cur_phys_h as f64) * (target_css_h / cur_css_h))
        .round()
        .clamp(280.0, 1600.0) as i32;
    if (want_w - cur_phys_w).abs() <= 2 && (want_h - cur_phys_h).abs() <= 2 {
        return None;
    }
    Some((want_w, want_h))
}

/// Synchronously resizes the window so its client area equals `(want_client_w, want_client_h)`
/// physical pixels and re-centers it on its current monitor (without `SWP_ASYNCWINDOWPOS`).
pub fn resize_and_center_client(
    raw: isize,
    want_client_w: i32,
    want_client_h: i32,
    recenter: bool,
) {
    let hwnd = HWND(raw as _);
    unsafe {
        let mut wr = RECT::default();
        let mut cr = RECT::default();
        if GetWindowRect(hwnd, &mut wr).is_err() || GetClientRect(hwnd, &mut cr).is_err() {
            return;
        }
        let frame_w = (wr.right - wr.left) - (cr.right - cr.left);
        let frame_h = (wr.bottom - wr.top) - (cr.bottom - cr.top);
        let outer_w = (want_client_w + frame_w).max(1);
        let outer_h = (want_client_h + frame_h).max(1);

        let (x, y, flags) = if recenter {
            let hmon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if !hmon.is_invalid() && GetMonitorInfoW(hmon, &mut info).as_bool() {
                let work = info.rcWork;
                let ww = (work.right - work.left).max(1);
                let wh = (work.bottom - work.top).max(1);
                (
                    work.left + (ww - outer_w) / 2,
                    work.top + (wh - outer_h) / 2,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                )
            } else {
                (0, 0, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE)
            }
        } else {
            (0, 0, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE)
        };
        let _ = SetWindowPos(hwnd, None, x, y, outer_w, outer_h, flags);
    }
}

pub fn style_window(raw: isize, dark: bool) {
    let hwnd = HWND(raw as _);
    let dark_val: u32 = u32::from(dark);
    // SAFETY: The window handle is live for the duration of these synchronous DWM calls.
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &DWMWCP_ROUND as *const _ as *const c_void,
            size_of_val(&DWMWCP_ROUND) as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            &dark_val as *const _ as *const c_void,
            size_of_val(&dark_val) as u32,
        );
    }
}

fn medium_shell() -> windows::core::Result<bool> {
    unsafe {
        let mut pid = 0;
        let hwnd = GetShellWindow();
        if hwnd.is_invalid() || GetWindowThreadProcessId(hwnd, Some(&mut pid)) == 0 || pid == 0 {
            return Ok(false);
        }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)?;
        let mut token = HANDLE::default();
        let opened = OpenProcessToken(process, TOKEN_QUERY, &mut token);
        let _ = CloseHandle(process);
        opened?;
        let mut buf = [0u64; 32];
        let mut len = 0;
        let result = GetTokenInformation(
            token,
            TokenIntegrityLevel,
            Some(buf.as_mut_ptr().cast()),
            size_of_val(&buf) as u32,
            &mut len,
        );
        let _ = CloseHandle(token);
        result?;
        let label = &*buf.as_ptr().cast::<TOKEN_MANDATORY_LABEL>();
        Ok(IsWellKnownSid(label.Label.Sid, WinMediumLabelSid).as_bool())
    }
}

/// Opens the installed app as the signed-in user, never with this setup's elevation.
pub fn launch() -> bool {
    let Some(dir) = install_dir() else {
        return false;
    };
    let app = dir.join(MAIN_EXE);
    if !app.is_file() {
        return false;
    }
    match elevated() {
        Ok(false) => return Command::new(app).current_dir(dir).spawn().is_ok(),
        Ok(true) if medium_shell().unwrap_or(false) => {}
        _ => return false,
    }
    let Some(root) = folder(&FOLDERID_Windows) else {
        return false;
    };
    Command::new(root.join("explorer.exe"))
        .current_dir(root)
        .arg(app)
        .spawn()
        .is_ok()
}

fn message(language: Lang, text: &str, icon: MESSAGEBOX_STYLE) {
    let title = match language {
        Lang::Ko => "올 뷰어 설치",
        Lang::En => "All Viewer Setup",
        Lang::Zh => "All Viewer 安装",
        Lang::Ja => "All Viewer セットアップ",
    };
    // SAFETY: Both strings are owned, NUL-terminated HSTRINGs for the synchronous call.
    unsafe {
        let _ = MessageBoxW(
            None,
            &HSTRING::from(text),
            &HSTRING::from(title),
            MB_OK | icon | MB_TOPMOST | MB_SETFOREGROUND,
        );
    }
}

/// Same wording as AllViewerSetupRunning in branding.nsh.
pub fn already_running() {
    let language = preferred_language();
    let text = match language {
        Lang::Ko => "올 뷰어 설치 프로그램이 이미 실행 중입니다. 열려 있는 설치 창을 사용해 주세요.",
        Lang::En => "All Viewer Setup is already running. Please use the setup window that is already open.",
        Lang::Zh => "All Viewer 安装程序已在运行。请使用已打开的安装窗口。",
        Lang::Ja => "All Viewer のセットアップはすでに実行中です。開いているセットアップ画面をご利用ください。",
    };
    message(language, text, MB_ICONINFORMATION);
}

pub fn unavailable() {
    let language = preferred_language();
    let text = match language {
        Lang::Ko => "설치 화면을 열 수 없습니다. WebView2 런타임과 임시 폴더 권한을 확인해 주세요.",
        Lang::En => {
            "Cannot open setup. Check the WebView2 Runtime and temporary folder permissions."
        }
        Lang::Zh => "无法打开安装窗口。请检查 WebView2 运行时和临时文件夹权限。",
        Lang::Ja => {
            "セットアップを開けません。WebView2 ランタイムと一時フォルダーの権限をご確認ください。"
        }
    };
    message(language, text, MB_ICONERROR);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webview_profile_cleanup_and_isolation() {
        let one = TempDir::webview().unwrap();
        let two = TempDir::webview().unwrap();
        let path = one.path().to_owned();
        assert_ne!(path, two.path());
        fs::create_dir(path.join("profile")).unwrap();
        fs::write(path.join("profile").join("data"), b"preview").unwrap();
        drop(one);
        assert!(!path.exists());
        assert!(two.path().is_dir());
    }

    #[test]
    fn staging_uses_a_random_folder_in_the_user_temp_root() {
        let dir = TempDir::staging().unwrap();
        let name = dir.path().file_name().unwrap().to_string_lossy();
        let random = name.strip_prefix("AllViewerSetup-").unwrap();
        assert_eq!(random.len(), 32);
        assert!(random.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_eq!(dir.path().parent().unwrap(), user_temp_root().unwrap());
    }

    #[test]
    fn reject_non_local_ancestors() {
        for path in [
            r"relative",
            r"C:temp",
            r"\\remote\temp",
            r"\\?\C:\Temp",
            r"C:\..\Temp",
        ] {
            assert!(PinnedDir::ancestors(Path::new(path)).is_err());
        }
    }

    #[test]
    fn staged_payload_stays_locked_and_is_removed_by_identity() {
        let mut dir = TempDir::staging().unwrap();
        let root = dir.path().to_owned();
        let path = dir.payload_path();
        drop(dir.create_payload().unwrap());
        let image = dir.lock_payload().unwrap();
        let launch_guard = dir.lock_payload().unwrap();
        assert!(OpenOptions::new().write(true).open(&path).is_err());
        assert!(fs::remove_file(&path).is_err());
        assert!(fs::rename(&root, root.with_extension("other")).is_err());
        drop((image, launch_guard, dir));
        assert!(!root.exists());
    }

    #[test]
    fn payload_replacement_stops_launch_and_cleanup() {
        for check_launch in [true, false] {
            let mut dir = TempDir::staging().unwrap();
            let root = dir.path().to_owned();
            let original = root.join("original");
            let path = dir.payload_path();
            drop(dir.create_payload().unwrap());
            fs::rename(&path, &original).unwrap();
            fs::write(&path, []).unwrap();
            if check_launch {
                assert_eq!(
                    dir.lock_payload().unwrap_err().kind(),
                    io::ErrorKind::InvalidData
                );
            }
            drop(dir);
            assert!(path.exists() && original.exists());
            fs::remove_file(&path).unwrap();
            fs::remove_file(&original).unwrap();
            fs::remove_dir(&root).unwrap();
        }
    }

    #[test]
    fn language_maps_the_four_all_viewer_locales() {
        for (id, lang) in [
            (0x0412, Lang::Ko),
            (0x0409, Lang::En),
            (0x0804, Lang::Zh),
            (0x0404, Lang::Zh),
            (0x0c04, Lang::Zh),
            (0x0411, Lang::Ja),
            (0x0407, Lang::En),
        ] {
            assert_eq!(Lang::from_langid(id), lang);
        }
    }

    #[test]
    fn stored_setup_language_uses_the_nsis_identifiers() {
        for (stored, lang) in [
            ("1042", Lang::Ko),
            ("1033", Lang::En),
            ("2052", Lang::Zh),
            (" 1041 ", Lang::Ja),
        ] {
            assert_eq!(Lang::from_nsis_id(stored), Some(lang));
            assert_eq!(Lang::from_langid(lang.nsis_id()), lang);
        }
        for unknown in ["", "0", "1028", "ko", "-1"] {
            assert_eq!(Lang::from_nsis_id(unknown), None);
        }
        assert_eq!(serde_json::to_string(&Lang::Zh).unwrap(), r#""zh""#);
        assert!(serde_json::from_str::<Lang>(r#""zh-TW""#).is_err());
    }

    #[test]
    fn install_folder_follows_the_current_then_the_legacy_record() {
        let old = TempDir::webview().unwrap();
        let legacy = old.path().to_string_lossy().into_owned();
        let default = Some(PathBuf::from(r"C:\Users\Alex\AppData\Local\All Viewer"));
        let resolve = |current: Option<&str>, legacy: Option<&str>| {
            resolve_install_dir(
                current.map(Into::into),
                legacy.map(Into::into),
                default.clone(),
            )
        };

        // A legacy record whose installation is gone is ignored.
        assert_eq!(resolve(None, Some(&legacy)), default);
        fs::write(old.path().join(UNINSTALLER), []).unwrap();
        assert_eq!(resolve(None, Some(&legacy)), Some(old.path().to_owned()));
        assert_eq!(
            resolve(Some(""), Some(&legacy)),
            Some(old.path().to_owned())
        );
        assert_eq!(
            resolve(Some(r"D:\Apps\All Viewer"), Some(&legacy)),
            Some(PathBuf::from(r"D:\Apps\All Viewer"))
        );
        assert_eq!(resolve(Some("relative"), Some("relative")), default);
        assert_eq!(resolve(None, None), default);
    }

    #[test]
    fn only_one_setup_window_per_session() {
        let mut random = [0; 8];
        OsRng.fill_bytes(&mut random);
        let name = format!(
            r"Local\AllViewerSetupTest-{:016x}",
            u64::from_ne_bytes(random)
        );
        let first = SetupInstance::named(&name).unwrap();
        assert!(SetupInstance::named(&name).is_none());
        drop(first);
        assert!(SetupInstance::named(&name).is_some());
    }

    #[test]
    fn fit_physical_size_corrects_any_dpi_or_double_scale_mismatch() {
        assert_eq!(
            fit_physical_size(424, 540, 424.0, 540.0, 424.0, 540.0),
            None
        );
        assert_eq!(
            fit_physical_size(636, 810, 424.0, 540.0, 424.0, 540.0),
            None
        );
        assert_eq!(
            fit_physical_size(636, 810, 636.0, 810.0, 424.0, 540.0),
            Some((424, 540))
        );
        assert_eq!(fit_physical_size(0, 540, 424.0, 540.0, 424.0, 540.0), None);
        assert_eq!(fit_physical_size(424, 540, 0.0, 540.0, 424.0, 540.0), None);
    }

    #[test]
    fn target_monitor_scales_and_centers_multi_monitor_coords() {
        let m100 = TargetMonitor {
            work_left: -2560,
            work_top: 0,
            work_width: 2560,
            work_height: 1400,
            scale_factor: 1.0,
        };
        assert_eq!(m100.physical_size(424.0, 540.0), (424, 540));
        assert_eq!(m100.centered_position(424, 540), (-1492, 430));

        let m150 = TargetMonitor {
            work_left: 0,
            work_top: 0,
            work_width: 3840,
            work_height: 2100,
            scale_factor: 1.5,
        };
        assert_eq!(m150.physical_size(424.0, 540.0), (636, 810));
        assert_eq!(m150.centered_position(636, 810), (1602, 645));
    }

    #[test]
    fn create_shortcut_writes_valid_lnk_in_temp() {
        let dir = TempDir::webview().unwrap();
        let target = std::env::current_exe().unwrap();
        let link = dir.path().join("AllViewerTest.lnk");
        create_shortcut(&link, &target).unwrap();
        let meta = fs::metadata(&link).unwrap();
        assert!(meta.len() > 100);
        let other = dir.path().join("other.exe");
        assert!(owned_shortcut(&link, &target).unwrap());
        assert!(!owned_shortcut(&link, &other).unwrap());
        sync_shortcut(&link, &other, false).unwrap();
        assert_eq!(
            sync_shortcut(&link, &other, true).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert!(owned_shortcut(&link, &target).unwrap());
        sync_shortcut(&link, &target, false).unwrap();
        assert!(!link.exists());
    }
}
