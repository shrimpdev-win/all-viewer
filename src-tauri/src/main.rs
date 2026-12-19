#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod fs_scan;
mod shell_thumb;
mod thumb_store;
mod watcher;

use base64::{engine::general_purpose::STANDARD, Engine};
use fs_scan::{ListOptions, Locale, ScanError, ScanToken};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};
use tauri::{http, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{ChildStderr, ChildStdout, Command},
    sync::{mpsc, oneshot, watch},
};
use watcher::Watcher;

const SERVICE_UNAVAILABLE: &str = "SERVICE_UNAVAILABLE: Preview service unavailable";
const REQUEST_DENIED: &str = "REQUEST_DENIED: Request denied";
const REQUEST_TIMEOUT: &str = "REQUEST_TIMEOUT: Request timed out";
type Reply = oneshot::Sender<Result<Value, String>>;
struct RenderJob {
    payload: Option<Value>,
    reply: Reply,
}
struct RenderGuard<'a> {
    jobs: &'a Mutex<HashMap<String, RenderJob>>,
    label: String,
    window: Option<WebviewWindow>,
}
impl Drop for RenderGuard<'_> {
    fn drop(&mut self) {
        lock_or_recover(self.jobs).remove(&self.label);
        if let Some(window) = self.window.take() {
            let _ = window.destroy();
        }
    }
}
fn lock_or_recover<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct Waiter<'a> {
    connection: &'a Connection,
    id: u64,
    cancel: Option<mpsc::Permit<'a, u64>>,
}
impl Drop for Waiter<'_> {
    fn drop(&mut self) {
        if lock_or_recover(&self.connection.pending)
            .remove(&self.id)
            .is_some()
        {
            // A transmitted root change may already have committed in the child.
            if let Some(slot) = self.cancel.take() {
                slot.send(self.id);
            }
        }
    }
}

// Native replies and outstanding requests belong to exactly one child process.
struct Connection {
    outbox: mpsc::Sender<Value>,
    cancels: mpsc::Sender<u64>,
    pending: Mutex<HashMap<u64, Reply>>,
    root_changes: Mutex<HashSet<u64>>,
    sequence: AtomicU64,
}
impl Connection {
    fn new(capacity: usize, first_id: u64) -> (Self, mpsc::Receiver<Value>, mpsc::Receiver<u64>) {
        let (outbox, messages) = mpsc::channel(capacity);
        // Match the sidecar's active dispatch limit. A cancellation never needs
        // an extra task or space in a saturated preview queue.
        let (cancels, cancellations) = mpsc::channel(128);
        (
            Self {
                outbox,
                cancels,
                pending: Mutex::default(),
                root_changes: Mutex::default(),
                sequence: AtomicU64::new(first_id),
            },
            messages,
            cancellations,
        )
    }

    async fn write_messages(
        &self,
        mut input: impl tokio::io::AsyncWrite + Unpin,
        mut messages: mpsc::Receiver<Value>,
        mut cancellations: mpsc::Receiver<u64>,
    ) -> Result<(), String> {
        loop {
            let message = tokio::select! {
                biased;
                Some(id) = cancellations.recv() => json!({"type": "cancel-request", "id": id}),
                message = messages.recv() => message.ok_or(SERVICE_UNAVAILABLE)?,
            };
            if let (Some(id), Some(method)) = (message["id"].as_u64(), message["method"].as_str()) {
                // Skip requests cancelled before transmission.
                let pending = lock_or_recover(&self.pending);
                if !pending.contains_key(&id) {
                    continue;
                }
                if matches!(method, "set-root" | "choose-root") {
                    let mut changes = lock_or_recover(&self.root_changes);
                    // If the child stops replying, restart it with the last known
                    // root instead of evicting an ID that may still commit.
                    if changes.len() >= 128 {
                        return Err("Too many unacknowledged root changes".into());
                    }
                    changes.insert(id);
                }
            }
            let mut bytes = serde_json::to_vec(&message).map_err(|e| e.to_string())?;
            bytes.push(b'\n');
            input
                .write_all(&bytes)
                .await
                .map_err(|_| SERVICE_UNAVAILABLE)?;
        }
    }

    async fn request(&self, method: &str, args: Value) -> Result<Value, String> {
        let cancel = match method {
            "cancel-list" | "__shutdown" => None,
            _ => Some(
                self.cancels
                    .reserve()
                    .await
                    .map_err(|_| SERVICE_UNAVAILABLE)?,
            ),
        };
        let slot = self
            .outbox
            .reserve()
            .await
            .map_err(|_| SERVICE_UNAVAILABLE)?;
        let id = self.sequence.fetch_add(1, Ordering::Relaxed);
        let (reply, rx) = oneshot::channel();
        lock_or_recover(&self.pending).insert(id, reply);
        let _waiter = Waiter {
            connection: self,
            id,
            cancel,
        };
        let mut message = json!({"id": id, "method": method});
        message["args"] = args;
        slot.send(message);
        rx.await.map_err(|_| SERVICE_UNAVAILABLE)?
    }

    fn finish_reply(&self, id: u64, value: Value, media: &Mutex<MediaScope>) {
        if lock_or_recover(&self.root_changes).remove(&id) && value["ok"] == true {
            if let Some(path) = value["value"]["path"].as_str() {
                lock_or_recover(media).set_root(Some(path.to_owned()));
            }
        }
        if let Some(reply) = lock_or_recover(&self.pending).remove(&id) {
            let _ = reply.send(Ok(value));
        }
    }

    fn disconnect(&self) {
        for (_, reply) in lock_or_recover(&self.pending).drain() {
            let _ = reply.send(Err(SERVICE_UNAVAILABLE.into()));
        }
        lock_or_recover(&self.root_changes).clear();
    }
}

type Emit = Arc<dyn Fn(&'static str, Value) + Send + Sync>;

struct ActiveScan {
    token: Arc<ScanToken>,
    list_id: Option<Value>,
}
#[derive(Default)]
struct ListState {
    scan: Option<ActiveScan>,
    // Folder key, recursive, unsupportedOnly.
    last_scope: Option<(String, bool, bool)>,
}

/// Listing, watching and thumbnails served without the sidecar.
/// Lock order: `MediaScope`, then `list`, then `watcher` or `thumbs`.
struct NativeFiles {
    // Advances with the active root, which invalidates every running scan.
    epoch: Arc<AtomicU64>,
    list: Mutex<ListState>,
    watcher: Mutex<Option<Watcher>>,
    thumbs: Mutex<thumb_store::ThumbStore>,
    locale: Mutex<Locale>,
}
impl NativeFiles {
    fn new(system_locale: &str) -> Self {
        Self {
            epoch: Arc::default(),
            list: Mutex::default(),
            watcher: Mutex::default(),
            thumbs: Mutex::default(),
            locale: Mutex::new(Locale::new(system_locale)),
        }
    }

    fn cancel_scan(&self) {
        if let Some(scan) = lock_or_recover(&self.list).scan.take() {
            scan.token.cancel();
        }
    }

    fn root_changed(&self) {
        self.epoch.fetch_add(1, Ordering::AcqRel);
        let mut list = lock_or_recover(&self.list);
        if let Some(scan) = list.scan.take() {
            scan.token.cancel();
        }
        list.last_scope = None;
        lock_or_recover(&self.watcher).take();
        lock_or_recover(&self.thumbs).clear_all();
    }

    /// Registers a listing, and returns whether it left the previous scope, which
    /// makes the previews queued for that scope obsolete.
    fn begin_list(
        &self,
        input: &Value,
        options: &ListOptions,
        epoch: u64,
    ) -> (Arc<ScanToken>, bool) {
        let token = Arc::new(ScanToken::new(self.epoch.clone(), epoch));
        let mut list = lock_or_recover(&self.list);
        let replaces = |scan: &ActiveScan| {
            !options.directories_only
                || (options.list_id.is_some() && options.list_id != scan.list_id)
        };
        if list.scan.as_ref().is_some_and(replaces) {
            if let Some(scan) = list.scan.take() {
                scan.token.cancel();
            }
        }
        if options.directories_only {
            return (token, false);
        }
        let scope = (
            input.as_str().map(fs_scan::path_key).unwrap_or_default(),
            options.recursive,
            options.unsupported_only(),
        );
        let switched = list.last_scope.as_ref().is_some_and(|last| *last != scope);
        list.last_scope = Some(scope);
        list.scan = Some(ActiveScan {
            token: token.clone(),
            list_id: options.list_id.clone(),
        });
        (token, switched)
    }

    fn run_list(
        &self,
        root: &str,
        input: &Value,
        options: &ListOptions,
        token: &Arc<ScanToken>,
        emit: Emit,
    ) -> Result<Value, String> {
        let locale = lock_or_recover(&self.locale).clone();
        let progress = |chunk| emit("viewer-list-progress", chunk);
        let result = fs_scan::list(Path::new(root), input, options, &locale, token, &progress)
            .and_then(|value| {
                if !options.directories_only {
                    let folder = value["path"].as_str().unwrap_or_default();
                    self.watch_listed(folder, options, token, emit.clone())?;
                }
                Ok(value)
            });
        let mut list = lock_or_recover(&self.list);
        if list
            .scan
            .as_ref()
            .is_some_and(|scan| Arc::ptr_eq(&scan.token, token))
        {
            list.scan = None;
        }
        drop(list);
        result.map_err(|error| error.message(&locale))
    }

    fn watch_listed(
        &self,
        folder: &str,
        options: &ListOptions,
        token: &ScanToken,
        emit: Emit,
    ) -> Result<(), ScanError> {
        let path = Path::new(folder);
        let covered = lock_or_recover(&self.watcher)
            .as_ref()
            .is_some_and(|watcher| watcher.covers(path, options.recursive));
        // Opening a folder can block on a slow share, so do it without locks.
        // Some network drives do not support notifications at all.
        let fresh = if covered {
            None
        } else {
            Watcher::start(path, options.recursive, move |path| {
                let path = path.to_string_lossy();
                emit("viewer-dir-changed", json!({ "path": path }));
            })
            .ok()
        };
        let mut list = lock_or_recover(&self.list);
        token.check()?;
        list.last_scope = Some((
            fs_scan::path_key(folder),
            options.recursive,
            options.unsupported_only(),
        ));
        if !covered {
            *lock_or_recover(&self.watcher) = fresh;
        }
        Ok(())
    }

    /// Applies the sidecar's cache scope. After `preserveUnchanged` the renderer
    /// keeps showing unchanged previews, so their URLs have to stay valid.
    fn clear_thumbs(&self, options: &Value) {
        let mut thumbs = lock_or_recover(&self.thumbs);
        if options.is_null() {
            return thumbs.clear_all();
        }
        if let Some(selected) = options["selectedPath"].as_str() {
            thumbs.evict_file(&fs_scan::path_key(selected));
        }
        if let Some(folder) = options["folder"].as_str() {
            if options["preserveUnchanged"] != true {
                thumbs.evict_folder(&fs_scan::path_key(folder), options["recursive"] == true);
            }
        }
    }
}

struct CancelOnDrop(Arc<ScanToken>);
impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.cancel();
    }
}

struct Backend {
    native: Arc<NativeFiles>,
    current: Mutex<Option<Arc<Connection>>>,
    first_attempt: watch::Receiver<bool>,
    stopping: AtomicBool,
    stop_signal: tokio::sync::Notify,
    init_config: Value,
    media: Mutex<MediaScope>,
    supervisor: Mutex<Supervisor>,
    service: PathBuf,
    logs: PathBuf,
    renders: Mutex<HashMap<String, RenderJob>>,
    sequence: AtomicU64,
    render_slot: tokio::sync::Semaphore,
}
impl Backend {
    async fn request(&self, method: &str, args: Value) -> Result<Value, String> {
        let call = self.request_inner(method, args);
        if matches!(
            method,
            "choose-root" | "choose-favorite" | "choose-bookmark-target" | "export-image"
        ) {
            call.await
        } else {
            timed_request(Duration::from_secs(60), call).await
        }
    }
    async fn request_inner(&self, method: &str, args: Value) -> Result<Value, String> {
        let mut first_attempt = self.first_attempt.clone();
        first_attempt
            .wait_for(|finished| *finished)
            .await
            .map_err(|_| SERVICE_UNAVAILABLE)?;
        let connection = lock_or_recover(&self.current)
            .clone()
            .ok_or(SERVICE_UNAVAILABLE)?;
        connection.request(method, args).await
    }

