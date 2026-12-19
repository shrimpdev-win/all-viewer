//! Folder change notifications with the sidecar watcher's debounce timing.

use crate::{fs_scan, is_authorized_handle};
use std::{
    fs::File,
    io,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT},
    Storage::FileSystem::{
        ReadDirectoryChangesW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OVERLAPPED,
        FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME,
        FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE,
    },
    System::{
        Threading::{CreateEventW, ResetEvent, SetEvent, WaitForMultipleObjects, INFINITE},
        IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED},
    },
};

const QUIET: Duration = Duration::from_millis(175);
const LONGEST: Duration = Duration::from_millis(750);
const SPACING: Duration = Duration::from_millis(500);
// SMB rejects notification buffers larger than 64 KiB.
const BUFFER_BYTES: usize = 64 * 1024;
const CHANGES: u32 = FILE_NOTIFY_CHANGE_FILE_NAME
    | FILE_NOTIFY_CHANGE_DIR_NAME
    | FILE_NOTIFY_CHANGE_SIZE
    | FILE_NOTIFY_CHANGE_LAST_WRITE;

/// Coalesces bursts, but keeps reporting sustained writes without starving the
/// last change.
#[derive(Default)]
struct Debounce {
    first: Option<Instant>,
    due: Option<Instant>,
    last_sent: Option<Instant>,
}
impl Debounce {
    fn change(&mut self, now: Instant) {
        let first = *self.first.get_or_insert(now);
        let due = (now + QUIET).min(first + LONGEST);
        self.due = Some(match self.last_sent {
            Some(sent) => due.max(sent + SPACING),
            None => due,
        });
    }
    fn take_due(&mut self, now: Instant) -> bool {
        if self.due.is_none_or(|due| due > now) {
            return false;
        }
        self.first = None;
        self.due = None;
        self.last_sent = Some(now);
        true
    }
    fn wait_ms(&self, now: Instant) -> u32 {
        self.due.map_or(INFINITE, |due| {
            // Round up so the wait never spins just short of the deadline.
            due.saturating_duration_since(now).as_millis() as u32 + 1
        })
    }
}

struct Event(HANDLE);
// Event handles may be signalled and closed from any thread.
unsafe impl Send for Event {}
unsafe impl Sync for Event {}
impl Event {
    fn new() -> io::Result<Self> {
        let handle = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(handle))
    }
}
impl Drop for Event {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

struct Signal {
    event: Event,
    stopped: AtomicBool,
    alive: AtomicBool,
}

pub struct Watcher {
    path: PathBuf,
    recursive: bool,
    signal: Arc<Signal>,
    #[cfg(test)]
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Watcher {
    /// `folder` must be a canonical, authorized directory.
    pub fn start(
        folder: &Path,
        recursive: bool,
        notify: impl Fn(&Path) + Send + 'static,
    ) -> io::Result<Self> {
        let directory = std::fs::OpenOptions::new()
            .access_mode(FILE_LIST_DIRECTORY)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED)
            .open(fs_scan::verbatim(folder))?;
        if !is_authorized_handle(&directory, folder) || !directory.metadata()?.is_dir() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let signal = Arc::new(Signal {
            event: Event::new()?,
            stopped: AtomicBool::new(false),
            alive: AtomicBool::new(true),
        });
        let (path, shared) = (folder.to_path_buf(), signal.clone());
        let changed = Event::new()?;
        let (armed, ready) = mpsc::sync_channel(1);
        let thread = std::thread::Builder::new()
            .name("folder-watcher".into())
            .spawn(move || {
                // A removed folder or disconnected drive ends the watch. The next
                // listing of that folder starts a new one.
                let _ = watch(&directory, recursive, &changed, &shared, armed, || {
                    notify(&path)
                });
                shared.alive.store(false, Ordering::Release);
            })?;
        // Windows records changes only after the first request. The thread has to
        // issue it, because requests end with the thread that made them.
        if ready.recv().is_err() {
            return Err(io::ErrorKind::Unsupported.into());
        }
        #[cfg(not(test))]
        drop(thread);
        Ok(Self {
            path: folder.to_path_buf(),
            recursive,
            signal,
            #[cfg(test)]
            thread: Some(thread),
        })
    }

