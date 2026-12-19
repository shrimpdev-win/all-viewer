//! Explorer thumbnails from in-process STA threads. This replaces the hidden
//! PowerShell helper (`src/shell-thumbnail.ps1`) with the same size and flags.

use std::{
    ffi::c_void,
    os::windows::ffi::OsStrExt,
    path::Path,
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc, Mutex,
    },
    time::Duration,
};
use windows_sys::{
    core::{GUID, HRESULT},
    Win32::{
        Foundation::SIZE,
        Graphics::Gdi::{
            CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO,
            BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP,
        },
        System::Com::{
            CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
        },
        UI::Shell::{SHCreateItemFromParsingName, SIIGBF_BIGGERSIZEOK, SIIGBF_THUMBNAILONLY},
    },
};

const EDGE: i32 = 800;
const MAX_PIXELS: usize = 32 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(8);
const IDLE: Duration = Duration::from_secs(30);
// The sidecar decodes three files at a time. Third-party handlers can hang
// forever, so a few abandoned threads are tolerated before giving up.
const MAX_IDLE: usize = 3;
const MAX_THREADS: usize = 8;

type Render = fn(&Path) -> Option<Vec<u8>>;
struct Job {
    path: std::path::PathBuf,
    reply: mpsc::SyncSender<Option<Vec<u8>>>,
}

struct Pool {
    idle: Mutex<Vec<mpsc::Sender<Job>>>,
    threads: AtomicUsize,
    render: Render,
}

static POOL: Pool = Pool::new(read_thumbnail);

/// Returns a PNG, or `None` when Explorer has no thumbnail for the file.
/// Blocks for at most eight seconds. `path` must already be authorized.
pub fn render_shell_thumbnail(path: &Path) -> Option<Vec<u8>> {
    POOL.run(path, TIMEOUT)
}

impl Pool {
    const fn new(render: Render) -> Self {
        Self {
            idle: Mutex::new(Vec::new()),
            threads: AtomicUsize::new(0),
            render,
        }
    }

    fn run(&'static self, path: &Path, timeout: Duration) -> Option<Vec<u8>> {
        let (reply, result) = mpsc::sync_channel(1);
        let mut job = Job {
            path: path.to_path_buf(),
            reply,
        };
        let worker = loop {
            let parked = crate::lock_or_recover(&self.idle).pop();
            let worker = match parked {
                Some(worker) => worker,
                None => self.spawn()?,
            };
            // A parked thread may have just reached its idle limit.
            match worker.send(job) {
                Ok(()) => break worker,
                Err(mpsc::SendError(unsent)) => job = unsent,
            }
        };
        // On timeout the sender is dropped and the thread ends after its handler
        // returns, instead of delaying the next file.
        let png = result.recv_timeout(timeout).ok()?;
        let mut idle = crate::lock_or_recover(&self.idle);
        if idle.len() < MAX_IDLE {
            idle.push(worker);
        }
        png
    }

    fn spawn(&'static self) -> Option<mpsc::Sender<Job>> {
        if self.threads.fetch_add(1, Ordering::AcqRel) >= MAX_THREADS {
            self.threads.fetch_sub(1, Ordering::AcqRel);
            return None;
        }
        let (sender, jobs) = mpsc::channel::<Job>();
        let spawned = std::thread::Builder::new()
            .name("shell-thumbnail".into())
            .spawn(move || {
                let mode = COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE;
                let ready = unsafe { CoInitializeEx(std::ptr::null(), mode as u32) } >= 0;
                while let Ok(job) = jobs.recv_timeout(IDLE) {
                    let png = if ready {
                        (self.render)(&job.path)
                    } else {
                        None
                    };
                    let _ = job.reply.send(png);
                }
                if ready {
                    unsafe { CoUninitialize() };
                }
                self.threads.fetch_sub(1, Ordering::AcqRel);
            });
        if spawned.is_err() {
            self.threads.fetch_sub(1, Ordering::AcqRel);
            return None;
        }
        Some(sender)
    }
}

#[repr(C)]
struct ImageFactory {
    vtable: *const ImageFactoryVtable,
}
// IUnknown followed by IShellItemImageFactory::GetImage.
#[repr(C)]
struct ImageFactoryVtable {
    query_interface: usize,
    add_ref: usize,
    release: unsafe extern "system" fn(*mut ImageFactory) -> u32,
    get_image: unsafe extern "system" fn(*mut ImageFactory, SIZE, i32, *mut HBITMAP) -> HRESULT,
}
const IID_IMAGE_FACTORY: GUID = GUID::from_u128(0xbcc18b79_ba16_442f_80c4_8a59c30c463b);

struct Factory(*mut ImageFactory);
impl Drop for Factory {
    fn drop(&mut self) {
        unsafe { ((*(*self.0).vtable).release)(self.0) };
    }
}
struct Bitmap(HBITMAP);
impl Drop for Bitmap {
    fn drop(&mut self) {
        unsafe { DeleteObject(self.0) };
    }
}

