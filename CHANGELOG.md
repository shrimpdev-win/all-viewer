# Changelog

All notable changes to **All Viewer** are documented in this file. Installers for each version are published on [shrimpdev.win](https://shrimpdev.win/en/programs/allviewer/).

## 2.7.0 - 2026-12-19

- **Rust native file hotpath:** moved directory scanning, recursive streaming, folder watching, Windows Explorer shell thumbnails (Win32 COM `IShellItemImageFactory`, replacing per-file PowerShell), and binary thumbnail serving (`avthumb` 64 MiB LRU protocol with automatic 404 recovery) into the native Rust host (`src-tauri`).
- **80% fewer bundled files & smaller installer:** replaced ExcelJS/JSZip runtime dependencies with a pure streaming XML (`saxes`) XLSX reader and excluded unused non-SIMD Ruffle fallback binaries, cutting bundled files from 6,459 to 1,281 and shrinking the installer to ~60.8 MB.
- **Japanese & Strict OOXML XLSX compatibility:** handles Japanese phonetic runs (`<rPh>`), Strict OOXML namespaces, broken styles/drawings, and benign ZIP header flags cleanly.
- **Progressive streaming & temporary toasts:** large folders and recursive subfolder scans paint cards in immediate chunks instead of blocking until complete; limit and stale-folder notices appear as brief Iris-styled bottom toasts rather than a persistent banner.
- **Exclusive unsupported-files filter & 4-item menu:** added a mutually exclusive **Unsupported formats** filter in the type picker with a focused 4-action context menu (open default, reveal in Explorer, copy name, copy path).
- **Viewer right-click & modal open-default:** right-click context menus now work directly inside sandboxed HTML previews, audio, video, and 3D views; added an **Open with default app** button to the large-view top bar.
- **Modern custom Windows setup & icon polish:** wrapped the verified NSIS payload in a native WebView2 setup wizard (`installer/`, 4 languages, Iris theme, SHA-256 + file-identity lock) and unified toolbar/header icons on a crisp 24×24 Lucide SVG grid.

## 2.6.1 - 2026-12-10

- **Esc closes the large view over HTML pages:** after clicking or scrolling inside an HTML preview, `Esc` now closes the large view right away. Previously the key stayed inside the page. Page scripts remain blocked.

## 2.6.0 - 2026-12-10

- **Redesigned large view:** content fills the window. File info sits in a single pill and the tools float as translucent pills that fade while the pointer rests; the pin button (`P`) keeps them visible. Over HTML pages, pointing at a window edge brings the tools back.
- **Real-size scale:** documents and PDFs open at 100 % (A4 = 794 px wide), images larger than the window shrink to fit and show their real percentage, small images are never upscaled, and tall images fit to width. New **100 %** / **Fit** buttons and `0` / `F` keys.
- **Long documents:** a pages/contents rail (`T`) with lazy PDF page thumbnails, the PDF outline, and Markdown headings; wheel and `PageDown` continue onto the next PDF page at a page's end, and a "back to page N" chip appears after a jump.
- Spreadsheet sheet tabs stay clear of the floating title; the help dialog lists the new shortcuts.

## 2.5.1 - 2026-12-10

- **Installer upgrade fix:** upgrading from 2.0.0–2.2.0 and choosing **Uninstall before installing** no longer fails with "unable to uninstall". Those versions recorded their install folder under the former publisher name (`folderpreview`); setup now migrates that record before the reinstall page.
- **Single setup window:** starting the installer again while it is already open shows a notice instead of opening a second setup window.
- Installer file properties now show `Copyright (c) 2026 shrimpdev`.

## 2.5.0 - 2026-12-09

First public open-source release under `GPL-3.0-only`.

- **WebView2 120 compatibility:** PDF.js now ships only the `pdfjs-dist/legacy` build, and the 3D bundle targets `chrome120`, so the app runs on WebView2 120 through 145+ (`minimumWebview2Version` 120.0.0.0).
- **Faster grids:** still-image cards use thumbnails of at most **360 px WebP** (quality 82); the inspector and large view load a separate 1400 px preview, and 100 % loads the original resolution.
- **Sharper PDF zoom:** zooming past 1.25× in the large view re-renders the page at up to 3200 px on the long edge.
- **Cancellation:** previews that exceed 60 s send `cancel-request` to the file service so timed-out work stops instead of consuming CPU in the background.
- **Durability:** `settings.json` and PNG/JPG exports are written to a temporary file, `fsync`ed, then renamed; the last good settings are kept as `settings.json.bak` for automatic recovery, and only the latest 10 `.corrupt-*.bak` files are retained.
- Archive paging and UI fixes.

## 2.4.0 - 2026-12-09

- The file service (sidecar) can be revived from the error banner's **Retry** button, not just by reloading the UI.
- Offline Draco, Meshopt, and KTX2 (Basis Universal) decoding for glTF / GLB / VRM — no decoder is ever downloaded.
- `ETag` checks keep streamed audio/video consistent when a file changes during playback.
- Unified executable-extension confirmation shared by the UI and the file service.
- WCAG AA contrast and ARIA improvements across both themes.
- Fixed packaged WebView2 regressions in the preview queue, glTF URIs, 3D buffers, animation blobs, and layout.

## 2.3.0 - 2026-12-08

- Resilient file service with automatic restart (up to 5 times in 60 s) and root-folder restore.
- Modern game textures, archive paging (CBZ/CBR/7Z/RAR/TAR.GZ), and a dark theme.
- Creator format previews (brushes, illustration apps, timesheets, Spine, Live2D, Unity and Unreal assets).

## 2.2.0 - 2026-12-04

- Multi-select format filter with category presets and per-extension chips.
- Rendered Markdown previews and sandboxed HTML previews.

## 2.1.0 - 2026-12-03

- Migrated from Electron to **Tauri 2** with the system WebView2 runtime, roughly halving installer and program size.
- **Show all files in subfolders** recursive view with safety limits.

## 1.5.0 - 2026-11-09

- Bookmark bar with subfolder menus, bookmark manager, and context-menu management for bookmarks, folders, and files.
