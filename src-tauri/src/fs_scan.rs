//! Native folder listings. Results match `src/library.cjs`; each folder is read
//! through one verified handle instead of a path lookup per entry.

use crate::{final_path, is_authorized_handle, lock_or_recover, same_windows_path};
use serde_json::{json, Value};
use std::{
    cmp::Ordering as Order,
    ffi::OsString,
    fs::File,
    io,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt,
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Condvar, Mutex,
    },
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{ERROR_FILE_NOT_FOUND, ERROR_NO_MORE_FILES},
    Globalization::{
        CompareStringEx, IsValidLocaleName, CSTR_EQUAL, CSTR_GREATER_THAN, CSTR_LESS_THAN,
        NORM_IGNORECASE, SORT_DIGITSASNUMBERS,
    },
    Storage::FileSystem::{
        FileFullDirectoryInfo, GetFileInformationByHandleEx, FILE_ATTRIBUTE_DEVICE,
        FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FULL_DIR_INFO, FILE_LIST_DIRECTORY,
    },
};

pub const FLAT_LIMIT: usize = 50_000;
const FLAT_STREAM_THRESHOLD: usize = 32;
const FIRST_CHUNK: (usize, Duration) = (16, Duration::from_millis(50));
const NEXT_CHUNK: (usize, Duration) = (60, Duration::from_millis(100));
const HEARTBEAT: Duration = Duration::from_millis(180);

// Sorted for binary search.
#[rustfmt::skip]
const SUPPORTED: &[&str] = &[
    "3g2", "3gp", "7z", "aac", "abr", "afdesign", "afphoto", "afpub", "ai", "apng", "ase",
    "aseprite", "asf", "ass", "atlas", "avi", "avif", "bat", "blend", "bmp", "brushset", "bz2", "c",
    "can3", "cb7", "cbr", "cbz", "cfg", "cjs", "clip", "cmd", "cmo3", "conf", "cpp", "cs", "css",
    "csv", "cur", "dds", "dib", "eps", "epub", "exr", "f4v", "fbx", "fla", "flac", "flv", "gif",
    "glb", "gltf", "go", "gz", "h", "hdr", "heic", "heif", "hpp", "htm", "html", "hwp", "hwpx",
    "ico", "ini", "java", "jfif", "jpe", "jpeg", "jpg", "js", "json", "jsonl", "jsx", "kra", "ktx",
    "ktx2", "lip", "log", "m2ts", "m4a", "m4v", "markdown", "md", "mdp", "mjs", "mkv", "moc3",
    "mov", "mp3", "mp4", "mpe", "mpeg", "mpg", "mts", "ndjson", "obj", "ogg", "ogv", "opus", "ora",
    "otf", "pdf", "pmd", "pmx", "png", "procreate", "properties", "ps1", "psb", "psd", "pur", "py",
    "rar", "rs", "sai", "sai2", "sh", "skel", "spine", "sql", "srt", "ssa", "stl", "sut", "svg",
    "svgz", "swf", "tar", "tbz", "tbz2", "tdts", "text", "tga", "tgz", "tif", "tiff", "toml", "ts",
    "tsv", "tsx", "ttf", "txt", "txz", "uasset", "umap", "unitypackage", "vob", "vrm", "vtt", "wav",
    "webm", "webp", "wmv", "woff", "woff2", "xdts", "xlsx", "xml", "xz", "yaml", "yml", "zip",
];
#[rustfmt::skip]
const TEXT_EXTS: &[&str] = &[
    "ass", "bat", "c", "cfg", "cjs", "cmd", "conf", "cpp", "cs", "css", "csv", "go", "h", "hpp",
    "htm", "html", "ini", "java", "js", "json", "jsonl", "jsx", "log", "markdown", "md", "mjs",
    "ndjson", "properties", "ps1", "py", "rs", "sh", "sql", "srt", "ssa", "text", "toml", "ts",
    "tsv", "tsx", "txt", "vtt", "xml", "yaml", "yml",
];
#[rustfmt::skip]
const ARCHIVE_EXTS: &[&str] = &[
    "7z", "bz2", "cb7", "cbr", "cbz", "gz", "rar", "tar", "tbz", "tbz2", "tgz", "txz", "xz", "zip",
];
const TEXT_NAMES: &[&str] = &[
    "authors",
    "changelog",
    "copying",
    "dockerfile",
    "licence",
    "license",
    "makefile",
    "notice",
    "readme",
];

// ---------------------------------------------------------------------------
// Errors

#[derive(Debug)]
pub enum ScanError {
    Canceled,
    OutsideRoot,
    OutsideLink,
    NotDirectory,
    Io { error: io::Error, network: bool },
}

const OUTSIDE_LINK: [&str; 4] = [
    "기준 폴더 밖으로 연결된 경로는 열 수 없습니다.",
    "Paths linked outside the root folder cannot be opened.",
    "无法打开链接到根文件夹外部的路径。",
    "ルートフォルダー外を指すリンクは開けません。",
];
const OUTSIDE_ROOT: [&str; 4] = [
    "지정한 기준 폴더 안의 경로만 열 수 있습니다.",
    "Only paths inside the selected root folder can be opened.",
    "只能打开所选根文件夹内的路径。",
    "指定したルートフォルダー内のパスのみ開けます。",
];
const CANCELED: [&str; 4] = [
    "폴더 탐색이 취소되었습니다.",
    "Folder scan canceled.",
    "文件夹扫描已取消。",
    "フォルダーのスキャンをキャンセルしました。",
];
const MISSING: [&str; 4] = [
    "폴더 또는 파일을 찾을 수 없습니다. 경로를 확인해 주세요.",
    "Folder or file not found. Check the path.",
    "找不到文件夹或文件。请检查路径。",
    "フォルダーまたはファイルが見つかりません。パスを確認してください。",
];
const NOT_DIRECTORY: [&str; 4] = [
    "폴더 경로를 입력해 주세요.",
    "Enter a folder path.",
    "请输入文件夹路径。",
    "フォルダーのパスを入力してください。",
];
const DENIED: [&str; 4] = [
    "이 폴더 또는 파일에 접근할 권한이 없습니다.",
    "Access to this folder or file is denied.",
    "没有访问此文件夹或文件的权限。",
    "このフォルダーまたはファイルへのアクセス権がありません。",
];
const BUSY: [&str; 4] = [
    "다른 프로그램이 파일 또는 폴더를 사용 중입니다.",
    "Another program is using the file or folder.",
    "其他程序正在使用此文件或文件夹。",
    "他のプログラムがこのファイルまたはフォルダーを使用しています。",
];
const INVALID: [&str; 4] = [
    "경로 형식이 올바르지 않습니다.",
    "The path format is invalid.",
    "路径格式无效。",
    "パスの形式が正しくありません。",
];
const TOO_LONG: [&str; 4] = [
    "경로가 너무 깁니다.",
    "The path is too long.",
    "路径过长。",
    "パスが長すぎます。",
];
const LOOP: [&str; 4] = [
    "경로에 순환 링크가 있습니다.",
    "The path contains a link loop.",
    "路径中存在循环链接。",
    "パスに循環リンクがあります。",
];
const TIMED_OUT: [&str; 4] = [
    "연결 시간이 초과되었습니다.",
    "The connection timed out.",
    "连接超时。",
    "接続がタイムアウトしました。",
];
const NETWORK: [&str; 4] = [
    "네트워크 폴더에 연결할 수 없습니다. 연결 상태를 확인해 주세요.",
    "Cannot reach the network folder. Check your connection.",
    "无法连接到网络文件夹。请检查网络连接。",
    "ネットワークフォルダーに接続できません。接続状況を確認してください。",
];
const UNKNOWN: [&str; 4] = [
    "요청을 처리하지 못했습니다. (오류 코드 {0})",
    "Could not complete the request (error code {0}).",
    "无法处理请求（错误代码 {0}）。",
    "要求を処理できませんでした（エラーコード {0}）。",
];