// Requires COM on the calling thread.
fn read_thumbnail(path: &Path) -> Option<Vec<u8>> {
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let bitmap = unsafe {
        let mut item: *mut c_void = std::ptr::null_mut();
        let found = SHCreateItemFromParsingName(
            name.as_ptr(),
            std::ptr::null_mut(),
            &IID_IMAGE_FACTORY,
            &mut item,
        );
        if found < 0 || item.is_null() {
            return None;
        }
        let factory = Factory(item.cast());
        let mut bitmap: HBITMAP = std::ptr::null_mut();
        let size = SIZE { cx: EDGE, cy: EDGE };
        let flags = SIIGBF_BIGGERSIZEOK | SIIGBF_THUMBNAILONLY;
        let drawn = ((*(*factory.0).vtable).get_image)(factory.0, size, flags, &mut bitmap);
        if drawn != 0 || bitmap.is_null() {
            return None;
        }
        Bitmap(bitmap)
    };
    let (width, height, mut pixels) = bitmap_pixels(&bitmap)?;
    let opaque = normalize_alpha(&mut pixels);
    encode_png(width, height, pixels, opaque)
}

/// Top-down BGRA rows, whatever the bitmap's own depth and orientation.
fn bitmap_pixels(bitmap: &Bitmap) -> Option<(u32, u32, Vec<u8>)> {
    unsafe {
        let mut info = BITMAP::default();
        let size = std::mem::size_of::<BITMAP>() as i32;
        if GetObjectW(bitmap.0, size, (&mut info as *mut BITMAP).cast()) == 0 {
            return None;
        }
        let (width, height) = (info.bmWidth, info.bmHeight.checked_abs()?);
        if width <= 0 || height == 0 || width as usize * height as usize > MAX_PIXELS {
            return None;
        }
        let mut pixels = vec![0u8; width as usize * height as usize * 4];
        let mut layout = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..Default::default()
            },
            ..Default::default()
        };
        let dc = CreateCompatibleDC(std::ptr::null_mut());
        if dc.is_null() {
            return None;
        }
        let rows = GetDIBits(
            dc,
            bitmap.0,
            0,
            height as u32,
            pixels.as_mut_ptr().cast(),
            &mut layout,
            DIB_RGB_COLORS,
        );
        DeleteDC(dc);
        (rows == height).then_some((width as u32, height as u32, pixels))
    }
}

/// Converts the shell's premultiplied BGRA to straight RGBA, and returns whether
/// the image is opaque. Handlers without alpha leave that byte zero everywhere.
fn normalize_alpha(pixels: &mut [u8]) -> bool {
    let has_alpha = pixels.as_chunks::<4>().0.iter().any(|pixel| pixel[3] != 0);
    let mut opaque = true;
    for pixel in pixels.as_chunks_mut::<4>().0 {
        pixel.swap(0, 2);
        match pixel[3] {
            _ if !has_alpha => pixel[3] = 255,
            255 => {}
            0 => {
                pixel.fill(0);
                opaque = false;
            }
            alpha => {
                let alpha = alpha as u32;
                for channel in &mut pixel[..3] {
                    *channel = ((*channel as u32 * 255 + alpha / 2) / alpha).min(255) as u8;
                }
                opaque = false;
            }
        }
    }
    opaque
}