    /// Drops previews queued for a folder the user has left. The message has no
    /// ID, so no reply is awaited. It must enter the queue before this listing's
    /// results can cause new preview requests, because it cancels everything
    /// ahead of it and nothing behind it.
    async fn cancel_previews(&self) {
        let Some(connection) = lock_or_recover(&self.current).clone() else {
            return;
        };
        let message = json!({"method": "cancel-list", "args": []});
        if let Err(mpsc::error::TrySendError::Full(message)) = connection.outbox.try_send(message) {
            let send = connection.outbox.send(message);
            let _ = tokio::time::timeout(Duration::from_millis(250), send).await;
        }
    }

    /// Runs a listing natively, or returns `None` without an active root. The
    /// sidecar then answers with its own error.
    async fn list(&self, args: &Value, emit: Emit) -> Option<Result<Value, String>> {
        let (root, epoch) = {
            let media = lock_or_recover(&self.media);
            let epoch = self.native.epoch.load(Ordering::Acquire);
            (media.active_root.clone()?, epoch)
        };
        let options = ListOptions::parse(args.get(1));
        let input = args[0].clone();
        let (token, switched) = self.native.begin_list(&input, &options, epoch);
        let _guard = CancelOnDrop(token.clone());
        if switched {
            self.cancel_previews().await;
        }
        let native = self.native.clone();
        let work = tauri::async_runtime::spawn_blocking(move || {
            native.run_list(&root, &input, &options, &token, emit)
        });
        let listed = timed_request(Duration::from_secs(60), async {
            work.await.map_err(|error| error.to_string())
        });
        Some(listed.await.map(|result| match result {
            Ok(value) => {
                // `json!` would copy the whole listing.
                let mut reply = json!({"ok": true});
                reply["value"] = value;
                reply
            }
            Err(error) => json!({"ok": false, "error": error}),
        }))
    }

    /// Replaces a decoded image's data URL with a short `avthumb` URL.
    async fn preview(&self, method: &str, args: Value) -> Result<Value, String> {
        let file_key = args[0].as_str().map(fs_scan::path_key);
        let generation = lock_or_recover(&self.media).generation;
        if let (Some(key), "regenerate-preview") = (&file_key, method) {
            lock_or_recover(&self.native.thumbs).evict_file(key);
        }
        let mut reply = self.request(method, args).await?;
        if let (Some(key), Some((mime, bytes))) = (file_key, thumb_store::image_payload(&reply)) {
            let media = lock_or_recover(&self.media);
            // A root change has already cleared the store.
            if media.generation == generation {
                let token = lock_or_recover(&self.native.thumbs).insert(&key, mime, bytes);
                if let Some(token) = token {
                    thumb_store::replace_data_url(&mut reply, &token);
                }
            }
        }
        Ok(reply)
    }

    async fn dispatch(&self, method: &str, args: Value, emit: Emit) -> Result<Value, String> {
        match method {
            "list" => match self.list(&args, emit).await {
                Some(result) => result,
                None => self.request(method, args).await,
            },
            "cancel-list" => {
                self.native.cancel_scan();
                self.request(method, args).await
            }
            "preview" | "archive-entry" | "regenerate-preview" => self.preview(method, args).await,
            "clear-cache" => {
                self.native.clear_thumbs(&args[0]);
                self.request(method, args).await
            }
            "initial" | "set-language" => {
                let reply = self.request(method, args).await?;
                lock_or_recover(&self.native.locale).sync(&reply);
                Ok(reply)
            }
            _ => self.request(method, args).await,
        }
    }
}

async fn timed_request<T>(
    limit: Duration,
    request: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    tokio::time::timeout(limit, request)
        .await
        .map_err(|_| REQUEST_TIMEOUT)?
}

#[cfg(windows)]
struct ProcessJob(isize);
#[cfg(windows)]
impl Drop for ProcessJob {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0 as _);
        }
    }
}

// Job ownership ensures FFmpeg, 7-Zip and workers exit with the application.
#[cfg(windows)]
fn attach_job(pid: u32) -> Result<ProcessJob, String> {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::{JobObjects::*, Threading::*},
    };
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
        let ok = !process.is_null()
            && SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as _,
                std::mem::size_of_val(&limits) as u32,
            ) != 0
            && AssignProcessToJobObject(job, process) != 0;
        if !process.is_null() {
            CloseHandle(process);
        }
        if !ok {
            let error = std::io::Error::last_os_error().to_string();
            CloseHandle(job);
            return Err(error);
        }
        Ok(ProcessJob(job as isize))
    }
}

fn local_main(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|_| REQUEST_DENIED)?;
    if window.label() != "main" || !local_url(&url) || url.path() != "/src/ui/index.html" {
        return Err(REQUEST_DENIED.into());
    }
    Ok(())
}
fn render_origin(label: &str, url: &tauri::Url) -> bool {
    label.starts_with("render-") && local_url(url)
}
fn local_url(url: &tauri::Url) -> bool {
    url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            (url.scheme(), url.host_str()),
            ("tauri", Some("localhost")) | ("http", Some("tauri.localhost"))
        )
}

#[tauri::command]
async fn viewer_request(
    window: WebviewWindow,
    state: tauri::State<'_, Arc<Backend>>,
    method: String,
    args: Value,
) -> Result<Value, String> {
    local_main(&window)?;
    const ALLOWED: &[&str] = &[
        "initial",
        "choose-root",
        "set-root",
        "add-favorite",
        "choose-favorite",
        "remove-favorite",
        "bookmark-folders",
        "bookmark-state",
        "edit-bookmark",
        "choose-bookmark-target",
        "list",
        "cancel-list",
        "epub-chapter",
        "preview",
        "regenerate-preview",
        "prepare-image-export",
        "export-image",
        "clear-cache",
        "reveal",
        "open-default",
        "copy-location",
        "copy-text",
        "set-language",
        "set-theme",
        "archive-entry",
    ];
    if !ALLOWED.contains(&method.as_str()) || !args.is_array() {
        return Err(REQUEST_DENIED.into());
    }
    let app = window.app_handle().clone();
    let emit: Emit = Arc::new(move |event, payload| {
        let _ = app.emit(event, payload);
    });
    state.dispatch(&method, args, emit).await
}
#[tauri::command]
async fn restart_service(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<Backend>>,
) -> Result<(), String> {
    local_main(&window)?;
    let mut supervisor = lock_or_recover(&state.supervisor);
    if state.stopping.load(Ordering::Acquire) {
        return Err(SERVICE_UNAVAILABLE.into());
    }
    if supervisor.rearm() {
        let _ = app.emit("viewer-service-restarting", json!({"attempt":1}));
        supervisor.task = Some(tauri::async_runtime::spawn(supervise(
            app,
            state.inner().clone(),
            None,
        )));
    }
    Ok(())
}

#[tauri::command]
fn render_read(
    window: WebviewWindow,
    state: tauri::State<'_, Arc<Backend>>,
) -> Result<Value, String> {
    if !render_origin(window.label(), &window.url().map_err(|e| e.to_string())?) {
        return Err(REQUEST_DENIED.into());
    }
    lock_or_recover(&state.renders)
        .get_mut(window.label())
        .and_then(|job| job.payload.take())
        .ok_or("Unknown render job".into())
}
#[tauri::command]
fn render_done(
    window: WebviewWindow,
    state: tauri::State<'_, Arc<Backend>>,
    result: Value,
) -> Result<(), String> {
    if !render_origin(window.label(), &window.url().map_err(|e| e.to_string())?) {
        return Err(REQUEST_DENIED.into());
    }
    let job = lock_or_recover(&state.renders)
        .remove(window.label())
        .ok_or("Unknown render job")?;
    let valid = result["kind"] == "image"
        && result["dataUrl"]
            .as_str()
            .map(|s| s.starts_with("data:image/png;base64,") && s.len() < 16 * 1024 * 1024)
            .unwrap_or(false)
        && ["width", "height"].iter().all(|key| {
            result[key]
                .as_u64()
                .map(|n| n > 0 && n <= 1400)
                .unwrap_or(false)
        });
    let _ = job.reply.send(Ok(if valid { result } else { Value::Null }));
    Ok(())
}