impl ScanError {
    fn io(error: io::Error, path: &Path) -> Self {
        Self::Io {
            error,
            network: path.as_os_str().encode_wide().take(2).eq([92, 92]),
        }
    }

    /// The text `service.cjs` would have produced for the same failure.
    pub fn message(&self, locale: &Locale) -> String {
        let text = match self {
            Self::Canceled => CANCELED,
            Self::OutsideRoot => OUTSIDE_ROOT,
            Self::OutsideLink => OUTSIDE_LINK,
            Self::NotDirectory => NOT_DIRECTORY,
            Self::Io { error, network } => match error.raw_os_error() {
                // Grouped like libuv's translation of Win32 codes.
                Some(2 | 3 | 15 | 123 | 126 | 161 | 203 | 267 | 4392) => MISSING,
                Some(5 | 740 | 998 | 1314 | 1920) => DENIED,
                Some(32 | 33 | 231) => BUSY,
                Some(87 | 122 | 13) => INVALID,
                Some(206) => TOO_LONG,
                Some(1921) => LOOP,
                Some(121 | 10060) => TIMED_OUT,
                Some(1232 | 10065) => NETWORK,
                None if error.kind() == io::ErrorKind::InvalidInput => INVALID,
                _ if *network => NETWORK,
                _ => UNKNOWN,
            },
        };
        text[locale.message_index()].replace("{0}", "UNKNOWN")
    }
}

// ---------------------------------------------------------------------------
// Locale

/// The interface language, kept in step with the sidecar's settings.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Locale {
    language: String,
    system: String,
}
impl Locale {
    pub fn new(system: &str) -> Self {
        Self {
            language: "system".into(),
            system: system.into(),
        }
    }

    /// Reads a successful `initial` or `set-language` reply.
    pub fn sync(&mut self, reply: &Value) {
        if reply["ok"] != true {
            return;
        }
        for (field, key) in [
            (&mut self.language, "language"),
            (&mut self.system, "systemLocale"),
        ] {
            if let Some(value) = reply["value"][key].as_str() {
                *field = value.to_owned();
            }
        }
    }

    fn active(&self) -> &str {
        match self.language.as_str() {
            "" | "system" => &self.system,
            language => language,
        }
    }

    fn message_index(&self) -> usize {
        let language = self.active().split(['-', '_']).next().unwrap_or_default();
        match language.to_lowercase().as_str() {
            "ko" => 0,
            "zh" => 2,
            "ja" => 3,
            _ => 1,
        }
    }

    /// A null-terminated Windows locale name for sorting.
    fn collation(&self, requested: Option<&Value>) -> Vec<u16> {
        let name = match requested {
            None | Some(Value::Null) => self.active(),
            Some(Value::String(name)) => name,
            Some(_) => "ko",
        };
        let name = match name {
            "ko" => "ko-KR",
            "en" => "en-US",
            "zh" => "zh-CN",
            "ja" => "ja-JP",
            name => name,
        };
        let wide = |name: &str| name.encode_utf16().chain([0]).collect::<Vec<_>>();
        let requested = wide(name);
        if !name.is_empty()
            && !name.contains('\0')
            && requested.len() <= 85
            && unsafe { IsValidLocaleName(requested.as_ptr()) } != 0
        {
            requested
        } else {
            wide("ko-KR")
        }
    }
}

// ---------------------------------------------------------------------------
// Paths and authorization

const VERBATIM: [u16; 4] = [92, 92, 63, 92]; // \\?\
const VERBATIM_UNC: [u16; 8] = [92, 92, 63, 92, 85, 78, 67, 92]; // \\?\UNC\

/// Win32 may not rewrite such a path, so trailing dots and long names survive.
pub fn verbatim(path: &Path) -> PathBuf {
    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    if wide.starts_with(&VERBATIM) {
        return path.into();
    }
    let joined = match wide.strip_prefix(&[92, 92]) {
        Some(share) => [&VERBATIM_UNC[..], share].concat(),
        None => [&VERBATIM[..], &wide].concat(),
    };
    OsString::from_wide(&joined).into()
}

fn simplify(path: PathBuf) -> PathBuf {
    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    if let Some(share) = wide.strip_prefix(&VERBATIM_UNC) {
        return OsString::from_wide(&[&[92, 92], share].concat()).into();
    }
    match wide.strip_prefix(&VERBATIM) {
        Some(rest) if rest.get(1) == Some(&58) => OsString::from_wide(rest).into(),
        _ => path,
    }
}

/// Lexical equivalent of Node's `path.isAbsolute` followed by `path.resolve`.
fn resolve(input: &str) -> Option<PathBuf> {
    let input = if input.starts_with(r"\\?\") {
        input.to_owned()
    } else {
        input.replace('/', "\\")
    };
    let path = Path::new(&input);
    if !path.has_root() {
        return None;
    }
    let path = match path.components().next() {
        Some(Component::Prefix(_)) => path.to_path_buf(),
        _ => std::path::absolute(path).ok()?,
    };
    let mut resolved = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                resolved.pop();
            }
            part => resolved.push(part),
        }
    }
    Some(resolved)
}

/// Same identity as `pathKey(path.resolve(value))` in the sidecar.
pub fn path_key(input: &str) -> String {
    resolve(input)
        .map(|path| path.to_string_lossy().to_lowercase())
        .unwrap_or_else(|| input.to_lowercase())
}

fn within(root: &Path, candidate: &Path) -> bool {
    let mut parts = candidate.components();
    root.components().all(|expected| {
        parts.next().is_some_and(|actual| {
            same_windows_path(
                Path::new(expected.as_os_str()),
                Path::new(actual.as_os_str()),
            )
        })
    })
}

fn authorize(root: &Path, input: &str) -> Result<(PathBuf, PathBuf), ScanError> {
    let requested = resolve(input)
        .filter(|path| within(root, path))
        .ok_or(ScanError::OutsideRoot)?;
    let resolved = std::fs::canonicalize(verbatim(&requested))
        .map(simplify)
        .map_err(|error| ScanError::io(error, &requested))?;
    if !within(root, &resolved) {
        return Err(ScanError::OutsideLink);
    }
    Ok((requested, resolved))
}

fn denotes(file: &File, expected: &Path) -> bool {
    final_path(file, 0).is_some_and(|actual| same_windows_path(&simplify(actual), expected))
        || is_authorized_handle(file, expected)
}

/// Resolves a regular file inside `root`. While the returned handle is open,
/// Windows refuses to rename any folder above it, so the path cannot be
/// redirected before another component reopens it.
pub fn authorize_file(root: &Path, input: &str) -> Result<(PathBuf, File), ScanError> {
    let (_, path) = authorize(root, input)?;
    let file = std::fs::OpenOptions::new()
        .access_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(verbatim(&path))
        .map_err(|error| ScanError::io(error, &path))?;
    let metadata = file
        .metadata()
        .map_err(|error| ScanError::io(error, &path))?;
    if !metadata.is_file() || !denotes(&file, &path) {
        return Err(ScanError::OutsideLink);
    }
    Ok((path, file))
}

// ---------------------------------------------------------------------------
// Requests and cancellation

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum FileMode {
    All,
    Supported,
    Unsupported,
}