fn encode_png(width: u32, height: u32, mut pixels: Vec<u8>, opaque: bool) -> Option<Vec<u8>> {
    if opaque {
        let count = pixels.len() / 4;
        for i in 0..count {
            pixels.copy_within(i * 4..i * 4 + 3, i * 3);
        }
        pixels.truncate(count * 3);
    }
    let mut output = Vec::new();
    let mut encoder = png::Encoder::new(&mut output, width, height);
    encoder.set_color(if opaque {
        png::ColorType::Rgb
    } else {
        png::ColorType::Rgba
    });
    encoder.set_depth(png::BitDepth::Eight);
    // The sidecar decodes this again right away. Speed matters more than size.
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().ok()?;
    writer.write_image_data(&pixels).ok()?;
    writer.finish().ok()?;
    Some(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs_scan::tests::TempTree;

    fn decode(bytes: &[u8]) -> (png::OutputInfo, Vec<u8>) {
        let mut reader = png::Decoder::new(std::io::Cursor::new(bytes))
            .read_info()
            .unwrap();
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        let info = reader.next_frame(&mut pixels).unwrap();
        pixels.truncate(info.buffer_size());
        (info, pixels)
    }

    // Red above blue, so a flipped or channel-swapped result is detected.
    fn bmp(width: i32, height: i32) -> Vec<u8> {
        let stride = (width as usize * 3).next_multiple_of(4);
        let size = stride * height as usize;
        let mut bytes = b"BM".to_vec();
        for value in [54 + size as u32, 0, 54, 40, width as u32, height as u32] {
            bytes.extend(value.to_le_bytes());
        }
        bytes.extend([1, 0, 24, 0]);
        bytes.extend([0; 24]);
        for y in 0..height {
            let color = if y < height / 2 {
                [255, 0, 0]
            } else {
                [0, 0, 255]
            };
            let mut row: Vec<u8> = std::iter::repeat_n(color, width as usize)
                .flatten()
                .collect();
            row.resize(stride, 0);
            bytes.extend(row);
        }
        bytes
    }

    fn assert_red_above_blue(bytes: &[u8]) {
        let (info, pixels) = decode(bytes);
        assert!(info.width > 0 && info.height > 0);
        let samples = info.color_type.samples();
        let at = |y: u32| {
            let offset = (y * info.width + info.width / 2) as usize * samples;
            &pixels[offset..offset + 3]
        };
        let (top, bottom) = (at(info.height / 4), at(info.height * 3 / 4));
        assert!(top[0] > 200 && top[2] < 60, "top was {top:?}");
        assert!(bottom[2] > 200 && bottom[0] < 60, "bottom was {bottom:?}");
    }

    #[test]
    fn explorer_renders_real_bmp_and_png_files() {
        let tree = TempTree::new();
        let image = tree.file("한글 공백 & 그림.bmp", &bmp(320, 200));
        let thumbnail = render_shell_thumbnail(&image).expect("BMP thumbnail");
        assert_red_above_blue(&thumbnail);

        let rows: Vec<u8> = (0..200)
            .flat_map(|y| {
                let color = if y < 100 {
                    [255, 0, 0, 255]
                } else {
                    [0, 0, 255, 255]
                };
                std::iter::repeat_n(color, 320).flatten()
            })
            .collect();
        let image = tree.file("picture.png", &encode_png(320, 200, rows, true).unwrap());
        assert_red_above_blue(&render_shell_thumbnail(&image).expect("PNG thumbnail"));
    }

    #[test]
    fn unknown_and_missing_files_have_no_thumbnail() {
        let tree = TempTree::new();
        let unknown = tree.file("data.unknown-extension", b"not an image");
        assert!(render_shell_thumbnail(&unknown).is_none());
        assert!(render_shell_thumbnail(&tree.root.join("missing.png")).is_none());
    }

    #[test]
    fn alpha_is_unpremultiplied_or_filled_when_absent() {
        // No alpha at all: opaque, with BGR reordered to RGB.
        let mut pixels = vec![1, 2, 3, 0, 4, 5, 6, 0];
        assert!(normalize_alpha(&mut pixels));
        assert_eq!(pixels, [3, 2, 1, 255, 6, 5, 4, 255]);
        // Half-transparent white, fully transparent residue and an opaque pixel.
        let mut pixels = vec![128, 128, 64, 128, 9, 9, 9, 0, 1, 2, 3, 255];
        assert!(!normalize_alpha(&mut pixels));
        assert_eq!(pixels, [128, 255, 255, 128, 0, 0, 0, 0, 3, 2, 1, 255]);
        // Colors above their alpha must saturate instead of wrapping.
        let mut pixels = vec![200, 0, 0, 10];
        normalize_alpha(&mut pixels);
        assert_eq!(pixels, [0, 0, 255, 10]);
    }

    #[test]
    fn png_output_is_valid_with_and_without_alpha() {
        let pixels = vec![1, 2, 3, 255, 4, 5, 6, 255];
        let (info, decoded) = decode(&encode_png(2, 1, pixels.clone(), true).unwrap());
        assert_eq!(
            (info.width, info.height, info.color_type),
            (2, 1, png::ColorType::Rgb)
        );
        assert_eq!(decoded, [1, 2, 3, 4, 5, 6]);
        let (info, decoded) = decode(&encode_png(2, 1, pixels.clone(), false).unwrap());
        assert_eq!(info.color_type, png::ColorType::Rgba);
        assert_eq!(decoded, pixels);
    }

    #[test]
    fn hung_handlers_time_out_without_blocking_or_growing_forever() {
        // Files named "fast" return at once; others wait until the gate opens.
        static GATE: Mutex<()> = Mutex::new(());
        static STUCK: Pool = Pool::new(|path| {
            if !path.ends_with("fast") {
                drop(crate::lock_or_recover(&GATE));
            }
            Some(vec![1])
        });
        let gate = crate::lock_or_recover(&GATE);
        let short = Duration::from_millis(5);
        let long = Duration::from_secs(5);
        assert!(STUCK.run(Path::new("slow"), short).is_none());
        // The hung thread is not reused, so the next file still succeeds.
        assert_eq!(STUCK.run(Path::new("fast"), long), Some(vec![1]));
        for _ in 0..MAX_THREADS * 2 {
            assert!(STUCK.run(Path::new("slow"), short).is_none());
        }
        assert_eq!(STUCK.threads.load(Ordering::Acquire), MAX_THREADS);
        assert!(STUCK.run(Path::new("fast"), long).is_none());
        drop(gate);
        let deadline = std::time::Instant::now() + long;
        while STUCK.threads.load(Ordering::Acquire) != 0 {
            assert!(
                std::time::Instant::now() < deadline,
                "threads did not recover"
            );
            std::thread::sleep(Duration::from_millis(2));
        }
        assert_eq!(STUCK.run(Path::new("fast"), long), Some(vec![1]));
    }
}