    pub fn covers(&self, folder: &Path, recursive: bool) -> bool {
        self.recursive == recursive
            && self.path == folder
            && self.signal.alive.load(Ordering::Acquire)
    }
}

impl Drop for Watcher {
    // Only signal. Cancelling I/O on an unreachable share can block, and callers
    // hold locks here.
    fn drop(&mut self) {
        self.signal.stopped.store(true, Ordering::Release);
        unsafe { SetEvent(self.signal.event.0) };
    }
}

fn watch(
    directory: &File,
    recursive: bool,
    changed: &Event,
    signal: &Signal,
    armed: mpsc::SyncSender<()>,
    notify: impl Fn(),
) -> io::Result<()> {
    let handle = directory.as_raw_handle() as HANDLE;
    let mut buffer = vec![0u32; BUFFER_BYTES / 4];
    let mut debounce = Debounce::default();
    loop {
        let mut overlapped = OVERLAPPED {
            hEvent: changed.0,
            ..Default::default()
        };
        let started = unsafe {
            ResetEvent(changed.0);
            ReadDirectoryChangesW(
                handle,
                buffer.as_mut_ptr().cast(),
                BUFFER_BYTES as u32,
                recursive as i32,
                CHANGES,
                std::ptr::null_mut(),
                &mut overlapped,
                None,
            )
        };
        if started == 0 {
            return Err(io::Error::last_os_error());
        }
        let _ = armed.try_send(());
        // The kernel owns `buffer` and `overlapped` until this request completes.
        // Every path out of this loop waits for it first.
        let stopping = loop {
            let events = [signal.event.0, changed.0];
            let wait = debounce.wait_ms(Instant::now());
            let woke = unsafe { WaitForMultipleObjects(2, events.as_ptr(), 0, wait) };
            if woke == WAIT_OBJECT_0 + 1 {
                break false;
            }
            if woke != WAIT_TIMEOUT {
                break true;
            }
            if debounce.take_due(Instant::now()) && !signal.stopped.load(Ordering::Acquire) {
                notify();
            }
        };
        let mut transferred = 0;
        let completed = unsafe {
            if stopping {
                CancelIoEx(handle, &overlapped);
            }
            GetOverlappedResult(handle, &overlapped, &mut transferred, 1)
        };
        if stopping {
            return Ok(());
        }
        if completed == 0 {
            return Err(io::Error::last_os_error());
        }
        // An overflowed buffer reports zero bytes, which still means "changed".
        debounce.change(Instant::now());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs_scan::tests::TempTree;
    use std::fs;

    fn start(folder: &Path, recursive: bool) -> (Watcher, mpsc::Receiver<PathBuf>) {
        let (tx, rx) = mpsc::channel();
        let watcher = Watcher::start(folder, recursive, move |path| {
            let _ = tx.send(path.to_path_buf());
        })
        .unwrap();
        (watcher, rx)
    }

    fn stop(mut watcher: Watcher) {
        let thread = watcher.thread.take().unwrap();
        drop(watcher);
        let deadline = Instant::now() + Duration::from_secs(5);
        while !thread.is_finished() {
            assert!(Instant::now() < deadline, "watcher thread did not stop");
            std::thread::sleep(Duration::from_millis(2));
        }
        thread.join().unwrap();
    }

    #[test]
    fn debounce_coalesces_bursts_and_bounds_sustained_changes() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut debounce = Debounce::default();
        assert_eq!(debounce.wait_ms(start), INFINITE);
        debounce.change(at(0));
        debounce.change(at(100));
        assert!(!debounce.take_due(at(274)));
        assert!(debounce.take_due(at(275)));
        assert!(!debounce.take_due(at(2000)));
        // Notifications stay 500 ms apart.
        debounce.change(at(300));
        assert!(!debounce.take_due(at(774)));
        assert!(debounce.take_due(at(775)));
        // Continuous writes cannot postpone a report beyond 750 ms.
        for ms in (2000..2740).step_by(50) {
            debounce.change(at(ms));
            assert!(!debounce.take_due(at(ms)));
        }
        assert!(!debounce.take_due(at(2749)));
        assert!(debounce.take_due(at(2750)));
    }

    #[test]
    fn create_and_modify_are_reported_once_per_burst_and_stop_is_clean() {
        let tree = TempTree::new();
        let (watcher, events) = start(&tree.root, false);
        assert!(watcher.covers(&tree.root, false));
        assert!(!watcher.covers(&tree.root, true));
        for i in 0..5 {
            tree.file(&format!("새 파일 {i}.txt"), b"1");
        }
        let wait = Duration::from_secs(5);
        assert_eq!(events.recv_timeout(wait).unwrap(), tree.root);
        assert!(events.try_recv().is_err());
        fs::write(tree.root.join("새 파일 0.txt"), b"longer").unwrap();
        assert_eq!(events.recv_timeout(wait).unwrap(), tree.root);
        stop(watcher);
        // The channel closes with the thread, so nothing can arrive later.
        assert!(events.iter().next().is_none());
    }

    #[test]
    fn only_recursive_watchers_report_nested_files() {
        let tree = TempTree::new();
        tree.file("sub/old.txt", b"1");
        let (nested, nested_events) = start(&tree.root, true);
        let (sub, sub_events) = start(&tree.root.join("sub"), false);
        tree.file("sub/deeper/new.txt", b"1");
        let wait = Duration::from_secs(5);
        assert_eq!(nested_events.recv_timeout(wait).unwrap(), tree.root);
        assert_eq!(
            sub_events.recv_timeout(wait).unwrap(),
            tree.root.join("sub")
        );
        stop(nested);
        stop(sub);
    }

    #[test]
    fn junctions_and_missing_folders_cannot_be_watched() {
        let tree = TempTree::new();
        let outside = TempTree::new();
        let link = tree.root.join("link");
        crate::fs_scan::tests::junction(&outside.root, &link);
        assert!(Watcher::start(&link, false, |_| {}).is_err());
        assert!(Watcher::start(&tree.root.join("missing"), false, |_| {}).is_err());
    }
}