#[derive(Clone, Debug)]
pub struct ListOptions {
    pub recursive: bool,
    pub directories_only: bool,
    pub list_id: Option<Value>,
    mode: FileMode,
    stream: bool,
    locale: Option<Value>,
    max_files: usize,
    max_dirs: usize,
    max_depth: usize,
}
impl ListOptions {
    /// Only literal `true` enables a flag. Limits are not configurable by the
    /// renderer, as in `service.cjs`.
    pub fn parse(options: Option<&Value>) -> Self {
        let null = Value::Null;
        let options = options.unwrap_or(&null);
        let flag = |name: &str| options[name] == true;
        let recursive = flag("recursive");
        let directories_only = !recursive && (*options == true || flag("directoriesOnly"));
        let mode = match recursive {
            true if flag("unsupportedOnly") => FileMode::Unsupported,
            true if flag("supportedOnly") => FileMode::Supported,
            _ => FileMode::All,
        };
        let (max_files, max_dirs, max_depth) = match mode {
            _ if !recursive => (FLAT_LIMIT, 0, 0),
            FileMode::Unsupported => (500, 1000, 16),
            _ => (2000, 1500, 32),
        };
        Self {
            recursive,
            directories_only,
            list_id: options.get("listId").cloned(),
            mode,
            stream: !directories_only && flag("stream"),
            locale: options.get("locale").cloned(),
            max_files,
            max_dirs,
            max_depth,
        }
    }

    pub fn unsupported_only(&self) -> bool {
        self.mode == FileMode::Unsupported
    }
}