async fn native(
    app: tauri::AppHandle,
    backend: Arc<Backend>,
    method: &str,
    mut args: Value,
) -> Result<Value, String> {
    match method {
        "dir-changed" => {
            let path = args["path"].as_str().ok_or("Missing path")?;
            app.emit("viewer-dir-changed", json!({ "path": path }))
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "list-progress" => {
            let _ = app.emit("viewer-list-progress", args);
            Ok(Value::Null)
        }
        "shell-thumbnail" => {
            let path = args["path"].as_str().ok_or("Missing path")?.to_owned();
            let root = lock_or_recover(&backend.media).active_root.clone();
            let png = tauri::async_runtime::spawn_blocking(move || shell_thumbnail(&root?, &path))
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({"data": png.map(|bytes| STANDARD.encode(bytes))}))
        }
        "open-dialog" | "save-dialog" => {
            let save = method == "save-dialog";
            let mut dialog = app.dialog().file();
            if let Some(window) = app.get_webview_window("main") {
                dialog = dialog.set_parent(&window);
            }
            if let Some(title) = args["title"].as_str() {
                dialog = dialog.set_title(title);
            }
            if let Some(path) = args["defaultPath"].as_str() {
                let path = std::path::Path::new(path);
                if save {
                    if let Some(parent) = path.parent() {
                        dialog = dialog.set_directory(parent);
                    }
                    if let Some(name) = path.file_name() {
                        dialog = dialog.set_file_name(name.to_string_lossy());
                    }
                } else {
                    dialog = dialog.set_directory(path);
                }
            }
            if let Some(filters) = args["filters"].as_array() {
                for filter in filters {
                    let extensions: Vec<&str> = filter["extensions"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .collect();
                    dialog =
                        dialog.add_filter(filter["name"].as_str().unwrap_or("Images"), &extensions);
                }
            }
            let (tx, rx) = oneshot::channel();
            if save {
                dialog.save_file(move |path| {
                    let _ = tx.send(path);
                });
            } else {
                dialog.pick_folder(move |path| {
                    let _ = tx.send(path);
                });
            }
            let path = rx
                .await
                .map_err(|e| e.to_string())?
                .map(|path| path.into_path().map(|p| p.to_string_lossy().into_owned()))
                .transpose()
                .map_err(|e| e.to_string())?;
            Ok(if save {
                json!({"canceled":path.is_none(), "filePath":path})
            } else {
                json!({"canceled":path.is_none(), "filePaths":path.into_iter().collect::<Vec<_>>()})
            })
        }
        "reveal" => {
            app.opener()
                .reveal_item_in_dir(args["path"].as_str().ok_or("Missing path")?)
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "open" => {
            app.opener()
                .open_path(args["path"].as_str().ok_or("Missing path")?, None::<&str>)
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "clipboard" => {
            app.clipboard()
                .write_text(args["text"].as_str().ok_or("Missing text")?)
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "render" => {
            let _permit = backend
                .render_slot
                .acquire()
                .await
                .map_err(|e| e.to_string())?;
            let payload = args["payload"].take();
            let kind = args["kind"].as_str().ok_or("Missing render kind")?;
            if !["fla", "swf"].contains(&kind) {
                return Err("Invalid render kind".into());
            }
            let label = format!(
                "render-{}",
                backend.sequence.fetch_add(1, Ordering::Relaxed)
            );
            let (tx, rx) = oneshot::channel();
            let mut guard = RenderGuard {
                jobs: &backend.renders,
                label,
                window: None,
            };
            lock_or_recover(guard.jobs).insert(
                guard.label.clone(),
                RenderJob {
                    payload: Some(payload),
                    reply: tx,
                },
            );
            guard.window = Some(
                WebviewWindowBuilder::new(
                    &app,
                    &guard.label,
                    WebviewUrl::App(format!("src/{kind}/index.html").into()),
                )
                .title("Preview renderer")
                .visible(false)
                .inner_size(1000.0, 800.0)
                .skip_taskbar(true)
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .on_download(|_, _| false)
                .on_navigation(local_url)
                .build()
                .map_err(|error| error.to_string())?,
            );
            let result = tokio::time::timeout(Duration::from_secs(30), rx).await;
            Ok(result
                .ok()
                .and_then(Result::ok)
                .and_then(Result::ok)
                .unwrap_or(Value::Null))
        }
        _ => Err("Unknown native operation".into()),
    }
}

fn shell_thumbnail(root: &str, path: &str) -> Option<Vec<u8>> {
    // Hold the handle so no folder above the file can be swapped for a link
    // while Explorer opens the path again.
    let (path, _held) = fs_scan::authorize_file(Path::new(root), path).ok()?;
    shell_thumb::render_shell_thumbnail(&path)
}

const MEDIA_CHUNK: u64 = 4 * 1024 * 1024;
const MEDIA_TTL: Duration = Duration::from_secs(5);
const MEDIA_CACHE_LIMIT: usize = 128;
const MEDIA_ORIGIN: &str = if cfg!(windows) {
    "http://tauri.localhost"
} else {
    "tauri://localhost"
};

#[derive(Clone)]
struct MediaAuth {
    path: PathBuf,
    mime: String,
    size: u64,
}
impl MediaAuth {
    fn parse(value: &Value) -> Option<Self> {
        Some(Self {
            path: value["path"].as_str()?.into(),
            mime: value["mime"].as_str()?.into(),
            size: value["size"].as_u64()?,
        })
    }
}
#[derive(Default)]
struct MediaScope {
    active_root: Option<String>,
    generation: u64,
    // Path keys use component-wise comparison. Each generation starts with an empty cache.
    cache: HashMap<PathBuf, (Instant, MediaAuth)>,
    // Runs for every committed root, including replies that arrive after a timeout.
    on_root_change: Option<Box<dyn Fn() + Send>>,
    // A restarted sidecar is confirming the root that is already active.
    restoring: bool,
}
impl MediaScope {
    fn forget_stale(&mut self, path: &Path, generation: u64, issued: Instant) {
        if self.generation == generation
            && self
                .cache
                .get(path)
                .is_some_and(|(time, _)| *time == issued)
        {
            self.cache.remove(path);
        }
    }

    fn remember(&mut self, path: PathBuf, auth: MediaAuth, now: Instant) {
        self.cache
            .retain(|_, (created, _)| now.duration_since(*created) < MEDIA_TTL);
        if self.cache.len() >= MEDIA_CACHE_LIMIT && !self.cache.contains_key(&path) {
            if let Some(oldest) = self
                .cache
                .iter()
                .min_by_key(|(_, (time, _))| *time)
                .map(|(key, _)| key.clone())
            {
                self.cache.remove(&oldest);
            }
        }
        self.cache.insert(path, (now, auth));
    }
    fn invalidate(&mut self) {
        self.generation += 1;
        self.cache.clear();
    }
    fn set_root(&mut self, root: Option<String>) {
        let confirmed = self.restoring && self.active_root == root;
        self.active_root = root;
        self.invalidate();
        if !confirmed {
            if let Some(notify) = &self.on_root_change {
                notify();
            }
        }
    }
    fn permits(&self, path: &Path) -> bool {
        let Some(root) = &self.active_root else {
            return false;
        };
        let root = Path::new(root);
        #[cfg(windows)]
        return path
            .ancestors()
            .any(|p| same_windows_path(dunce::simplified(p), dunce::simplified(root)));
        #[cfg(not(windows))]
        return path.starts_with(root);
    }
}

fn media_etag(metadata: &std::fs::Metadata) -> std::io::Result<String> {
    let nanos = match metadata.modified()?.duration_since(std::time::UNIX_EPOCH) {
        Ok(elapsed) => elapsed.as_nanos() as i128,
        Err(before) => -(before.duration().as_nanos() as i128),
    };
    Ok(format!(
        "\"{}-{}-{}\"",
        metadata.len(),
        nanos.div_euclid(1_000_000_000),
        nanos.rem_euclid(1_000_000_000)
    ))
}

fn parse_range(header: &str, size: u64) -> Option<(u64, u64)> {
    let (first, last) = header.strip_prefix("bytes=")?.trim().split_once('-')?;
    if !first
        .bytes()
        .chain(last.bytes())
        .all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let last_byte = size.checked_sub(1)?;
    let (start, end) = if first.is_empty() {
        let suffix = last.parse::<u64>().ok()?;
        if suffix == 0 {
            return None;
        }
        (size.saturating_sub(suffix), last_byte)
    } else {
        let start = first.parse::<u64>().ok()?;
        let end = if last.is_empty() {
            last_byte
        } else {
            last.parse::<u64>().ok()?.min(last_byte)
        };
        (start, end)
    };
    (start <= end).then_some((start, end))
}

type MediaResponse = http::Response<Vec<u8>>;

fn media_status(status: u16) -> MediaResponse {
    http::Response::builder()
        .status(status)
        .body(Vec::new())
        .unwrap()
}

#[cfg(windows)]
fn final_path(file: &std::fs::File, volume: u32) -> Option<PathBuf> {
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;
    let mut buffer = vec![0u16; 512];
    loop {
        let count = unsafe {
            GetFinalPathNameByHandleW(
                file.as_raw_handle(),
                buffer.as_mut_ptr(),
                buffer.len() as u32,
                volume,
            )
        } as usize;
        if count == 0 || count > 32768 {
            return None;
        }
        if count < buffer.len() {
            return Some(std::ffi::OsString::from_wide(&buffer[..count]).into());
        }
        buffer.resize(count + 1, 0);
    }
}

#[cfg(windows)]
fn same_windows_path(a: &Path, b: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Globalization::{CompareStringOrdinal, CSTR_EQUAL};
    let a: Vec<_> = a.as_os_str().encode_wide().collect();
    let b: Vec<_> = b.as_os_str().encode_wide().collect();
    unsafe {
        CompareStringOrdinal(a.as_ptr(), a.len() as i32, b.as_ptr(), b.len() as i32, 1)
            == CSTR_EQUAL
    }
}

#[cfg(windows)]
fn matches_volume_path(file: &std::fs::File, volume_root: &std::fs::File, relative: &Path) -> bool {
    use windows_sys::Win32::Storage::FileSystem::VOLUME_NAME_NT;
    let (Some(actual), Some(root)) = (
        final_path(file, VOLUME_NAME_NT),
        final_path(volume_root, VOLUME_NAME_NT),
    ) else {
        return false;
    };
    same_windows_path(&actual, &root.join(relative))
}

#[cfg(windows)]
fn is_authorized_handle(file: &std::fs::File, expected: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_BACKUP_SEMANTICS;
    if !expected.is_absolute() {
        return false;
    }
    if final_path(file, 0).is_some_and(|actual| {
        same_windows_path(dunce::simplified(&actual), dunce::simplified(expected))
    }) {
        return true;
    }
    // Normalize only the drive/share mapping. Reopening the full authorized
    // pathname would follow a junction replaced after sidecar authorization.
    let Some(root) = expected.ancestors().last() else {
        return false;
    };
    let Ok(relative) = expected.strip_prefix(root) else {
        return false;
    };
    if !relative
        .components()
        .all(|part| matches!(part, std::path::Component::Normal(_)))
    {
        return false;
    }
    std::fs::OpenOptions::new()
        .access_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(root)
        .is_ok_and(|volume| matches_volume_path(file, &volume, relative))
}

#[derive(Clone)]
struct SizeMismatch;

fn read_media(
    request: &http::Request<Vec<u8>>,
    media: MediaAuth,
) -> Result<MediaResponse, Box<dyn std::error::Error>> {
    use std::io::{Read, Seek, SeekFrom};
    let path = media.path.as_path();
    let mut file = std::fs::File::open(path)?;
    #[cfg(windows)]
    if !is_authorized_handle(&file, path) {
        return Ok(media_status(403));
    }
    let metadata = file.metadata()?;
    let size = metadata.len();
    #[cfg(not(windows))]
    if dunce::canonicalize(path)? != std::path::Path::new(path) {
        return Ok(media_status(403));
    }
    if !metadata.is_file() {
        return Ok(media_status(403));
    }
    let etag = media_etag(&metadata)?;
    let mut response = http::Response::builder()
        .header("Access-Control-Allow-Origin", MEDIA_ORIGIN)
        .header(
            "Access-Control-Expose-Headers",
            "Accept-Ranges, Content-Range, ETag",
        )
        .header("Accept-Ranges", "bytes")
        .header("ETag", &etag)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Type", media.mime.as_str());
    let conditional = request.headers().contains_key("If-Match");
    if conditional
        && !request
            .headers()
            .get_all("If-Match")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .map(str::trim)
            .any(|v| v == "*" || v == etag)
    {
        return Ok(response.status(412).body(Vec::new())?);
    }
    if size != media.size {
        let mut denied = media_status(403);
        denied.extensions_mut().insert(SizeMismatch);
        return Ok(denied);
    }
    if request.method() == http::Method::HEAD {
        return Ok(response
            .status(200)
            .header("Content-Length", size)
            .body(Vec::new())?);
    }
    let requested = if let Some(header) = request.headers().get("range") {
        let Some(range) = header
            .to_str()
            .ok()
            .and_then(|value| parse_range(value, size))
        else {
            return Ok(response
                .status(416)
                .header("Content-Range", format!("bytes */{size}"))
                .body(Vec::new())?);
        };
        Some(range)
    } else if size > MEDIA_CHUNK {
        Some((0, size - 1))
    } else {
        None
    };
    let (start, length) = if let Some((start, end)) = requested {
        let end = end.min(start.saturating_add(MEDIA_CHUNK - 1));
        response = response
            .status(206)
            .header("Content-Range", format!("bytes {start}-{end}/{size}"));
        (start, end - start + 1)
    } else {
        (0, size)
    };
    if start != 0 {
        file.seek(SeekFrom::Start(start))?;
    }
    let mut bytes = vec![0; length as usize];
    if let Err(error) = file.read_exact(&mut bytes) {
        if error.kind() == std::io::ErrorKind::UnexpectedEof {
            return Ok(response
                .status(if conditional { 412 } else { 409 })
                .body(Vec::new())?);
        }
        return Err(error.into());
    }
    if conditional && media_etag(&file.metadata()?)? != etag {
        return Ok(response.status(412).body(Vec::new())?);
    }
    Ok(response.header("Content-Length", length).body(bytes)?)
}

fn thumb_response(
    thumbs: &Mutex<thumb_store::ThumbStore>,
    request: &http::Request<Vec<u8>>,
) -> MediaResponse {
    if !matches!(*request.method(), http::Method::GET | http::Method::HEAD) {
        return media_status(400);
    }
    let thumb = request
        .uri()
        .path()
        .strip_prefix("/t/")
        .and_then(|token| lock_or_recover(thumbs).get(token));
    let Some(thumb) = thumb else {
        return media_status(404);
    };
    let length = thumb.bytes.len();
    let body = if request.method() == http::Method::HEAD {
        Vec::new()
    } else {
        thumb.bytes.to_vec()
    };
    http::Response::builder()
        .header("Access-Control-Allow-Origin", MEDIA_ORIGIN)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Type", thumb.mime)
        .header("Content-Length", length)
        .body(body)
        .unwrap()
}

async fn media_response(backend: Arc<Backend>, request: http::Request<Vec<u8>>) -> MediaResponse {
    if request.uri().path() == "/file" && request.method() == http::Method::OPTIONS {
        return http::Response::builder()
            .status(204)
            .header("Access-Control-Allow-Origin", MEDIA_ORIGIN)
            .header("Access-Control-Allow-Methods", "HEAD, GET")
            .header("Access-Control-Allow-Headers", "Range, If-Match")
            .body(Vec::new())
            .unwrap();
    }
    if request.uri().path() != "/file"
        || !matches!(*request.method(), http::Method::GET | http::Method::HEAD)
    {
        return media_status(400);
    }
    let Ok(url) = tauri::Url::parse(&request.uri().to_string()) else {
        return media_status(400);
    };
    let Some((_, path)) = url.query_pairs().find(|(key, _)| key == "path") else {
        return media_status(400);
    };
    let key = PathBuf::from(path.as_ref());
    let (generation, cached) = {
        let scope = lock_or_recover(&backend.media);
        let cached = scope
            .cache
            .get(&key)
            .filter(|(created, _)| created.elapsed() < MEDIA_TTL);
        (scope.generation, cached.cloned())
    };
    let request = Arc::new(request);
    let read = |auth| {
        let request = request.clone();
        tauri::async_runtime::spawn_blocking(move || {
            read_media(&request, auth).unwrap_or_else(|_| media_status(404))
        })
    };
    if let Some((issued, auth)) = cached {
        let response = read(auth).await.unwrap_or_else(|_| media_status(500));
        let mut scope = lock_or_recover(&backend.media);
        if scope.generation != generation {
            return media_status(403);
        }
        if response.status() != 412 && response.extensions().get::<SizeMismatch>().is_none() {
            return response;
        }
        scope.forget_stale(&key, generation, issued);
    }
    // Retry only a stale cache hit, preserving Range and If-Match.
    let started = Instant::now();
    let Ok(reply) = backend.request("authorize-media", json!([path])).await else {
        return media_status(503);
    };
    let Some(auth) = MediaAuth::parse(&reply["value"]).filter(|_| reply["ok"] == true) else {
        return media_status(403);
    };
    {
        let mut scope = lock_or_recover(&backend.media);
        if scope.generation != generation || !scope.permits(&auth.path) {
            return media_status(403);
        }
        if !scope
            .cache
            .get(&key)
            .is_some_and(|(issued, _)| *issued >= started)
        {
            scope.remember(key, auth.clone(), Instant::now());
        }
    }
    let response = read(auth).await.unwrap_or_else(|_| media_status(500));
    if lock_or_recover(&backend.media).generation != generation {
        return media_status(403);
    }
    response
}

fn documents_path(documents: Option<PathBuf>, home: impl FnOnce() -> Option<PathBuf>) -> PathBuf {
    documents.or_else(home).unwrap_or_else(std::env::temp_dir)
}

fn cli_root(args: impl Iterator<Item = String>) -> Option<String> {
    let mut positional = None;
    for arg in args {
        if let Some(path) = arg.strip_prefix("--root=").filter(|path| !path.is_empty()) {
            return Some(path.to_owned());
        }
        if positional.is_none() && !arg.starts_with('-') && !arg.is_empty() {
            positional = std::path::absolute(arg.trim_matches(['\'', '"']))
                .ok()
                .map(|path| path.to_string_lossy().into_owned());
        }
    }
    positional
}

const LOG_LIMIT: u64 = 2 * 1024 * 1024;

async fn write_log(
    mut stderr: impl tokio::io::AsyncRead + Unpin,
    dir: &Path,
) -> std::io::Result<()> {
    use tokio::fs;
    fs::create_dir_all(dir).await?;
    let path = dir.join("sidecar.log");
    let mut log = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .await?;
    let mut size = log.metadata().await?.len();
    let mut buffer = [0; 8192];
    loop {
        let count = stderr.read(&mut buffer).await?;
        if count == 0 {
            return log.flush().await;
        }
        let mut chunk = &buffer[..count];
        while !chunk.is_empty() {
            if size >= LOG_LIMIT {
                log.flush().await?;
                drop(log);
                fs::rename(&path, dir.join("sidecar.log.1")).await?;
                log = fs::File::create(&path).await?;
                size = 0;
            }
            let take = chunk.len().min((LOG_LIMIT - size) as usize);
            log.write_all(&chunk[..take]).await?;
            size += take as u64;
            chunk = &chunk[take..];
        }
    }
}

async fn capture_stderr(mut stderr: ChildStderr, dir: PathBuf) {
    if let Err(error) = write_log(&mut stderr, &dir).await {
        eprintln!("Sidecar log unavailable: {error}");
        let _ = tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await;
    }
}

fn take_notification(message: &mut Value) -> Option<(&'static str, Value)> {
    match message["notify"].as_str()? {
        "list-progress" => Some(("viewer-list-progress", message["args"].take())),
        _ => None,
    }
}

fn handle_reply_or_notify(
    message: &mut Value,
    connection: &Connection,
    media: &Mutex<MediaScope>,
    emit: impl FnOnce(&'static str, Value),
) -> bool {
    if let Some(id) = message["id"].as_u64() {
        connection.finish_reply(id, message["value"].take(), media);
        true
    } else if let Some((event, payload)) = take_notification(message) {
        emit(event, payload);
        true
    } else {
        false
    }
}

async fn read_replies(
    app: &tauri::AppHandle,
    backend: &Arc<Backend>,
    connection: &Arc<Connection>,
    output: ChildStdout,
) {
    let mut lines = BufReader::new(output).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(mut message) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if handle_reply_or_notify(
            &mut message,
            connection,
            &backend.media,
            |event, payload| {
                let _ = app.emit(event, payload);
            },
        ) {
            continue;
        }
        if let Some(id) = message["nativeId"].as_u64() {
            let (backend, app, connection) = (backend.clone(), app.clone(), connection.clone());
            tauri::async_runtime::spawn(async move {
                let args = message["args"].take();
                let response = tokio::select! {
                    biased;
                    _ = connection.outbox.closed() => return,
                    result = native(app, backend, message["method"].as_str().unwrap_or(""), args) => result,
                };
                let mut reply = json!({"nativeId": id});
                match response {
                    Ok(value) => reply["value"] = value,
                    Err(error) => reply["error"] = Value::String(error),
                }
                let _ = connection.outbox.send(reply).await;
            });
        }
    }
}

async fn initialize(
    connection: &Connection,
    config: &Value,
    media: &Mutex<MediaScope>,
    logs: &Path,
) -> Result<(), String> {
    let limit = Duration::from_secs(30);
    let reply = timed_request(limit, connection.request("__init", json!([config]))).await?;
    if reply["ok"] != true {
        return Err(reply["error"]
            .as_str()
            .unwrap_or("Preview service initialization failed")
            .into());
    }
    let root = lock_or_recover(media).active_root.clone();
    if let Some(path) = root {
        lock_or_recover(media).restoring = true;
        let restored = timed_request(limit, connection.request("set-root", json!([path]))).await;
        lock_or_recover(media).restoring = false;
        let failure = match restored {
            Ok(reply) if reply["ok"] == true && reply["value"]["path"].is_string() => return Ok(()),
            Ok(reply) => reply["error"]
                .as_str()
                .unwrap_or("Missing restored root")
                .to_owned(),
            // Never publish a connection whose restore is still in flight.
            Err(error) => return Err(error),
        };
        lock_or_recover(media).set_root(None);
        let note = format!("Could not restore active root {path:?}: {failure}\n");
        if let Err(error) = write_log(note.as_bytes(), logs).await {
            eprintln!("{note}Sidecar log unavailable: {error}");
        }
    }
    Ok(())
}

async fn run_sidecar(
    app: &tauri::AppHandle,
    backend: &Arc<Backend>,
    startup: &mut Option<watch::Sender<bool>>,
    restarting: bool,
) -> Result<(), String> {
    let service = &backend.service;
    let mut command = Command::new(service.join("runtime/node.exe"));
    command
        .arg(service.join("src/sidecar.cjs"))
        .current_dir(service)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let job = attach_job(child.id().ok_or("Missing service PID")?)?;
    let input = child.stdin.take().ok_or("Missing service stdin")?;
    let (connection, messages, cancellations) = Connection::new(128, 1);
    let connection = Arc::new(connection);
    let output = child.stdout.take().ok_or("Missing service stdout")?;
    let mut logger = tokio::spawn(capture_stderr(
        child.stderr.take().ok_or("Missing service stderr")?,
        backend.logs.clone(),
    ));
    let ready = async {
        initialize(
            &connection,
            &backend.init_config,
            &backend.media,
            &backend.logs,
        )
        .await?;
        *lock_or_recover(&backend.current) = Some(connection.clone());
        if let Some(tx) = startup.take() {
            let _ = tx.send(true);
        }
        if restarting && !backend.stopping.load(Ordering::Acquire) {
            let root = lock_or_recover(&backend.media).active_root.clone();
            let _ = app.emit("viewer-service-recovered", json!({"root": root}));
        }
        std::future::pending::<Result<(), String>>().await
    };
    let result = tokio::select! {
        result = ready => result,
        result = connection.write_messages(input, messages, cancellations) => result,
        _ = read_replies(app, backend, &connection, output) => Err("Sidecar stdout closed".into()),
        status = child.wait() => Err(format!("Sidecar exited: {status:?}")),
        _ = backend.stop_signal.notified() => Ok(()),
    };
    lock_or_recover(&backend.current).take();
    lock_or_recover(&backend.media).invalidate();
    #[cfg(windows)]
    drop(job);
    let _ = child.kill().await;
    connection.disconnect();
    if tokio::time::timeout(Duration::from_secs(2), &mut logger)
        .await
        .is_err()
    {
        logger.abort();
    }
    result
}

fn restart_delay(history: &mut VecDeque<Instant>, now: Instant) -> Option<Duration> {
    while history
        .front()
        .is_some_and(|time| now.duration_since(*time) >= Duration::from_secs(60))
    {
        history.pop_front();
    }
    let delay = *[200, 500, 1000, 2000, 4000].get(history.len())?;
    history.push_back(now);
    Some(Duration::from_millis(delay))
}

#[derive(Default)]
struct Supervisor {
    failed: bool,
    restart_history: VecDeque<Instant>,
    task: Option<tauri::async_runtime::JoinHandle<()>>,
}
impl Supervisor {
    fn next_retry(&mut self, now: Instant) -> Option<Duration> {
        let delay = restart_delay(&mut self.restart_history, now);
        self.failed = delay.is_none();
        delay
    }
    fn rearm(&mut self) -> bool {
        if !self.failed {
            return false;
        }
        self.restart_history.clear();
        std::mem::take(&mut self.failed)
    }
}

async fn supervise(
    app: tauri::AppHandle,
    backend: Arc<Backend>,
    mut startup: Option<watch::Sender<bool>>,
) {
    let mut restarting = startup.is_none();
    while !backend.stopping.load(Ordering::Acquire) {
        if let Err(error) = run_sidecar(&app, &backend, &mut startup, restarting).await {
            eprintln!("Preview service: {error}");
        }
        // Release requests waiting for the first initialization attempt.
        if let Some(tx) = startup.take() {
            let _ = tx.send(true);
        }
        if backend.stopping.load(Ordering::Acquire) {
            break;
        }
        let delay = {
            let mut supervisor = lock_or_recover(&backend.supervisor);
            let Some(delay) = supervisor.next_retry(Instant::now()) else {
                let _ = app.emit("viewer-service-failed", json!({}));
                return;
            };
            let _ = app.emit(
                "viewer-service-restarting",
                json!({"attempt":supervisor.restart_history.len()}),
            );
            delay
        };
        restarting = true;
        tokio::select! {
            _ = tokio::time::sleep(delay) => {},
            _ = backend.stop_signal.notified() => break,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct MonitorBounds {
    name: Option<String>,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    work_x: i32,
    work_y: i32,
    work_width: u32,
    work_height: u32,
}

impl MonitorBounds {
    fn from_monitor(monitor: &tauri::Monitor) -> Self {
        let pos = monitor.position();
        let size = monitor.size();
        let work = monitor.work_area();
        Self {
            name: monitor.name().cloned(),
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            work_x: work.position.x,
            work_y: work.position.y,
            work_width: work.size.width,
            work_height: work.size.height,
        }
    }

    fn same_as(&self, other: &Self) -> bool {
        self.x == other.x
            && self.y == other.y
            && self.width == other.width
            && self.height == other.height
            && (self.name.is_none() || other.name.is_none() || self.name == other.name)
    }

    fn centered_position(&self, window_width: u32, window_height: u32) -> (i32, i32) {
        let x = self.work_x + (self.work_width as i64 - window_width as i64).max(0) as i32 / 2;
        let y = self.work_y + (self.work_height as i64 - window_height as i64).max(0) as i32 / 2;
        (x, y)
    }
}

fn prefer_secondary_test_monitor(
    test_data: Option<&std::ffi::OsStr>,
    monitor_pref: Option<&str>,
) -> bool {
    test_data.is_some()
        && !monitor_pref.is_some_and(|value| value.trim().eq_ignore_ascii_case("primary"))
}

fn pick_secondary_monitor(
    monitors: &[MonitorBounds],
    primary: Option<&MonitorBounds>,
) -> Option<MonitorBounds> {
    monitors
        .iter()
        .find(|monitor| match primary {
            Some(primary) => !monitor.same_as(primary),
            None => monitor.x != 0 || monitor.y != 0,
        })
        .cloned()
}

fn main() {
    let app = tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("avmedia", |context, request, responder| {
            let app = context.app_handle();
            if context.webview_label() != "main" || !app.get_webview_window("main").is_some_and(|w| local_main(&w).is_ok()) {
                responder.respond(media_status(403));
                return;
            }
            let backend = app.state::<Arc<Backend>>().inner().clone();
            tauri::async_runtime::spawn(async move { responder.respond(media_response(backend, request).await); });
        })
        .register_uri_scheme_protocol("avthumb", |context, request| {
            let app = context.app_handle();
            if context.webview_label() != "main" || !app.get_webview_window("main").is_some_and(|w| local_main(&w).is_ok()) {
                return media_status(403);
            }
            thumb_response(&app.state::<Arc<Backend>>().native.thumbs, &request)
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![viewer_request, restart_service, render_read, render_done])
        .setup(|app| {
            let root = if cfg!(debug_assertions) { std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.tauri-stage/service") }
                else { app.path().resource_dir()?.join("service") };
            // Resource paths in release builds can carry Windows' extended path
            // prefix. Node's CommonJS entry resolver requires a normal DOS path.
            let root = dunce::simplified(&root).to_path_buf();
            let test_data = std::env::var_os("VIEWER_TEST_DATA");
            let test_mode = test_data.is_some();
            let prefer_secondary = prefer_secondary_test_monitor(
                test_data.as_deref(),
                std::env::var("VIEWER_TEST_MONITOR").ok().as_deref(),
            );
            let profile = test_data.map(PathBuf::from)
                .unwrap_or(app.path().config_dir()?.join("폴더 미리보기"));
            let logs = profile.join("logs");
            let (startup, first_attempt) = watch::channel(false);
            let system_locale = sys_locale::get_locale().unwrap_or("en-US".into());
            let native = Arc::new(NativeFiles::new(&system_locale));
            let files = native.clone();
            let backend = Arc::new(Backend {
                native,
                current: Mutex::new(None),
                first_attempt,
                stopping: AtomicBool::new(false),
                stop_signal: tokio::sync::Notify::new(),
                media: Mutex::new(MediaScope {
                    on_root_change: Some(Box::new(move || files.root_changed())),
                    ..Default::default()
                }),
                supervisor: Mutex::new(Supervisor::default()),
                service: root,
                logs,
                init_config: json!({ "profile": profile, "version": app.package_info().version.to_string(), "documents": documents_path(app.path().document_dir().ok(), || app.path().home_dir().ok()),
                    "root": cli_root(std::env::args().skip(1)), "systemLocale": system_locale,
                    "hasNativeShellThumbnail": true, "disableWatcher": true }),
                renders: Mutex::new(HashMap::new()),
                sequence: AtomicU64::new(1),
                render_slot: tokio::sync::Semaphore::new(1),
            });
            app.manage(backend.clone());
            lock_or_recover(&backend.supervisor).task = Some(tauri::async_runtime::spawn(supervise(app.handle().clone(), backend.clone(), Some(startup))));
            let secondary_monitor = if prefer_secondary {
                let primary = app.primary_monitor()?.map(|m| MonitorBounds::from_monitor(&m));
                let available = app.available_monitors()?;
                let bounds: Vec<_> = available.iter().map(MonitorBounds::from_monitor).collect();
                pick_secondary_monitor(&bounds, primary.as_ref()).and_then(|chosen| {
                    available
                        .into_iter()
                        .find(|m| MonitorBounds::from_monitor(m).same_as(&chosen))
                        .map(|monitor| (monitor, chosen))
                })
            } else {
                None
            };
            let mut builder = WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .on_navigation(local_url)
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .on_download(|_, _| false);
            if test_mode {
                // Create hidden + unfocused so GUI tests never flash or steal focus on the primary monitor.
                builder = builder.visible(false).focused(false);
            }
            let window = builder.build()?;
            if let Some((_, ref bounds)) = secondary_monitor {
                let outer = window.outer_size()?;
                let (x, y) = bounds.centered_position(outer.width, outer.height);
                window.set_position(tauri::PhysicalPosition::new(x, y))?;
            }
            let target_monitor = secondary_monitor
                .as_ref()
                .map(|(monitor, _)| monitor.clone())
                .or(window.current_monitor()?);
            if let Some(monitor) = target_monitor {
                let area = monitor.work_area().size.to_logical::<f64>(monitor.scale_factor());
                let scale = window.scale_factor()?;
                let outer = window.outer_size()?.to_logical::<f64>(scale);
                let inner = window.inner_size()?.to_logical::<f64>(scale);
                if outer.width > area.width * 0.9 || outer.height > area.height * 0.9 {
                    let width = inner.width - (outer.width - area.width * 0.9).max(0.0);
                    let height = inner.height - (outer.height - area.height * 0.9).max(0.0);
                    window.set_size(tauri::LogicalSize::new(width.max(1.0), height.max(1.0)))?;
                    if secondary_monitor.is_none() {
                        window.center()?;
                    }
                }
                if !test_mode && (area.width < 1024.0 || area.height < 680.0) { window.maximize()?; }
            }
            if let Some((_, ref bounds)) = secondary_monitor {
                let outer = window.outer_size()?;
                let (x, y) = bounds.centered_position(outer.width, outer.height);
                window.set_position(tauri::PhysicalPosition::new(x, y))?;
            }
            if test_mode {
                window.show()?;
            }
            Ok(())
        })
        .build(tauri::generate_context!()).expect("Could not start All Viewer");
    app.run(|handle, event| {
        if let tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } = &event
        {
            if label == "main" {
                handle.exit(0);
            } else if label.starts_with("render-") {
                // A renderer closed before render_done must release its semaphore slot.
                let backend = handle.state::<Arc<Backend>>();
                lock_or_recover(&backend.renders).remove(label);
            }
        }
        if let tauri::RunEvent::Exit = event {
            let backend = handle.state::<Arc<Backend>>();
            backend.stopping.store(true, Ordering::Release);
            tauri::async_runtime::block_on(async {
                let _ = tokio::time::timeout(
                    Duration::from_millis(1500),
                    backend.request("__shutdown", json!([])),
                )
                .await;
                backend.stop_signal.notify_one();
                let supervisor = lock_or_recover(&backend.supervisor).task.take();
                if let Some(task) = supervisor {
                    let _ = task.await;
                }
            });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, File};

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            let dir =
                std::env::temp_dir().join(format!("all-viewer-rust-{}-{id}", std::process::id()));
            fs::create_dir(&dir).unwrap();
            Self(dir)
        }

        fn media(&self, size: u64, method: &str, range: Option<&str>) -> MediaResponse {
            let path = self.0.join("test.pdf");
            File::create(&path).unwrap().set_len(size).unwrap();
            let path = dunce::canonicalize(path).unwrap();
            let mut request = http::Request::builder().method(method);
            if let Some(range) = range {
                request = request.header("Range", range);
            }
            read_media(
                &request.body(Vec::new()).unwrap(),
                MediaAuth {
                    path,
                    size,
                    mime: "application/pdf".into(),
                },
            )
            .unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn closed_and_open_ranges() {
        assert_eq!(parse_range("bytes=1-3", 10), Some((1, 3)));
        assert_eq!(parse_range("bytes=8-", 10), Some((8, 9)));
        assert_eq!(parse_range("bytes=8-200", 10), Some((8, 9)));
    }

    #[test]
    fn suffix_ranges() {
        assert_eq!(parse_range("bytes=-3", 10), Some((7, 9)));
        assert_eq!(parse_range("bytes=-20", 10), Some((0, 9)));
    }

    #[test]
    fn rejects_invalid_and_unsatisfiable_ranges() {
        for header in [
            "bytes=10-",
            "bytes=5-3",
            "items=1-2",
            "bytes=1-2,4-5",
            "bytes=",
            "bytes=-0",
            "bytes=+1-2",
            "bytes=-",
        ] {
            assert_eq!(parse_range(header, 10), None, "{header}");
        }
        assert_eq!(parse_range("bytes=0-", 0), None);
        let response = Fixture::new().media(12, "GET", Some("bytes=15-"));
        assert_eq!(response.status(), 416);
        assert_eq!(response.headers()["Content-Range"], "bytes */12");
    }

    #[test]
    fn full_get_caps_large_media() {
        let file = Fixture::new();
        let response = file.media(MEDIA_CHUNK + 1, "GET", None);
        assert_eq!(response.status(), 206);
        assert_eq!(
            response.headers()["Content-Length"],
            MEDIA_CHUNK.to_string()
        );
        assert_eq!(
            response.headers()["Content-Range"],
            "bytes 0-4194303/4194305"
        );
        assert_eq!(response.body().len() as u64, MEDIA_CHUNK);
        for size in [0, 7, MEDIA_CHUNK] {
            let complete = file.media(size, "GET", None);
            assert_eq!(complete.status(), 200);
            assert_eq!(complete.body().len() as u64, size);
        }
    }

    #[test]
    fn explicit_range_get_caps_and_seeks() {
        let file = Fixture::new();
        let response = file.media(MEDIA_CHUNK + 9, "GET", Some("bytes=3-"));
        assert_eq!(
            response.headers()["Content-Range"],
            "bytes 3-4194306/4194313"
        );
        assert_eq!(response.body().len() as u64, MEDIA_CHUNK);
        let path = file.0.join("contents.pdf");
        fs::write(&path, b"0123456789").unwrap();
        let response = read_media(
            &http::Request::builder()
                .header("Range", "bytes=-2")
                .body(vec![])
                .unwrap(),
            MediaAuth {
                path: dunce::canonicalize(path).unwrap(),
                size: 10,
                mime: "application/pdf".into(),
            },
        )
        .unwrap();
        assert_eq!(response.body(), b"89");
    }

    #[test]
    fn head_reports_whole_file_without_reading_body() {
        let response = Fixture::new().media(MEDIA_CHUNK + 1, "HEAD", Some("bytes=1-2"));
        assert_eq!(response.status(), 200);
        assert_eq!(response.headers()["Content-Length"], "4194305");
        assert_eq!(response.headers()["Content-Type"], "application/pdf");
        assert_eq!(response.headers()["Accept-Ranges"], "bytes");
        assert_eq!(response.headers()["X-Content-Type-Options"], "nosniff");
        assert!(response.body().is_empty());
    }

    #[test]
    fn conditional_media_get_uses_the_open_files_version() {
        let fixture = Fixture::new();
        let path = fixture.0.join("version.pdf");
        fs::write(&path, b"first").unwrap();
        let auth = MediaAuth {
            path: dunce::canonicalize(&path).unwrap(),
            size: 5,
            mime: "application/pdf".into(),
        };
        let request = |method, tag: Option<&str>| {
            let mut builder = http::Request::builder()
                .method(method)
                .header("Range", "bytes=1-2");
            if let Some(tag) = tag {
                builder = builder.header("If-Match", tag);
            }
            read_media(&builder.body(vec![]).unwrap(), auth.clone()).unwrap()
        };
        let head = request("HEAD", None);
        let tag = head.headers()["ETag"].to_str().unwrap();
        assert_eq!(
            tag,
            media_etag(&File::open(&path).unwrap().metadata().unwrap()).unwrap()
        );
        let part = request("GET", Some(tag));
        assert_eq!(part.status(), 206);
        assert_eq!(part.headers()["ETag"], tag);
        assert_eq!(part.body(), b"ir");
        assert_eq!(request("GET", Some(&format!("W/{tag}"))).status(), 412);
        let original = fs::metadata(&path).unwrap().modified().unwrap();
        fs::write(&path, b"other").unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(original + Duration::from_secs(2))
            .unwrap();
        assert_eq!(request("GET", Some(tag)).status(), 412);
        assert_eq!(request("HEAD", Some(tag)).status(), 412);
        fs::write(&path, b"longer").unwrap();
        let mismatch = request("GET", Some(tag));
        assert_eq!(mismatch.status(), 412);
        assert!(mismatch.body().is_empty());
        assert_ne!(mismatch.headers()["ETag"], tag);
    }

    #[test]
    fn late_root_commits_survive_timeout_and_drop_but_other_replies_are_ignored() {
        tauri::async_runtime::block_on(async {
            let (connection, messages, cancellations) = Connection::new(1, 21);
            let media = Mutex::new(MediaScope::default());
            let (input, output) = tokio::io::duplex(1024);
            let mut lines = BufReader::new(output).lines();
            let exercise = async {
                for (id, method) in [(21, "set-root"), (22, "choose-root"), (23, "preview")] {
                    let mut request = Box::pin(connection.request(method, json!([])));
                    let line = tokio::select! {
                        _ = &mut request => panic!("Unexpected reply"),
                        line = lines.next_line() => line.unwrap().unwrap(),
                    };
                    let message: Value = serde_json::from_str(&line).unwrap();
                    assert_eq!(message, json!({"id": id, "method": method, "args": []}));
                    assert_eq!(
                        lock_or_recover(&connection.root_changes).contains(&id),
                        id != 23
                    );
                    if id == 21 {
                        assert_eq!(
                            timed_request(Duration::from_millis(2), request)
                                .await
                                .unwrap_err(),
                            REQUEST_TIMEOUT
                        );
                    } else {
                        drop(request);
                    }
                    let line = lines.next_line().await.unwrap().unwrap();
                    assert_eq!(
                        serde_json::from_str::<Value>(&line).unwrap(),
                        json!({"type": "cancel-request", "id": id})
                    );
                    assert!(lock_or_recover(&connection.pending).is_empty());
                    let reply = json!({"ok":true,"value":{"path":format!("root-{id}")}});
                    connection.finish_reply(id, reply, &media);
                    assert!(lock_or_recover(&connection.root_changes).is_empty());
                    connection.finish_reply(
                        id,
                        json!({"ok":true,"value":{"path":"duplicate"}}),
                        &media,
                    );
                    let scope = lock_or_recover(&media);
                    assert_eq!(
                        scope.active_root.as_deref(),
                        Some(if id == 21 { "root-21" } else { "root-22" })
                    );
                    assert_eq!(scope.generation, if id == 21 { 1 } else { 2 });
                }
            };
            tokio::select! {
                result = connection.write_messages(input, messages, cancellations) => panic!("Writer stopped: {result:?}"),
                result = tokio::time::timeout(Duration::from_secs(5), exercise) => result.unwrap(),
            }
        });
    }

    #[test]
    fn unanswered_root_changes_are_bounded_per_connection() {
        tauri::async_runtime::block_on(async {
            let (connection, messages, cancellations) = Connection::new(1, 129);
            lock_or_recover(&connection.root_changes).extend(1..=128);
            tokio::select! {
                result = connection.write_messages(tokio::io::sink(), messages, cancellations) =>
                    assert_eq!(result.unwrap_err(), "Too many unacknowledged root changes"),
                _ = connection.request("choose-root", json!([])) => panic!("Unexpected reply"),
            }
            assert_eq!(lock_or_recover(&connection.root_changes).len(), 128);
            connection.disconnect();
            assert!(lock_or_recover(&connection.root_changes).is_empty());
        });
    }

    #[test]
    fn cancellation_precedes_saturated_outbox() {
        tauri::async_runtime::block_on(async {
            let (connection, messages, cancellations) = Connection::new(1, 1);
            connection.outbox.try_send(json!({"nativeId": 1})).unwrap();
            connection.cancels.try_send(7).unwrap();
            let (input, output) = tokio::io::duplex(1024);
            let mut lines = BufReader::new(output).lines();
            let check = async {
                for expected in [
                    json!({"type":"cancel-request","id":7}),
                    json!({"nativeId":1}),
                ] {
                    let line = lines.next_line().await.unwrap().unwrap();
                    assert_eq!(serde_json::from_str::<Value>(&line).unwrap(), expected);
                }
            };
            tokio::select! {
                _ = connection.write_messages(input, messages, cancellations) => panic!("Writer stopped"),
                result = tokio::time::timeout(Duration::from_secs(5), check) => result.unwrap(),
            }
        });
    }

    #[test]
    fn dropped_render_releases_payload_and_reply() {
        let jobs = Mutex::new(HashMap::new());
        let (reply, mut rx) = oneshot::channel();
        let guard = RenderGuard {
            jobs: &jobs,
            label: "render-1".into(),
            window: None,
        };
        lock_or_recover(&jobs).insert(
            guard.label.clone(),
            RenderJob {
                payload: Some(json!({})),
                reply,
            },
        );
        drop(guard);
        assert!(lock_or_recover(&jobs).is_empty());
        assert!(matches!(
            rx.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        ));
    }

    #[test]
    fn media_cache_evicts_oldest_and_expires_at_ttl() {
        let mut scope = MediaScope::default();
        let start = Instant::now();
        let auth = MediaAuth {
            path: "test.pdf".into(),
            mime: "application/pdf".into(),
            size: 1,
        };
        for i in 0..=MEDIA_CACHE_LIMIT {
            scope.remember(
                i.to_string().into(),
                auth.clone(),
                start + Duration::from_millis(i as u64),
            );
        }
        assert_eq!(scope.cache.len(), MEDIA_CACHE_LIMIT);
        assert!(!scope.cache.contains_key(Path::new("0")));
        assert!(scope.cache.contains_key(Path::new("128")));
        scope.remember(
            "next".into(),
            auth,
            start + Duration::from_millis(128) + MEDIA_TTL,
        );
        assert_eq!(scope.cache.len(), 1);
    }

    #[test]
    fn request_timeout_removes_waiter_and_closed_pipe_reports_unavailable() {
        tauri::async_runtime::block_on(async {
            let (connection, receiver, _cancellations) = Connection::new(1, 1);
            let request = || connection.request("list", json!([]));
            assert_eq!(
                timed_request(Duration::from_millis(2), request())
                    .await
                    .unwrap_err(),
                "REQUEST_TIMEOUT: Request timed out"
            );
            assert!(lock_or_recover(&connection.pending).is_empty());
            drop(receiver);
            assert_eq!(
                request().await.unwrap_err(),
                "SERVICE_UNAVAILABLE: Preview service unavailable"
            );
            assert!(lock_or_recover(&connection.pending).is_empty());
        });
    }

    #[test]
    fn exhausted_supervisor_rearms_once_with_fresh_retry_budget() {
        let mut supervisor = Supervisor::default();
        let now = Instant::now();
        for _ in 0..5 {
            assert!(supervisor.next_retry(now).is_some());
            assert!(!supervisor.rearm());
        }
        assert!(supervisor.next_retry(now).is_none());
        assert!(supervisor.rearm());
        assert!(!supervisor.rearm());
        assert_eq!(supervisor.next_retry(now), Some(Duration::from_millis(200)));
    }

    #[test]
    fn plain_get_and_head_reuse_authorization_until_root_change() {
        let fixture = Fixture::new();
        let root = dunce::canonicalize(&fixture.0).unwrap();
        let path = root.join("clip.mp4");
        fs::write(&path, b"media").unwrap();
        let mut url = tauri::Url::parse("http://avmedia.localhost/file").unwrap();
        url.query_pairs_mut()
            .append_pair("path", path.to_str().unwrap());
        let request = |method: &str| {
            http::Request::builder()
                .method(method)
                .uri(url.as_str())
                .body(vec![])
                .unwrap()
        };
        tauri::async_runtime::block_on(async {
            let (connection, mut messages, _cancellations) = Connection::new(1, 1);
            let connection = Arc::new(connection);
            let backend = Arc::new(Backend {
                native: Arc::new(NativeFiles::new("ko-KR")),
                current: Mutex::new(Some(connection.clone())),
                first_attempt: watch::channel(true).1,
                stopping: false.into(),
                stop_signal: Default::default(),
                init_config: Value::Null,
                media: Mutex::default(),
                supervisor: Mutex::default(),
                service: PathBuf::new(),
                logs: PathBuf::new(),
                renders: Mutex::default(),
                sequence: 1.into(),
                render_slot: tokio::sync::Semaphore::new(1),
            });
            lock_or_recover(&backend.media).set_root(Some(root.to_string_lossy().into_owned()));
            let mut authorize = async || {
                let message = tokio::time::timeout(Duration::from_secs(3), messages.recv())
                    .await
                    .unwrap()
                    .unwrap();
                assert_eq!(message["method"], "authorize-media");
                lock_or_recover(&connection.pending)
                    .remove(&message["id"].as_u64().unwrap())
                    .unwrap()
                    .send(Ok(
                        json!({"ok":true,"value":{"path":path,"mime":"video/mp4","size":fs::metadata(&path).unwrap().len()}}),
                    ))
                    .unwrap();
            };
            let (head, ()) = tokio::join!(
                media_response(backend.clone(), request("HEAD")),
                authorize()
            );
            assert_eq!(head.status(), 200);
            fs::write(&path, b"longer media").unwrap();
            let mut conditional = request("GET");
            conditional
                .headers_mut()
                .insert("If-Match", head.headers()["ETag"].clone());
            let (changed, ()) =
                tokio::join!(media_response(backend.clone(), conditional), authorize());
            assert_eq!(changed.status(), 412);
            assert_eq!(
                media_response(backend.clone(), request("HEAD"))
                    .await
                    .headers()["Content-Length"],
                "12"
            );
            fs::write(&path, b"shorter").unwrap();
            let (head, ()) = tokio::join!(
                media_response(backend.clone(), request("HEAD")),
                authorize()
            );
            assert_eq!(head.headers()["Content-Length"], "7");
            fs::write(&path, b"media").unwrap();
            let (get, ()) =
                tokio::join!(media_response(backend.clone(), request("GET")), authorize());
            assert_eq!(get.body(), b"media");
            {
                let mut scope = lock_or_recover(&backend.media);
                let generation = scope.generation;
                let issued = scope.cache[&path].0;
                scope.forget_stale(&path, generation, issued - Duration::from_millis(1));
                scope.forget_stale(&path, generation - 1, issued);
                assert!(scope.cache.contains_key(&path));
            }
            lock_or_recover(&backend.current).take();
            let plain = media_response(backend.clone(), request("GET")).await;
            assert_eq!(plain.status(), 200);
            assert_eq!(plain.body(), b"media");
            assert_eq!(
                media_response(backend.clone(), request("HEAD"))
                    .await
                    .status(),
                200
            );
            lock_or_recover(&backend.media).set_root(None);
            assert_eq!(media_response(backend, request("GET")).await.status(), 503);
        });
    }

    #[test]
    fn missing_documents_falls_back_to_home_then_temp() {
        let home = Fixture::new();
        assert_eq!(
            documents_path(Some(home.0.join("Documents")), || panic!(
                "Unexpected home lookup"
            )),
            home.0.join("Documents")
        );
        assert_eq!(documents_path(None, || Some(home.0.clone())), home.0);
        assert_eq!(documents_path(None, || None), std::env::temp_dir());
    }

    #[test]
    fn media_scope_invalidates_cached_paths_on_root_change_and_restart() {
        let fixture = Fixture::new();
        let root = dunce::canonicalize(&fixture.0).unwrap();
        let media = MediaAuth {
            path: root.join("view.pdf"),
            mime: "application/pdf".into(),
            size: 4,
        };
        let mut scope = MediaScope::default();
        scope.set_root(Some(root.to_string_lossy().into_owned()));
        assert!(scope.permits(&media.path));
        assert!(!scope.permits(&root.with_extension("sibling").join("view.pdf")));
        let generation = scope.generation;
        scope
            .cache
            .insert("view.pdf".into(), (Instant::now(), media.clone()));
        scope.invalidate();
        assert_ne!(scope.generation, generation);
        assert!(scope.cache.is_empty());
        assert!(scope.permits(&media.path));
        scope
            .cache
            .insert("view.pdf".into(), (Instant::now(), media.clone()));
        scope.set_root(None);
        assert!(scope.cache.is_empty());
        assert!(!scope.permits(&media.path));
    }

    #[test]
    fn missing_restored_root_is_logged_and_initialization_succeeds() {
        let fixture = Fixture::new();
        tauri::async_runtime::block_on(async {
            let (connection, mut messages, _cancellations) = Connection::new(1, 1);
            let media = Mutex::new(MediaScope::default());
            lock_or_recover(&media).set_root(Some("missing-drive".into()));
            let sidecar = async {
                for (method, response) in [
                    ("__init", json!({"ok": true})),
                    (
                        "set-root",
                        json!({"ok": false, "error": "Directory unavailable"}),
                    ),
                ] {
                    let message = messages.recv().await.unwrap();
                    assert_eq!(message["method"], method);
                    let reply = lock_or_recover(&connection.pending)
                        .remove(&message["id"].as_u64().unwrap())
                        .unwrap();
                    reply.send(Ok(response)).unwrap();
                }
            };
            let (result, ()) = tokio::join!(
                initialize(&connection, &Value::Null, &media, &fixture.0),
                sidecar
            );
            assert!(result.is_ok());
            assert!(lock_or_recover(&media).active_root.is_none());
            assert!(fs::read_to_string(fixture.0.join("sidecar.log"))
                .unwrap()
                .contains("Directory unavailable"));
        });
    }

    #[test]
    fn local_origins_require_application_scheme_and_host() {
        for url in [
            "http://tauri.localhost/src/ui/index.html",
            "tauri://localhost/src/swf/index.html",
        ] {
            assert!(local_url(&tauri::Url::parse(url).unwrap()));
        }
        for url in [
            "https://tauri.localhost",
            "http://tauri.localhost:4567",
            "tauri://example.com",
            "http://localhost",
            "http://example.com/tauri.localhost",
        ] {
            assert!(!local_url(&tauri::Url::parse(url).unwrap()));
        }
    }

    #[test]
    fn render_commands_require_renderer_label_and_local_origin() {
        let url = tauri::Url::parse("http://tauri.localhost/src/swf/index.html").unwrap();
        assert!(render_origin("render-21", &url));
        assert!(!render_origin("main", &url));
        assert!(!render_origin("render", &url));
        assert!(!render_origin(
            "render-21",
            &tauri::Url::parse("https://example.com").unwrap()
        ));
    }

    #[test]
    fn cli_root_prefers_explicit_then_first_positional_path() {
        let args = |values: &[&str]| cli_root(values.iter().map(|value| value.to_string()));
        assert_eq!(
            args(&["--flag", "first", "--root=named"]),
            Some("named".into())
        );
        assert_eq!(
            args(&["--flag", "\"two words\"", "other"]),
            Some(
                std::path::absolute("two words")
                    .unwrap()
                    .to_string_lossy()
                    .into_owned()
            )
        );
        assert_eq!(args(&["--verbose", "--root="]), None);
    }

    #[cfg(windows)]
    #[test]
    fn mapped_root_handles_compare_unicode_case_and_reject_other_files() {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_BACKUP_SEMANTICS;
        let fixture = Fixture::new();
        let path = fixture.0.join("Résumé.Pdf");
        let file = File::create(&path).unwrap();
        let volume = fs::OpenOptions::new()
            .access_mode(0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(&fixture.0)
            .unwrap();
        assert!(is_authorized_handle(&file, &fixture.0.join("résumé.pdf")));
        assert!(matches_volume_path(&file, &volume, Path::new("RÉSUMÉ.PDF")));
        assert!(!matches_volume_path(&file, &volume, Path::new("other.pdf")));
        assert!(!is_authorized_handle(&file, &fixture.0.join("other.pdf")));
    }

    #[test]
    fn restart_delays_expire_on_a_rolling_minute() {
        let start = Instant::now();
        let mut history = VecDeque::new();
        for (attempt, ms) in [200, 500, 1000, 2000, 4000].into_iter().enumerate() {
            assert_eq!(
                restart_delay(&mut history, start + Duration::from_secs(attempt as u64)),
                Some(Duration::from_millis(ms))
            );
        }
        assert_eq!(
            restart_delay(&mut history, start + Duration::from_secs(59)),
            None
        );
        assert_eq!(
            restart_delay(&mut history, start + Duration::from_secs(60)),
            Some(Duration::from_secs(4))
        );
        assert_eq!(
            restart_delay(&mut history, start + Duration::from_secs(121)),
            Some(Duration::from_millis(200))
        );
    }

    #[test]
    fn stderr_rotation_keeps_latest_bytes_and_one_backup() {
        let dir = Fixture::new();
        let mut data = vec![1; LOG_LIMIT as usize];
        data.extend(vec![2; LOG_LIMIT as usize]);
        data.extend([3; 10]);
        tauri::async_runtime::block_on(write_log(data.as_slice(), &dir.0)).unwrap();
        assert_eq!(fs::read(dir.0.join("sidecar.log")).unwrap(), vec![3; 10]);
        assert_eq!(
            fs::read(dir.0.join("sidecar.log.1")).unwrap(),
            vec![2; LOG_LIMIT as usize]
        );
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 2);
    }

    #[test]
    fn list_progress_notifications_dispatch_inline_without_touching_outbox() {
        let (connection, mut messages, _cancellations) = Connection::new(1, 1);
        let media = Mutex::new(MediaScope::default());
        // Fill the outbox completely to prove fire-and-forget notifications never need outbox capacity.
        connection.outbox.try_send(json!({"busy": true})).unwrap();
        let (reply_tx, mut reply_rx) = oneshot::channel();
        lock_or_recover(&connection.pending).insert(7, reply_tx);
        let mut events = Vec::new();
        for mut message in [
            json!({
                "notify": "list-progress",
                "args": {
                    "listId": 9,
                    "path": "G:\\projects",
                    "items": [{"name": "a.png"}],
                    "totalCount": 1,
                    "scannedDirs": 1,
                    "recursive": true,
                    "unsupportedOnly": false,
                    "maxFiles": 2000,
                    "done": false
                }
            }),
            json!({"notify": "unknown-event", "args": {"ignored": true}}),
            json!({"id": 7, "value": {"ok": true, "value": {"items": []}}}),
        ] {
            let handled =
                handle_reply_or_notify(&mut message, &connection, &media, |event, payload| {
                    assert!(
                        reply_rx.try_recv().is_err(),
                        "progress chunk must emit before final list reply"
                    );
                    events.push((event, payload));
                });
            if message["notify"] == "unknown-event" {
                assert!(!handled);
            } else {
                assert!(handled);
            }
        }
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].0, "viewer-list-progress");
        assert_eq!(events[0].1["listId"], 9);
        assert_eq!(events[0].1["recursive"], true);
        assert_eq!(events[0].1["totalCount"], 1);
        assert_eq!(
            reply_rx.try_recv().unwrap().unwrap(),
            json!({"ok": true, "value": {"items": []}})
        );
        assert_eq!(messages.try_recv().unwrap(), json!({"busy": true}));
        assert!(messages.try_recv().is_err());
    }

    #[test]
    fn test_mode_prefers_secondary_monitor_and_centers_inside_work_area() {
        let test_dir = std::ffi::OsStr::new("C:\\tmp\\viewer-test");
        assert!(!prefer_secondary_test_monitor(None, None));
        assert!(!prefer_secondary_test_monitor(None, Some("secondary")));
        assert!(prefer_secondary_test_monitor(Some(test_dir), None));
        assert!(prefer_secondary_test_monitor(
            Some(test_dir),
            Some("secondary")
        ));
        assert!(!prefer_secondary_test_monitor(
            Some(test_dir),
            Some("PRIMARY")
        ));

        let primary = MonitorBounds {
            name: Some(r"\\.\DISPLAY1".into()),
            x: 0,
            y: 0,
            width: 2560,
            height: 1440,
            work_x: 0,
            work_y: 0,
            work_width: 2560,
            work_height: 1392,
        };
        let secondary_left = MonitorBounds {
            name: Some(r"\\.\DISPLAY2".into()),
            x: -1920,
            y: 0,
            width: 1920,
            height: 1080,
            work_x: -1920,
            work_y: 0,
            work_width: 1920,
            work_height: 1032,
        };
        assert_eq!(
            pick_secondary_monitor(std::slice::from_ref(&primary), Some(&primary)),
            None
        );
        let picked =
            pick_secondary_monitor(&[primary.clone(), secondary_left.clone()], Some(&primary))
                .unwrap();
        assert_eq!(picked, secondary_left);
        assert_eq!(picked.centered_position(1440, 930), (-1680, 51));
        // Oversized window clamps safely to the secondary work area origin without underflow.
        assert_eq!(picked.centered_position(2500, 1500), (-1920, 0));
    }

    struct Harness {
        tree: fs_scan::tests::TempTree,
        backend: Arc<Backend>,
        connection: Arc<Connection>,
        messages: mpsc::Receiver<Value>,
        events: Arc<Mutex<Vec<(&'static str, Value)>>>,
        _cancellations: mpsc::Receiver<u64>,
    }
    impl Harness {
        fn new() -> Self {
            let (connection, messages, _cancellations) = Connection::new(4, 1);
            let connection = Arc::new(connection);
            let native = Arc::new(NativeFiles::new("ko-KR"));
            let files = native.clone();
            let backend = Arc::new(Backend {
                native,
                current: Mutex::new(Some(connection.clone())),
                first_attempt: watch::channel(true).1,
                stopping: false.into(),
                stop_signal: Default::default(),
                init_config: Value::Null,
                media: Mutex::new(MediaScope {
                    on_root_change: Some(Box::new(move || files.root_changed())),
                    ..Default::default()
                }),
                supervisor: Mutex::default(),
                service: PathBuf::new(),
                logs: PathBuf::new(),
                renders: Mutex::default(),
                sequence: 1.into(),
                render_slot: tokio::sync::Semaphore::new(1),
            });
            let harness = Self {
                tree: fs_scan::tests::TempTree::new(),
                backend,
                connection,
                messages,
                events: Arc::default(),
                _cancellations,
            };
            harness.open_root();
            harness
        }

        fn root(&self) -> String {
            self.tree.root.to_string_lossy().into_owned()
        }
        fn path(&self, name: &str) -> String {
            self.tree.root.join(name).to_string_lossy().into_owned()
        }
        fn open_root(&self) {
            lock_or_recover(&self.backend.media).set_root(Some(self.root()));
        }
        fn call(
            &self,
            method: &'static str,
            args: Value,
        ) -> impl std::future::Future<Output = Result<Value, String>> {
            let (backend, events) = (self.backend.clone(), self.events.clone());
            let emit: Emit = Arc::new(move |event, payload| {
                lock_or_recover(&events).push((event, payload));
            });
            async move { backend.dispatch(method, args, emit).await }
        }
        /// Answers the next sidecar request with `value` while `call` runs.
        async fn relay(&mut self, method: &'static str, args: Value, value: Value) -> Value {
            let call = self.call(method, args.clone());
            let connection = self.connection.clone();
            let messages = &mut self.messages;
            let answer = async {
                let message = messages.recv().await.unwrap();
                assert_eq!(message["method"], method);
                assert_eq!(message["args"], args);
                let reply = lock_or_recover(&connection.pending)
                    .remove(&message["id"].as_u64().unwrap())
                    .unwrap();
                reply.send(Ok(json!({"ok": true, "value": value}))).unwrap();
            };
            tokio::time::timeout(Duration::from_secs(10), async {
                tokio::join!(call, answer).0.unwrap()
            })
            .await
            .unwrap()
        }
    }

    #[test]
    fn lists_run_natively_and_only_a_scope_switch_cancels_sidecar_previews() {
        tauri::async_runtime::block_on(async {
            let mut app = Harness::new();
            app.tree.file("sub/inner.png", b"1");
            for i in 0..40 {
                app.tree.file(&format!("{i}.png"), b"1");
            }
            let root = app.root();
            let options = json!({"stream": true, "listId": 3});
            let reply = app.call("list", json!([root, options])).await.unwrap();
            assert_eq!(reply["ok"], true);
            assert_eq!(reply["value"]["path"], json!(root));
            assert_eq!(reply["value"]["items"].as_array().unwrap().len(), 41);
            {
                let events = lock_or_recover(&app.events);
                assert!(events.iter().all(|(event, chunk)| {
                    *event == "viewer-list-progress" && chunk["listId"] == 3
                }));
                assert_eq!(events[0].1["items"].as_array().unwrap().len(), 16);
            }
            let native = app.backend.native.clone();
            let watches = |path: &str, recursive| {
                lock_or_recover(&native.watcher)
                    .as_ref()
                    .is_some_and(|watcher| watcher.covers(Path::new(path), recursive))
            };
            assert!(watches(&root, false));
            assert!(lock_or_recover(&native.list).scan.is_none());
            // Refreshing the folder and expanding the tree keep queued previews.
            app.call("list", json!([root, options])).await.unwrap();
            app.call("list", json!([app.path("sub"), true]))
                .await
                .unwrap();
            assert!(app.messages.try_recv().is_err());
            assert!(watches(&root, false));
            let cancel = json!({"method": "cancel-list", "args": []});
            for (folder, options, recursive) in [
                ("sub", json!({}), false),
                ("sub", json!({"recursive": true}), true),
                (
                    "sub",
                    json!({"recursive": true, "unsupportedOnly": true}),
                    true,
                ),
            ] {
                let folder = app.path(folder);
                app.call("list", json!([folder, options])).await.unwrap();
                assert_eq!(app.messages.try_recv().unwrap(), cancel, "{options}");
                assert!(app.messages.try_recv().is_err());
                assert!(watches(&folder, recursive));
            }
            let denied = app.call("list", json!(["C:\\Windows"])).await.unwrap();
            assert_eq!(
                denied,
                json!({"ok": false, "error": "지정한 기준 폴더 안의 경로만 열 수 있습니다."})
            );
            assert_eq!(app.messages.try_recv().unwrap(), cancel);
            // The previous folder stays watched after a failed listing.
            assert!(watches(&app.path("sub"), true));
        });
    }

    #[test]
    fn a_new_list_cancel_list_and_root_change_each_cancel_the_active_scan() {
        let app = Harness::new();
        let native = &app.backend.native;
        let parse = |value: Value| ListOptions::parse(Some(&value));
        let input = json!(app.root());
        let epoch = || native.epoch.load(Ordering::Acquire);
        let canceled = |token: &ScanToken| matches!(token.check(), Err(ScanError::Canceled));
        let main = parse(json!({"listId": 1}));

        let (first, _) = native.begin_list(&input, &main, epoch());
        // Tree listings run beside the scan unless they belong to a newer one.
        for same in [json!(true), json!({"directoriesOnly": true, "listId": 1})] {
            native.begin_list(&input, &parse(same), epoch());
            assert!(first.check().is_ok());
        }
        native.begin_list(
            &input,
            &parse(json!({"directoriesOnly": true, "listId": 2})),
            epoch(),
        );
        assert!(canceled(&first));

        let (second, _) = native.begin_list(&input, &main, epoch());
        let (third, _) = native.begin_list(&input, &main, epoch());
        assert!(canceled(&second) && third.check().is_ok());
        native.cancel_scan();
        assert!(canceled(&third));

        let (fourth, _) = native.begin_list(&input, &main, epoch());
        let (tree, _) = native.begin_list(&input, &parse(json!(true)), epoch());
        app.open_root();
        assert!(canceled(&fourth));
        assert!(matches!(tree.check(), Err(ScanError::OutsideLink)));
        // The first listing of a root has no earlier previews to cancel.
        assert!(
            !native
                .begin_list(&input, &parse(json!({"recursive": true})), epoch())
                .1
        );
    }

    #[test]
    fn lists_without_a_root_and_cancel_list_reach_the_sidecar() {
        tauri::async_runtime::block_on(async {
            let mut app = Harness::new();
            lock_or_recover(&app.backend.media).set_root(None);
            let reply = app
                .relay("list", json!(["C:\\a", {}]), json!("sidecar"))
                .await;
            assert_eq!(reply["value"], "sidecar");
            app.relay("cancel-list", json!([]), Value::Null).await;
        });
    }

    #[test]
    fn committed_roots_reset_native_state_but_a_sidecar_restart_does_not() {
        tauri::async_runtime::block_on(async {
            let app = Harness::new();
            let native = &app.backend.native;
            let token = lock_or_recover(&native.thumbs)
                .insert("c:\\a.png", "image/png", vec![1])
                .unwrap();
            app.call("list", json!([app.root(), {}])).await.unwrap();
            let commit = |id| {
                lock_or_recover(&app.connection.root_changes).insert(id);
                let reply = json!({"ok": true, "value": {"path": app.root()}});
                app.connection.finish_reply(id, reply, &app.backend.media);
            };
            lock_or_recover(&app.backend.media).restoring = true;
            commit(71);
            lock_or_recover(&app.backend.media).restoring = false;
            assert!(lock_or_recover(&native.thumbs).get(&token).is_some());
            assert!(lock_or_recover(&native.watcher).is_some());
            // No waiter exists for this ID, as after a timed-out `set-root`.
            commit(72);
            assert!(lock_or_recover(&native.thumbs).get(&token).is_none());
            assert!(lock_or_recover(&native.watcher).is_none());
            assert!(lock_or_recover(&native.list).last_scope.is_none());
        });
    }

    #[test]
    fn image_previews_are_served_by_token_until_their_scope_is_cleared() {
        tauri::async_runtime::block_on(async {
            let mut app = Harness::new();
            let file = app.path("사진.PNG");
            let image = json!({"kind": "image", "dataUrl": "data:image/png;base64,AAEC"});
            let args = json!([file, {"thumbnail": true}]);
            let fetch = |app: &Harness, url: &str, method: &str| {
                let request = http::Request::builder().method(method).uri(url);
                thumb_response(
                    &app.backend.native.thumbs,
                    &request.body(Vec::new()).unwrap(),
                )
            };
            let url = |reply: &Value| {
                assert_eq!(reply["value"]["dataUrl"], Value::Null);
                reply["value"]["thumbUrl"].as_str().unwrap().to_owned()
            };
            let first = url(&app.relay("preview", args.clone(), image.clone()).await);
            let response = fetch(&app, &first, "GET");
            assert_eq!(response.status(), 200);
            assert_eq!(response.headers()["Content-Type"], "image/png");
            assert_eq!(response.headers()["Content-Length"], "3");
            assert_eq!(response.body(), &[0, 1, 2]);
            assert!(fetch(&app, &first, "HEAD").body().is_empty());
            assert_eq!(fetch(&app, &first, "POST").status(), 400);
            for wrong in [
                "http://avthumb.localhost/t/none",
                "http://avthumb.localhost/",
            ] {
                assert_eq!(fetch(&app, wrong, "GET").status(), 404);
            }
            let entry = app
                .relay("archive-entry", json!([file, 2]), image.clone())
                .await;
            assert_eq!(url(&entry), first);
            // Exports keep the original data URL.
            let export = app
                .relay("prepare-image-export", json!([file]), image.clone())
                .await;
            assert_eq!(export["value"], image);

            // A background refresh keeps previews that the renderer still shows.
            let folder = app.root();
            let scope = json!([{"folder": folder, "recursive": false, "preserveUnchanged": true}]);
            app.relay("clear-cache", scope, Value::Null).await;
            assert_eq!(fetch(&app, &first, "GET").status(), 200);
            let selected =
                json!([{"folder": folder, "preserveUnchanged": true, "selectedPath": file}]);
            app.relay("clear-cache", selected, Value::Null).await;
            assert_eq!(fetch(&app, &first, "GET").status(), 404);

            for clear in [json!([{"folder": folder}]), json!([]), json!([null])] {
                let stored = url(&app.relay("preview", args.clone(), image.clone()).await);
                app.relay("clear-cache", clear, Value::Null).await;
                assert_eq!(fetch(&app, &stored, "GET").status(), 404);
            }
            let old = url(&app.relay("preview", args.clone(), image.clone()).await);
            let new = json!({"kind": "image", "dataUrl": "data:image/webp;base64,AAED"});
            let new = url(&app.relay("regenerate-preview", json!([file]), new).await);
            assert_eq!(fetch(&app, &old, "GET").status(), 404);
            assert_eq!(fetch(&app, &new, "GET").status(), 200);

            // A reply that outlives its root is passed through and not stored.
            let late = app.call("preview", args);
            let (media, connection) = (app.backend.clone(), app.connection.clone());
            let root = app.root();
            let change_root = async {
                let message = app.messages.recv().await.unwrap();
                lock_or_recover(&media.media).set_root(Some(root));
                let reply = json!({"ok": true, "value": image.clone()});
                connection.finish_reply(message["id"].as_u64().unwrap(), reply, &media.media);
            };
            let (reply, ()) = tokio::join!(late, change_root);
            assert_eq!(reply.unwrap()["value"], image);
        });
    }

    #[test]
    fn native_errors_follow_the_language_reported_by_the_sidecar() {
        tauri::async_runtime::block_on(async {
            let mut app = Harness::new();
            for (method, language, error) in [
                (
                    "initial",
                    "en",
                    "Only paths inside the selected root folder can be opened.",
                ),
                (
                    "set-language",
                    "ja",
                    "指定したルートフォルダー内のパスのみ開けます。",
                ),
            ] {
                let value = json!({"language": language, "systemLocale": "ko-KR"});
                app.relay(method, json!([]), value).await;
                let reply = app.call("list", json!(["C:\\Windows"])).await.unwrap();
                assert_eq!(reply["error"], error);
            }
        });
    }

    #[test]
    fn shell_thumbnails_are_limited_to_files_inside_the_root() {
        let app = Harness::new();
        let outside = fs_scan::tests::TempTree::new();
        // Explorer can render this one, so only authorization rejects it.
        let icon = Path::new(env!("CARGO_MANIFEST_DIR")).join("installer/header.bmp");
        let secret = outside.file("secret.bmp", &fs::read(&icon).unwrap());
        let inside = app.tree.file("inside.bmp", &fs::read(&icon).unwrap());
        fs_scan::tests::junction(&outside.root, &app.tree.root.join("link"));
        let read = |path: &str| shell_thumbnail(&app.root(), path);
        assert!(read(&inside.to_string_lossy())
            .unwrap()
            .starts_with(b"\x89PNG"));
        assert!(shell_thumb::render_shell_thumbnail(&secret).is_some());
        assert!(read(&secret.to_string_lossy()).is_none());
        assert!(read(&app.path("link\\secret.bmp")).is_none());
        assert!(read(&app.root()).is_none());
    }
}