/// Cancelled explicitly, or implicitly once the active root changes.
pub struct ScanToken {
    canceled: AtomicBool,
    epoch: Arc<AtomicU64>,
    started: u64,
}
impl ScanToken {
    pub fn new(epoch: Arc<AtomicU64>, started: u64) -> Self {
        Self {
            canceled: AtomicBool::new(false),
            epoch,
            started,
        }
    }
    pub fn cancel(&self) {
        self.canceled.store(true, Ordering::Release);
    }
    pub fn check(&self) -> Result<(), ScanError> {
        if self.canceled.load(Ordering::Acquire) {
            return Err(ScanError::Canceled);
        }
        if self.epoch.load(Ordering::Acquire) != self.started {
            return Err(ScanError::OutsideLink);
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Entries

#[derive(Clone, Debug)]
struct Item {
    name: String,
    path: String,
    directory: bool,
    ext: String,
    supported: bool,
    category: Option<&'static str>,
    size: u64,
    modified: f64,
    relative_dir: Option<Arc<str>>,
}
impl Item {
    fn new(folder: &str, entry: Entry, relative_dir: Option<Arc<str>>) -> Self {
        let Entry {
            name,
            directory,
            size,
            modified,
        } = entry;
        let (ext, supported, category) = classify(&name);
        let separator = if folder.ends_with('\\') { "" } else { "\\" };
        Self {
            path: format!("{folder}{separator}{name}"),
            name,
            directory,
            ext,
            supported,
            category,
            size,
            modified,
            relative_dir,
        }
    }

    fn to_json(&self) -> Value {
        let mut value = json!({
            "name": self.name, "path": self.path, "isDirectory": self.directory, "ext": self.ext,
            "supported": self.supported, "category": self.category, "size": self.size,
            "modified": self.modified,
        });
        if let Some(relative) = &self.relative_dir {
            value["relativeDir"] = (**relative).into();
        }
        value
    }
}

/// Extension, support and category. Names never start with a dot here.
fn classify(name: &str) -> (String, bool, Option<&'static str>) {
    let contains = |list: &[&str], value: &str| list.binary_search(&value).is_ok();
    let lower = name.to_lowercase();
    let ext = lower.rsplit_once('.').map_or("", |(_, ext)| ext).to_owned();
    if lower.ends_with(".model3.json") {
        return (ext, true, Some("subculture"));
    }
    let text = contains(TEXT_EXTS, &ext) || contains(TEXT_NAMES, &lower);
    let category = if contains(ARCHIVE_EXTS, &ext) {
        Some("archives")
    } else if text {
        Some("text")
    } else {
        None
    };
    let supported = text || contains(SUPPORTED, &ext);
    (ext, supported, category)
}

struct Entry {
    name: String,
    directory: bool,
    size: u64,
    modified: f64,
}

/// `Stats.mtimeMs`, including its floating-point rounding: the renderer compares
/// it for equality with times reported by the sidecar.
fn mtime_ms(filetime: i64) -> f64 {
    let ticks = filetime - 116_444_736_000_000_000;
    let seconds = ticks.div_euclid(10_000_000);
    let nanos = ticks.rem_euclid(10_000_000) * 100;
    seconds as f64 * 1000.0 + nanos as f64 / 1_000_000.0
}

struct Folder {
    handle: File,
    path: PathBuf,
    text: String,
    buffer: Vec<u64>,
}
impl Folder {
    fn open(path: &Path) -> Result<Self, ScanError> {
        let fail = |error| ScanError::io(error, path);
        let handle = std::fs::OpenOptions::new()
            .access_mode(FILE_LIST_DIRECTORY)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(verbatim(path))
            .map_err(fail)?;
        if !handle.metadata().map_err(fail)?.is_dir() {
            return Err(ScanError::NotDirectory);
        }
        let folder = Self {
            handle,
            path: path.into(),
            text: path.to_string_lossy().into_owned(),
            buffer: vec![0; 8192],
        };
        folder.verify()?;
        Ok(folder)
    }

    /// The handle follows the directory it opened. A differing final path means
    /// the directory was moved, or a link replaced part of the path.
    fn verify(&self) -> Result<(), ScanError> {
        if denotes(&self.handle, &self.path) {
            Ok(())
        } else {
            Err(ScanError::OutsideLink)
        }
    }

    /// Reads the next visible entries. Returns false at the end.
    fn read(&mut self, entries: &mut Vec<Entry>) -> Result<bool, ScanError> {
        entries.clear();
        let bytes = self.buffer.len() * 8;
        let found = unsafe {
            GetFileInformationByHandleEx(
                self.handle.as_raw_handle(),
                FileFullDirectoryInfo,
                self.buffer.as_mut_ptr().cast(),
                bytes as u32,
            )
        };
        if found == 0 {
            let error = io::Error::last_os_error();
            // An empty drive has no "." entry and reports "file not found".
            return match error.raw_os_error().map(|code| code as u32) {
                Some(ERROR_NO_MORE_FILES | ERROR_FILE_NOT_FOUND) => Ok(false),
                _ => Err(ScanError::io(error, &self.path)),
            };
        }
        let base = self.buffer.as_ptr().cast::<u8>();
        let names = std::mem::offset_of!(FILE_FULL_DIR_INFO, FileName);
        let mut offset = 0;
        while offset + std::mem::size_of::<FILE_FULL_DIR_INFO>() <= bytes {
            let info = unsafe {
                base.add(offset)
                    .cast::<FILE_FULL_DIR_INFO>()
                    .read_unaligned()
            };
            let length = (info.FileNameLength as usize).min(bytes - offset - names) / 2;
            // Entries are 8-byte aligned and the buffer holds `length` units here.
            let name = unsafe {
                std::slice::from_raw_parts(base.add(offset + names).cast::<u16>(), length)
            };
            let name = String::from_utf16_lossy(name);
            let hidden = FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DEVICE;
            if info.FileAttributes & hidden == 0 && visible(&name) {
                let directory = info.FileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0;
                entries.push(Entry {
                    name,
                    directory,
                    size: if directory { 0 } else { info.EndOfFile as u64 },
                    modified: mtime_ms(info.LastWriteTime),
                });
            }
            if info.NextEntryOffset == 0 {
                break;
            }
            offset += info.NextEntryOffset as usize;
        }
        Ok(true)
    }
}

fn visible(name: &str) -> bool {
    !name.starts_with('.') && !["thumbs.db", "desktop.ini"].contains(&name.to_lowercase().as_str())
}

// ---------------------------------------------------------------------------
// Progress

struct Collected {
    items: Vec<Item>,
    reported: usize,
    streaming: bool,
    first: bool,
    last_emit: Instant,
    scanned_dirs: usize,
    // Counts the folder being read, for heartbeats.
    current_dir: usize,
    finished: bool,
}

/// Verified results. A second thread flushes them on time while the scan waits
/// for a slow drive.
struct Progress<'a> {
    state: Mutex<Collected>,
    wake: Condvar,
    token: &'a ScanToken,
    emit: &'a (dyn Fn(Value) + Sync),
    path: &'a str,
    options: &'a ListOptions,
}
impl<'a> Progress<'a> {
    fn new(
        path: &'a str,
        options: &'a ListOptions,
        token: &'a ScanToken,
        emit: &'a (dyn Fn(Value) + Sync),
    ) -> Self {
        Self {
            state: Mutex::new(Collected {
                items: Vec::new(),
                reported: 0,
                streaming: options.stream && options.recursive,
                first: true,
                last_emit: Instant::now(),
                scanned_dirs: if options.recursive { 0 } else { 1 },
                current_dir: 1,
                finished: false,
            }),
            wake: Condvar::new(),
            token,
            emit,
            path,
            options,
        }
    }

    fn commit(&self, items: Vec<Item>) {
        let mut state = lock_or_recover(&self.state);
        state.items.extend(items);
        state.scanned_dirs = state.current_dir;
        if self.options.stream && state.items.len() > FLAT_STREAM_THRESHOLD {
            state.streaming = true;
        }
        self.pump(&mut state, false);
        self.wake.notify_one();
    }

    fn enter_folder(&self, number: usize) {
        lock_or_recover(&self.state).current_dir = number;
    }

    fn finish(&self) -> Collected {
        let mut state = lock_or_recover(&self.state);
        self.pump(&mut state, true);
        state.finished = true;
        self.wake.notify_one();
        Collected {
            items: std::mem::take(&mut state.items),
            ..*state
        }
    }

    fn stop(&self) {
        lock_or_recover(&self.state).finished = true;
        self.wake.notify_one();
    }

    // Emitting under the lock keeps chunks ordered and ahead of the final reply.
    fn pump(&self, state: &mut Collected, finishing: bool) {
        while state.streaming && !state.finished && self.token.check().is_ok() {
            let pending = state.items.len() - state.reported;
            let (size, delay) = if state.first { FIRST_CHUNK } else { NEXT_CHUNK };
            let elapsed = state.last_emit.elapsed();
            let count = if pending >= size {
                size
            } else if pending > 0 && (finishing || elapsed >= delay) {
                pending
            } else if pending == 0 && !finishing && elapsed >= HEARTBEAT {
                0
            } else {
                return;
            };
            let chunk = &state.items[state.reported..state.reported + count];
            let report = json!({
                "listId": self.options.list_id,
                "path": self.path,
                "totalCount": state.items.len(),
                "scannedDirs": if count == 0 { state.current_dir } else { state.scanned_dirs },
                "recursive": self.options.recursive,
                "unsupportedOnly": self.options.unsupported_only(),
                "maxFiles": self.options.max_files,
                "done": false,
            });
            (self.emit)(with_items(report, chunk));
            state.reported += count;
            state.first &= count == 0;
            state.last_emit = Instant::now();
        }
    }

    fn tick(&self) {
        let mut state = lock_or_recover(&self.state);
        while !state.finished {
            self.pump(&mut state, false);
            let due = match state.items.len() - state.reported {
                0 => HEARTBEAT,
                _ if state.first => FIRST_CHUNK.1,
                _ => NEXT_CHUNK.1,
            };
            let wait = if state.streaming {
                due.saturating_sub(state.last_emit.elapsed())
            } else {
                HEARTBEAT
            };
            // A canceled scan stops emitting, so never wait for zero time.
            let wait = wait.max(Duration::from_millis(1));
            state = self
                .wake
                .wait_timeout(state, wait)
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .0;
        }
    }
}

// ---------------------------------------------------------------------------
// Scans

/// Lists `input` for an active `root`. Blocks, so call it off the async runtime.
pub fn list(
    root: &Path,
    input: &Value,
    options: &ListOptions,
    locale: &Locale,
    token: &ScanToken,
    emit: &(dyn Fn(Value) + Sync),
) -> Result<Value, ScanError> {
    token.check()?;
    let input = input.as_str().ok_or(ScanError::OutsideRoot)?;
    let (requested, directory) = authorize(root, input)?;
    token.check()?;
    // A recursive scan must not start behind a link, even one inside the root.
    if options.recursive && !same_windows_path(&requested, &directory) {
        return Err(ScanError::OutsideLink);
    }
    let path = directory.to_string_lossy();
    let progress = Progress::new(&path, options, token, emit);
    std::thread::scope(|scope| {
        if options.stream {
            // Without this thread the scan still streams, only less evenly.
            let _ = std::thread::Builder::new()
                .name("list-progress".into())
                .spawn_scoped(scope, || progress.tick());
        }
        let result = if options.recursive {
            scan_recursive(&directory, options, locale, token, &progress)
        } else {
            scan_flat(&directory, options, locale, token, &progress)
        };
        progress.stop();
        result
    })
}

// `json!` would copy an interpolated array once more.
fn with_items(mut report: Value, items: &[Item]) -> Value {
    report["items"] = items.iter().map(Item::to_json).collect();
    report
}

fn scan_flat(
    directory: &Path,
    options: &ListOptions,
    locale: &Locale,
    token: &ScanToken,
    progress: &Progress,
) -> Result<Value, ScanError> {
    let mut folder = Folder::open(directory)?;
    let mut entries = Vec::new();
    let (mut count, mut truncated) = (0, false);
    while !truncated && folder.read(&mut entries)? {
        token.check()?;
        let mut items = Vec::with_capacity(entries.len());
        for entry in entries.drain(..) {
            if options.directories_only && !entry.directory {
                continue;
            }
            if count == options.max_files {
                truncated = true;
                break;
            }
            count += 1;
            items.push(Item::new(&folder.text, entry, None));
        }
        if !items.is_empty() {
            folder.verify()?;
            progress.commit(items);
        }
    }
    folder.verify()?;
    token.check()?;
    let mut items = progress.finish().items;
    sort(&mut items, &locale.collation(options.locale.as_ref()));
    token.check()?;
    Ok(with_items(
        json!({
            "path": progress.path,
            "skippedEntriesCount": 0,
            "truncated": truncated,
            "limitReason": truncated.then_some("files"),
        }),
        &items,
    ))
}

struct Queued {
    path: PathBuf,
    relative: Arc<str>,
    depth: usize,
}
struct FolderResult {
    children: Vec<String>,
    skipped_children: bool,
    file_limit: bool,
}

fn scan_folder(
    queued: &Queued,
    options: &ListOptions,
    token: &ScanToken,
    progress: &Progress,
    mut files_left: usize,
    dirs_left: usize,
) -> Result<FolderResult, ScanError> {
    let mut folder = Folder::open(&queued.path)?;
    let mut entries = Vec::new();
    let mut result = FolderResult {
        children: Vec::new(),
        skipped_children: false,
        file_limit: false,
    };
    while !result.file_limit && folder.read(&mut entries)? {
        token.check()?;
        let mut items = Vec::new();
        for entry in entries.drain(..) {
            if entry.directory {
                if result.children.len() < dirs_left {
                    result.children.push(entry.name);
                } else {
                    result.skipped_children = true;
                }
                continue;
            }
            let item = Item::new(&folder.text, entry, Some(queued.relative.clone()));
            let matches = match options.mode {
                FileMode::All => true,
                FileMode::Supported => item.supported,
                FileMode::Unsupported => !item.supported,
            };
            if !matches {
                continue;
            }
            if files_left == 0 {
                result.file_limit = true;
                break;
            }
            files_left -= 1;
            items.push(item);
        }
        // Validate each batch before exposing its paths.
        if !items.is_empty() {
            folder.verify()?;
            token.check()?;
            progress.commit(items);
        }
    }
    folder.verify()?;
    token.check()?;
    progress.commit(Vec::new());
    Ok(result)
}

fn scan_recursive(
    directory: &Path,
    options: &ListOptions,
    locale: &Locale,
    token: &ScanToken,
    progress: &Progress,
) -> Result<Value, ScanError> {
    let mut folders = vec![Queued {
        path: directory.into(),
        relative: "".into(),
        depth: 0,
    }];
    let (mut next, mut skipped_dirs) = (0, 0);
    let mut limit_reason = None;
    while next < folders.len() {
        token.check()?;
        let queued = &folders[next];
        let (files_left, scanned) = {
            let state = lock_or_recover(&progress.state);
            (options.max_files - state.items.len(), state.scanned_dirs)
        };
        let at_depth = queued.depth == options.max_depth;
        let dirs_left = if at_depth {
            0
        } else {
            options.max_dirs.saturating_sub(folders.len())
        };
        progress.enter_folder(scanned + 1);
        let result = scan_folder(queued, options, token, progress, files_left, dirs_left);
        let result = match result {
            Ok(result) => result,
            Err(error) => {
                token.check()?;
                if next == 0 {
                    // The start folder was authorized, so a file here means the
                    // request did not name a folder inside the root.
                    return Err(match error {
                        ScanError::NotDirectory => ScanError::OutsideLink,
                        error => error,
                    });
                }
                skipped_dirs += 1;
                next += 1;
                continue;
            }
        };
        if result.file_limit {
            limit_reason = Some("fileLimit");
            break;
        }
        if result.skipped_children {
            limit_reason.get_or_insert(if at_depth { "depthLimit" } else { "dirLimit" });
        }
        let (path, relative, depth) = (
            queued.path.clone(),
            queued.relative.clone(),
            queued.depth + 1,
        );
        folders.extend(result.children.into_iter().map(|name| Queued {
            path: path.join(&name),
            relative: if relative.is_empty() {
                name.into()
            } else {
                format!("{relative}/{name}").into()
            },
            depth,
        }));
        next += 1;
    }
    token.check()?;
    let Collected {
        mut items,
        scanned_dirs,
        ..
    } = progress.finish();
    sort(&mut items, &locale.collation(options.locale.as_ref()));
    token.check()?;
    Ok(with_items(
        json!({
            "path": progress.path,
            "recursive": true,
            "truncated": limit_reason.is_some(),
            "limitReason": limit_reason,
            "scannedDirs": scanned_dirs,
            "skippedDirsCount": skipped_dirs,
            "maxFiles": options.max_files,
            "unsupportedOnly": options.unsupported_only(),
        }),
        &items,
    ))
}

// ---------------------------------------------------------------------------
// Sorting

fn compare(locale: &[u16], a: &[u16], b: &[u16]) -> Order {
    if a.is_empty() || b.is_empty() {
        return a.len().cmp(&b.len());
    }
    let result = unsafe {
        CompareStringEx(
            locale.as_ptr(),
            SORT_DIGITSASNUMBERS | NORM_IGNORECASE,
            a.as_ptr(),
            a.len() as i32,
            b.as_ptr(),
            b.len() as i32,
            std::ptr::null(),
            std::ptr::null(),
            0,
        )
    };
    match result {
        CSTR_LESS_THAN => Order::Less,
        CSTR_EQUAL => Order::Equal,
        CSTR_GREATER_THAN => Order::Greater,
        _ => a.cmp(b),
    }
}

/// Folders first, then names in natural order, then the containing folder.
fn sort(items: &mut Vec<Item>, locale: &[u16]) {
    let wide = |text: &str| text.encode_utf16().collect::<Vec<_>>();
    let keys: Vec<_> = items
        .iter()
        .map(|item| {
            (
                !item.directory,
                wide(&item.name),
                wide(item.relative_dir.as_deref().unwrap_or("")),
            )
        })
        .collect();
    let order = merge_sort(items.len(), |a, b| {
        let (a, b) = (&keys[a], &keys[b]);
        a.0.cmp(&b.0)
            .then_with(|| compare(locale, &a.1, &b.1))
            .then_with(|| compare(locale, &a.2, &b.2))
    });
    let mut slots: Vec<_> = std::mem::take(items).into_iter().map(Some).collect();
    items.extend(order.into_iter().filter_map(|index| slots[index].take()));
}

/// Stable order of `0..len`. `slice::sort_by` may panic when a comparison is not
/// a total order, which Windows does not promise for arbitrary names, and a
/// release build aborts on panic.
fn merge_sort(len: usize, compare: impl Fn(usize, usize) -> Order) -> Vec<usize> {
    let mut source: Vec<usize> = (0..len).collect();
    let mut target = Vec::with_capacity(len);
    let mut width = 1;
    while width < len {
        target.clear();
        for run in source.chunks(width * 2) {
            let (mut left, mut right) = run.split_at(width.min(run.len()));
            while let (Some(&a), Some(&b)) = (left.first(), right.first()) {
                if compare(a, b) == Order::Greater {
                    target.push(b);
                    right = &right[1..];
                } else {
                    target.push(a);
                    left = &left[1..];
                }
            }
            target.extend_from_slice(left);
            target.extend_from_slice(right);
        }
        std::mem::swap(&mut source, &mut target);
        width *= 2;
    }
    source
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::fs;

    pub(crate) struct TempTree {
        pub(crate) root: PathBuf,
    }
    impl TempTree {
        pub(crate) fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            let dir =
                std::env::temp_dir().join(format!("all-viewer-scan-{}-{id}", std::process::id()));
            fs::create_dir(&dir).unwrap();
            Self {
                root: simplify(fs::canonicalize(dir).unwrap()),
            }
        }
        pub(crate) fn file(&self, name: &str, bytes: &[u8]) -> PathBuf {
            let path = self.root.join(name.replace('/', "\\"));
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, bytes).unwrap();
            path
        }
        fn files(&self, count: usize, ext: &str) {
            for i in 0..count {
                self.file(&format!("{i}.{ext}"), b"");
            }
        }
    }
    impl Drop for TempTree {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }
    pub(crate) fn junction(target: &Path, link: &Path) {
        let output = std::process::Command::new("cmd")
            .args(["/D", "/C", "mklink", "/J"])
            .args([link, target])
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
    }

    fn token() -> ScanToken {
        ScanToken::new(Arc::default(), 0)
    }
    fn options(value: Value) -> ListOptions {
        ListOptions::parse(Some(&value))
    }
    struct Run {
        result: Result<Value, ScanError>,
        chunks: Vec<Value>,
    }
    fn run_in(root: &Path, input: &Path, options: &ListOptions) -> Run {
        let chunks = Mutex::new(Vec::new());
        let result = list(
            root,
            &json!(input),
            options,
            &Locale::new("ko-KR"),
            &token(),
            &|chunk| lock_or_recover(&chunks).push(chunk),
        );
        Run {
            result,
            chunks: chunks.into_inner().unwrap(),
        }
    }
    fn run(tree: &TempTree, value: Value) -> Run {
        run_in(&tree.root, &tree.root, &options(value))
    }
    fn names(value: &Value) -> Vec<&str> {
        value["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["name"].as_str().unwrap())
            .collect()
    }
    fn counts(chunks: &[Value]) -> Vec<usize> {
        chunks.iter().map(|chunk| names(chunk).len()).collect()
    }

    #[test]
    fn classification_tables_match_library_cjs() {
        for table in [SUPPORTED, TEXT_EXTS, ARCHIVE_EXTS, TEXT_NAMES] {
            assert!(table.is_sorted());
        }
        assert_eq!(SUPPORTED.len(), 162);
        assert!(TEXT_EXTS.iter().all(|ext| SUPPORTED.contains(ext)));
        for (name, ext, supported, category) in [
            ("a.PNG", "png", true, None),
            ("a.ts", "ts", true, Some("text")),
            ("a.tar.GZ", "gz", true, Some("archives")),
            ("Makefile", "", true, Some("text")),
            ("readme.unknown", "unknown", false, None),
            ("hero.Model3.JSON", "json", true, Some("subculture")),
            ("data.json", "json", true, Some("text")),
            ("ending.", "", false, None),
            ("plain", "", false, None),
        ] {
            assert_eq!(
                classify(name),
                (ext.to_owned(), supported, category),
                "{name}"
            );
        }
    }

    #[test]
    fn localized_errors_match_the_shared_catalog() {
        let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/translations.json");
        let catalog: Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
        for text in [
            OUTSIDE_LINK,
            OUTSIDE_ROOT,
            CANCELED,
            MISSING,
            NOT_DIRECTORY,
            DENIED,
            BUSY,
            INVALID,
            TOO_LONG,
            LOOP,
            TIMED_OUT,
            NETWORK,
            UNKNOWN,
        ] {
            assert_eq!(catalog[text[0]], json!(text[1..]), "{}", text[0]);
        }
        let mut locale = Locale::new("en-GB");
        assert_eq!(ScanError::Canceled.message(&locale), CANCELED[1]);
        locale.sync(&json!({"ok": false, "value": {"language": "ja"}}));
        assert_eq!(locale.active(), "en-GB");
        locale.sync(&json!({"ok": true, "value": {"language": "ja", "systemLocale": "ko-KR"}}));
        assert_eq!(ScanError::Canceled.message(&locale), CANCELED[3]);
        locale.sync(&json!({"ok": true, "value": {"language": "system"}}));
        assert_eq!(ScanError::Canceled.message(&locale), CANCELED[0]);
        let unknown = |path: &str| ScanError::io(io::Error::from_raw_os_error(59), Path::new(path));
        assert_eq!(unknown(r"\\nas\share").message(&locale), NETWORK[0]);
        assert!(unknown(r"C:\a")
            .message(&locale)
            .contains("오류 코드 UNKNOWN"));
    }

    #[test]
    fn flat_items_have_the_library_shape_and_exclusions() {
        let tree = TempTree::new();
        let outside = TempTree::new();
        outside.file("secret.png", b"1");
        let image = tree.file("그림.PNG", b"12345");
        tree.file("폴더.zip/안.txt", b"1");
        for hidden in [".hidden", ".git/config", "Thumbs.db", "DESKTOP.INI"] {
            tree.file(hidden, b"1");
        }
        junction(&outside.root, &tree.root.join("link"));
        let value = run(&tree, json!({})).result.unwrap();
        assert_eq!(names(&value), ["폴더.zip", "그림.PNG"]);
        let modified = value["items"][1]["modified"].as_f64().unwrap();
        let expected = fs::metadata(&image)
            .unwrap()
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap();
        assert!((modified - expected.as_secs_f64() * 1000.0).abs() < 0.01);
        assert_eq!(
            value["items"][1],
            json!({"name": "그림.PNG", "path": image, "isDirectory": false, "ext": "png",
                "supported": true, "category": null, "size": 5, "modified": modified})
        );
        assert_eq!(value["items"][0]["isDirectory"], true);
        assert_eq!(value["items"][0]["category"], "archives");
        assert_eq!(value["items"][0]["size"], 0);
        let mut rest = value;
        rest.as_object_mut().unwrap().remove("items");
        assert_eq!(
            rest,
            json!({"path": tree.root, "skippedEntriesCount": 0, "truncated": false, "limitReason": null})
        );
        for only_folders in [
            json!(true),
            json!({"directoriesOnly": true, "stream": true}),
        ] {
            let run = run(&tree, only_folders);
            assert_eq!(names(&run.result.unwrap()), ["폴더.zip"]);
            assert!(run.chunks.is_empty());
        }
    }

    #[test]
    fn names_sort_naturally_in_korean_and_other_locales() {
        let tree = TempTree::new();
        for name in [
            "파일 10.txt",
            "파일 2.txt",
            "파일 1.txt",
            "가.txt",
            "하.txt",
            "b.txt",
            "A.txt",
            "C10.txt",
            "c9.txt",
        ] {
            tree.file(name, b"");
        }
        tree.file("폴더 11/x", b"");
        tree.file("폴더 3/x", b"");
        let value = run(&tree, json!({})).result.unwrap();
        let sorted = names(&value);
        let files: Vec<_> = sorted.iter().skip(2).copied().collect();
        assert_eq!(sorted[..2], ["폴더 3", "폴더 11"]);
        let pick = |wanted: &[&str]| -> Vec<&str> {
            files
                .iter()
                .copied()
                .filter(|name| wanted.contains(name))
                .collect()
        };
        let korean = [
            "가.txt",
            "파일 1.txt",
            "파일 2.txt",
            "파일 10.txt",
            "하.txt",
        ];
        assert_eq!(pick(&korean), korean);
        let latin = ["A.txt", "b.txt", "c9.txt", "C10.txt"];
        assert_eq!(pick(&latin), latin);

        let locale = Locale::new("de-DE");
        let name = |requested: Option<Value>| {
            let mut wide = locale.collation(requested.as_ref());
            assert_eq!(wide.pop(), Some(0));
            String::from_utf16(&wide).unwrap()
        };
        assert_eq!(name(None), "de-DE");
        for (requested, expected) in [
            (json!("ko"), "ko-KR"),
            (json!("en"), "en-US"),
            (json!("zh"), "zh-CN"),
            (json!("ja"), "ja-JP"),
            (json!("not a locale"), "ko-KR"),
            (json!("x".repeat(200)), "ko-KR"),
            (json!(1), "ko-KR"),
            (Value::Null, "de-DE"),
        ] {
            assert_eq!(name(Some(requested)), expected);
        }
    }

    #[test]
    fn merge_sort_is_stable_and_survives_inconsistent_comparisons() {
        let keys = [3, 1, 2, 1, 3, 0, 2];
        assert_eq!(
            merge_sort(keys.len(), |a, b| keys[a].cmp(&keys[b])),
            [5, 1, 3, 2, 6, 0, 4]
        );
        assert!(merge_sort(0, |_, _| Order::Equal).is_empty());
        let mut broken = merge_sort(1000, |a, b| {
            if (a * 7 + b * 13) % 3 == 0 {
                Order::Less
            } else {
                Order::Greater
            }
        });
        broken.sort();
        assert!(broken.into_iter().eq(0..1000));
    }

    #[test]
    fn recursive_modes_are_mutually_exclusive() {
        let tree = TempTree::new();
        let outside = TempTree::new();
        outside.file("secret.png", b"1");
        for name in [
            "a.png",
            "b.bin",
            "sub/a.png",
            "sub/deep/c.bin",
            "sub/deep/LICENSE",
        ] {
            tree.file(name, b"1");
        }
        tree.file(".hidden/x.png", b"1");
        junction(&outside.root, &tree.root.join("sub").join("link"));
        let supported = run(&tree, json!({"recursive": true, "supportedOnly": true}));
        let supported = supported.result.unwrap();
        assert_eq!(names(&supported), ["a.png", "a.png", "LICENSE"]);
        let folders: Vec<_> = supported["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["relativeDir"].as_str().unwrap())
            .collect();
        assert_eq!(folders, ["", "sub", "sub/deep"]);
        assert_eq!(
            supported["items"][2]["path"],
            json!(tree.root.join(r"sub\deep\LICENSE"))
        );
        let unsupported = run(
            &tree,
            json!({"recursive": true, "unsupportedOnly": true, "supportedOnly": true}),
        )
        .result
        .unwrap();
        assert_eq!(names(&unsupported), ["b.bin", "c.bin"]);
        let all = run(&tree, json!({"recursive": true, "unsupportedOnly": "true"}));
        assert_eq!(names(&all.result.unwrap()).len(), 5);
        let mut rest = supported;
        rest.as_object_mut().unwrap().remove("items");
        assert_eq!(
            rest,
            json!({"path": tree.root, "recursive": true, "truncated": false, "limitReason": null,
                "scannedDirs": 3, "skippedDirsCount": 0, "maxFiles": 2000, "unsupportedOnly": false})
        );
        assert_eq!(unsupported["maxFiles"], 500);
        assert_eq!(unsupported["unsupportedOnly"], true);
    }

    #[test]
    fn recursive_scans_stop_at_2000_and_500_files() {
        let tree = TempTree::new();
        tree.files(2001, "png");
        tree.files(501, "bin");
        for (key, limit) in [("supportedOnly", 2000), ("unsupportedOnly", 500)] {
            let value = run(&tree, json!({"recursive": true, key: true, "maxFiles": 1}))
                .result
                .unwrap();
            assert_eq!(names(&value).len(), limit);
            assert_eq!(value["limitReason"], "fileLimit");
            assert_eq!(value["maxFiles"], limit);
        }
        // Exactly at the limit is complete.
        fs::remove_file(tree.root.join("2000.png")).unwrap();
        let value = run(&tree, json!({"recursive": true, "supportedOnly": true}));
        assert_eq!(value.result.unwrap()["truncated"], false);
    }

    #[test]
    fn folder_and_depth_limits_are_reported() {
        let tree = TempTree::new();
        for name in ["a/1.png", "b/2.png", "c/3.png", "a/x/4.png"] {
            tree.file(name, b"");
        }
        let mut limited = options(json!({"recursive": true}));
        limited.max_dirs = 2;
        let value = run_in(&tree.root, &tree.root, &limited).result.unwrap();
        assert_eq!(
            (&value["scannedDirs"], &value["limitReason"]),
            (&json!(2), &json!("dirLimit"))
        );
        limited.max_dirs = 100;
        limited.max_depth = 1;
        let value = run_in(&tree.root, &tree.root, &limited).result.unwrap();
        assert_eq!(names(&value), ["1.png", "2.png", "3.png"]);
        assert_eq!(value["limitReason"], "depthLimit");
        limited.max_depth = 0;
        let value = run_in(&tree.root, &tree.root, &limited).result.unwrap();
        assert!(names(&value).is_empty());
    }

    #[test]
    fn flat_limit_truncates_without_streaming_extra_items() {
        let tree = TempTree::new();
        tree.files(50, "png");
        let mut limited = options(json!({"stream": true}));
        assert_eq!(limited.max_files, 50_000);
        limited.max_files = 40;
        let run = run_in(&tree.root, &tree.root, &limited);
        let value = run.result.unwrap();
        assert_eq!(names(&value).len(), 40);
        assert_eq!(value["truncated"], true);
        assert_eq!(value["limitReason"], "files");
        assert_eq!(counts(&run.chunks).iter().sum::<usize>(), 40);
    }

    #[test]
    fn recursive_chunks_hold_16_then_60_items() {
        let tree = TempTree::new();
        tree.files(150, "png");
        tree.file("sub/last.png", b"");
        let options =
            json!({"recursive": true, "supportedOnly": true, "stream": true, "listId": 7});
        let run = run(&tree, options);
        let value = run.result.unwrap();
        let sizes = counts(&run.chunks);
        assert_eq!(sizes[..3], [16, 60, 60]);
        let streamed: std::collections::HashSet<_> = run.chunks.iter().flat_map(names).collect();
        assert_eq!(streamed.len(), 151);
        assert_eq!(sizes.iter().sum::<usize>(), 151);
        assert_eq!(names(&value).len(), 151);
        let mut first = run.chunks[0].clone();
        assert_eq!(first["items"][0]["relativeDir"], "");
        first.as_object_mut().unwrap().remove("items");
        assert_eq!(
            first,
            json!({"listId": 7, "path": tree.root, "totalCount": 150, "scannedDirs": 1,
                "recursive": true, "unsupportedOnly": false, "maxFiles": 2000, "done": false})
        );
    }

    #[test]
    fn flat_folders_stream_only_above_32_entries() {
        let tree = TempTree::new();
        tree.files(32, "png");
        let small = run(&tree, json!({"stream": true, "listId": 1}));
        assert!(small.chunks.is_empty());
        assert_eq!(names(&small.result.unwrap()).len(), 32);
        tree.file("one more.png", b"");
        let large = run(&tree, json!({"stream": true, "listId": 1}));
        assert_eq!(counts(&large.chunks), [16, 17]);
        let mut first = large.chunks[0].clone();
        first.as_object_mut().unwrap().remove("items");
        assert_eq!(
            first,
            json!({"listId": 1, "path": tree.root, "totalCount": 33, "scannedDirs": 1,
                "recursive": false, "unsupportedOnly": false, "maxFiles": 50_000, "done": false})
        );
        assert!(run(&tree, json!({"listId": 1})).chunks.is_empty());
    }

    #[test]
    fn a_blocked_scan_still_flushes_results_and_heartbeats() {
        for recursive in [true, false] {
            let options = options(json!({"recursive": recursive, "stream": true}));
            let token = token();
            let (tx, rx) = std::sync::mpsc::channel();
            let tx = Mutex::new(tx);
            let emit = |chunk: Value| lock_or_recover(&tx).send(chunk).unwrap();
            let progress = Progress::new("C:\\slow", &options, &token, &emit);
            let item = |name: String| {
                let entry = Entry {
                    name,
                    directory: false,
                    size: 0,
                    modified: 0.0,
                };
                Item::new("C:\\slow", entry, None)
            };
            let count = if recursive { 3 } else { 33 };
            std::thread::scope(|scope| {
                scope.spawn(|| progress.tick());
                progress.commit((0..count).map(|i| item(format!("{i}.png"))).collect());
                // The scan makes no further calls; the ticker alone must report.
                let mut received = 0;
                let wait = Duration::from_secs(5);
                while received < count {
                    received += names(&rx.recv_timeout(wait).unwrap()).len();
                }
                let before = Instant::now();
                let heartbeat = rx.recv_timeout(wait).unwrap();
                assert!(names(&heartbeat).is_empty());
                assert_eq!(heartbeat["totalCount"], count);
                assert!(before.elapsed() >= Duration::from_millis(100));
                token.cancel();
                while rx.try_recv().is_ok() {}
                progress.commit((0..100).map(|i| item(format!("late {i}.png"))).collect());
                progress.stop();
            });
            assert!(rx.try_recv().is_err(), "canceled scans must stay silent");
        }
    }

    #[test]
    fn cancellation_and_root_changes_end_a_running_scan() {
        let tree = TempTree::new();
        tree.files(400, "png");
        for recursive in [true, false] {
            let options = options(json!({"recursive": recursive, "stream": true}));
            for root_change in [false, true] {
                let epoch = Arc::new(AtomicU64::new(4));
                let token = ScanToken::new(epoch.clone(), 4);
                let emitted = AtomicU64::new(0);
                let result = list(
                    &tree.root,
                    &json!(tree.root),
                    &options,
                    &Locale::new("ko"),
                    &token,
                    &|_| {
                        emitted.fetch_add(1, Ordering::SeqCst);
                        if root_change {
                            epoch.fetch_add(1, Ordering::SeqCst);
                        } else {
                            token.cancel();
                        }
                    },
                );
                let error = result.unwrap_err();
                assert!(
                    matches!(
                        (root_change, &error),
                        (false, ScanError::Canceled) | (true, ScanError::OutsideLink)
                    ),
                    "{error:?}"
                );
                assert_eq!(emitted.into_inner(), 1);
            }
        }
    }

    #[test]
    fn paths_outside_the_root_are_rejected() {
        let tree = TempTree::new();
        let outside = TempTree::new();
        let inside = tree.file("inner/file.png", b"1");
        outside.file("secret.png", b"1");
        let sibling = tree.root.with_file_name(format!(
            "{}x",
            tree.root.file_name().unwrap().to_string_lossy()
        ));
        junction(&outside.root, &tree.root.join("escape"));
        junction(&tree.root.join("inner"), &tree.root.join("alias"));
        let flat = options(json!({}));
        let recursive = options(json!({"recursive": true}));
        let error =
            |path: &Path, options: &ListOptions| run_in(&tree.root, path, options).result.err();
        for path in [
            outside.root.clone(),
            sibling,
            tree.root.join(".."),
            tree.root.join(r"inner\..\..\other"),
            verbatim(&tree.root),
            "relative".into(),
            "C:relative".into(),
            "".into(),
        ] {
            for options in [&flat, &recursive] {
                assert!(
                    matches!(error(&path, options), Some(ScanError::OutsideRoot)),
                    "{path:?}"
                );
            }
        }
        for options in [&flat, &recursive] {
            assert!(matches!(
                error(&tree.root.join("escape"), options),
                Some(ScanError::OutsideLink)
            ));
            assert!(matches!(
                error(&tree.root.join("missing"), options),
                Some(ScanError::Io { .. })
            ));
        }
        // A link that stays inside the root may be browsed but not scanned.
        let alias = run_in(&tree.root, &tree.root.join("alias"), &flat);
        assert_eq!(
            alias.result.unwrap()["path"],
            json!(tree.root.join("inner"))
        );
        assert!(matches!(
            error(&tree.root.join("alias"), &recursive),
            Some(ScanError::OutsideLink)
        ));
        assert!(matches!(
            error(&inside, &flat),
            Some(ScanError::NotDirectory)
        ));
        assert!(matches!(
            error(&inside, &recursive),
            Some(ScanError::OutsideLink)
        ));
        // Case and separators do not matter; the canonical spelling is returned.
        let loose = tree
            .root
            .to_string_lossy()
            .to_uppercase()
            .replace('\\', "/")
            + "/INNER/.";
        let value = run_in(&tree.root, Path::new(&loose), &recursive);
        assert_eq!(
            value.result.unwrap()["path"],
            json!(tree.root.join("inner"))
        );

        let file = |path: &Path| authorize_file(&tree.root, &path.to_string_lossy());
        assert_eq!(file(&inside).unwrap().0, inside);
        assert_eq!(
            file(&tree.root.join(r"alias\file.png")).unwrap().0,
            inside,
            "links inside the root resolve to their target"
        );
        assert!(matches!(
            file(&tree.root.join(r"escape\secret.png")),
            Err(ScanError::OutsideLink)
        ));
        assert!(file(&outside.root.join("secret.png")).is_err());
        assert!(file(&tree.root.join("inner")).is_err());
    }

    #[test]
    fn a_folder_replaced_by_a_junction_is_not_listed() {
        let tree = TempTree::new();
        let outside = TempTree::new();
        tree.file("folder/inside.png", b"1");
        let path = tree.root.join("folder");
        let mut folder = Folder::open(&path).unwrap();
        fs::rename(&path, tree.root.join("moved")).unwrap();
        junction(&outside.root, &path);
        let mut entries = Vec::new();
        assert!(folder.read(&mut entries).unwrap());
        assert_eq!(
            entries[0].name, "inside.png",
            "the handle keeps its directory"
        );
        assert!(matches!(folder.verify(), Err(ScanError::OutsideLink)));
        assert!(matches!(Folder::open(&path), Err(ScanError::OutsideLink)));
    }

    #[test]
    fn sidecar_times_survive_parsing_unchanged() {
        // Off by one unit in the last place without serde_json's `float_roundtrip`.
        for text in ["1794112642071.423", "1794428446879.704"] {
            assert_eq!(
                serde_json::from_str::<Value>(text).unwrap().to_string(),
                text
            );
        }
    }

    #[test]
    fn path_keys_match_the_sidecar_normalization() {
        assert_eq!(path_key(r"C:\A\.\B\..\한글.PNG"), r"c:\a\한글.png");
        assert_eq!(path_key("C:/A//b/"), r"c:\a\b");
        assert_eq!(path_key(r"\\NAS\Share\X"), r"\\nas\share\x");
        assert!(within(
            Path::new(r"\\nas\share\"),
            Path::new(r"\\NAS\share\x")
        ));
        assert!(!within(
            Path::new(r"\\nas\share"),
            Path::new(r"\\nas\share2\x")
        ));
        let unc = Path::new(r"\\nas\share\x");
        assert_eq!(verbatim(unc), Path::new(r"\\?\UNC\nas\share\x"));
        assert_eq!(simplify(verbatim(unc)), unc);
    }

    /// Compares whole results with `library.cjs` for the folder in `PARITY_DIR`.
    #[test]
    #[ignore = "needs node and PARITY_DIR"]
    fn results_equal_library_cjs() {
        let script = "const { Library } = require(process.argv[1]); (async () => {\
            const library = new Library(); const { path } = await library.setRoot(process.argv[2]);\
            const out = [path]; for (const options of JSON.parse(process.argv[3])) {\
            const start = performance.now(); const value = await library.list(path, options);\
            out.push({ ms: performance.now() - start, value }); }\
            process.stdout.write(JSON.stringify(out)); })();";
        let modes = json!([
            {"directoriesOnly": true},
            {},
            {"recursive": true, "supportedOnly": true},
            {"recursive": true, "unsupportedOnly": true},
            {"recursive": true},
        ]);
        let library = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/library.cjs");
        let output = std::process::Command::new("node")
            .args(["-e", script])
            .arg(library)
            .arg(std::env::var_os("PARITY_DIR").unwrap())
            .arg(modes.to_string())
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        let expected: Value = serde_json::from_slice(&output.stdout).unwrap();
        let root = PathBuf::from(expected[0].as_str().unwrap());
        for (i, mode) in modes.as_array().unwrap().iter().enumerate() {
            let start = Instant::now();
            let actual = run_in(&root, &root, &options(mode.clone())).result.unwrap();
            let elapsed = start.elapsed().as_secs_f64() * 1000.0;
            let mut expected = expected[i + 1].clone();
            let count = names(&actual).len();
            println!(
                "{mode}: {count} items, rust {elapsed:.1} ms, node {:.1} ms",
                expected["ms"].as_f64().unwrap()
            );
            let order = names(&actual)
                .iter()
                .zip(names(&expected["value"]))
                .filter(|(a, b)| *a != b)
                .count();
            println!("  {order} names in a different position");
            let mut actual = actual;
            for value in [&mut actual, &mut expected["value"]] {
                let items = value["items"].as_array_mut().unwrap();
                items.sort_by_key(|item| item["path"].as_str().unwrap().to_owned());
                for item in items {
                    // JSON does not distinguish 1 from 1.0.
                    item["modified"] = item["modified"].as_f64().unwrap().into();
                }
            }
            let expected = &expected["value"];
            let pairs = [&actual, expected].map(|value| value["items"].as_array().unwrap());
            for (a, b) in pairs[0].iter().zip(pairs[1]) {
                assert_eq!(a, b);
            }
            assert_eq!(actual, *expected);
        }
    }
}
