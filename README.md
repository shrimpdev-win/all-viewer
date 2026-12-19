<p align="center"><img src="assets/icon.svg" width="88" alt="All Viewer"></p>
<h1 align="center">All Viewer</h1>
<p align="center">From images to documents, at a glance. A fast, local-only Windows desktop previewer that shows the images, documents, design files, media, textures, and 3D models in your folders as thumbnails — without opening each file.</p>

<p align="center">
  <a href="https://shrimpdev.win/en/programs/allviewer/"><img alt="Download on shrimpdev.win" src="https://img.shields.io/badge/Download-shrimpdev.win-0f6cbd"></a>
  <a href="https://github.com/shrimpdev-win/all-viewer/actions/workflows/check.yml"><img alt="Checks" src="https://github.com/shrimpdev-win/all-viewer/actions/workflows/check.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="GPL-3.0-only" src="https://img.shields.io/badge/License-GPL--3.0-blue"></a>
  <a href="https://shrimpdev.win/en/programs/allviewer/"><img alt="Version v2.7.0" src="https://img.shields.io/badge/Version-v2.7.0-326d54"></a>
  <img alt="Tauri 2 · Rust · Node.js" src="https://img.shields.io/badge/Stack-Tauri%202%20%C2%B7%20Rust%20%C2%B7%20Node.js-43556c">
  <img alt="Windows x64" src="https://img.shields.io/badge/Platform-Windows%20x64-0078d4">
  <img alt="EN · KO · ZH · JA" src="https://img.shields.io/badge/Languages-EN%20%C2%B7%20KO%20%C2%B7%20ZH%20%C2%B7%20JA-654e88">
</p>

<p align="center">
  <strong><a href="https://shrimpdev.win/en/programs/allviewer/">Official Website &amp; Windows Download (shrimpdev.win)</a></strong> · <a href="https://shrimpdev.win/ko/programs/allviewer/">한국어 다운로드 페이지</a>
</p>

**English** | [한국어](README.ko.md)

<img src="docs/screenshots/browse.png" alt="All Viewer browsing a folder of photos, a GIF, a spreadsheet, and an archive as thumbnails with the preview inspector on the right" width="100%">

## Why All Viewer?

Pick a root folder, move through its subfolders, and see every supported file as a thumbnail. Click a file to inspect it on the right, or open it full-screen. Everything is processed on your PC: All Viewer never modifies your originals and never uploads anything. No account, no telemetry, no network access is required to preview files.

| Document preview | Large view |
| :--- | :--- |
| <img src="docs/screenshots/documents.png" width="420" alt="XLSX cell contents shown in the preview inspector"> | <img src="docs/screenshots/large-view.png" width="420" alt="A PDF opened at real size in the large view, with the page thumbnail rail and floating tools"> |

## Key features

| Area | How it works |
| --- | --- |
| Folder browsing | Folder tree, folder cards, path input, drag-and-drop, command-line `AllViewer.exe "D:\Work"` or `--root=`. Navigation stays inside the chosen root. Big trees render the first 200 children with **Show more**. |
| Bookmarks | Bookmark bar with nested subfolder menus, rename, reorder (drag or menu), relink, and a bookmark manager. `Ctrl+D` toggles the current folder. |
| Large folders | Virtual scrolling, up to **50,000** entries per folder, fast **360 px WebP** grid thumbnails, live folder watching, and a **Show all files in subfolders** mode (bounded at 5,000 files · depth 32 · 2,000 folders). |
| Inspector & large view | Resizable/collapsible inspector, `Shift`+wheel to step through files, all PDF pages, XLSX thumbnail ↔ cells, archive paging. The large view fills the window with a one-line info pill and translucent tools that fade while the pointer rests (pin with `P`). Documents and PDFs open at real size (100 %), large images shrink to fit, small ones are never upscaled; a pages/contents rail (`T`) shows PDF thumbnails, the PDF outline and Markdown headings, and reading past a page's end continues onto the next. Cursor-anchored zoom, panning, rotation, and PDF re-rendering at up to 3200 px when zoomed. |
| Convert to PNG / JPG | Right-click any previewable file to save a PNG (transparent) or JPG (white, quality 95) to a location you choose — never over the original — using an atomic `fsync` + rename write. |
| Safety | Double-clicking an unsupported file never launches another program. Opening any of 52 executable extensions (`.exe`, `.ps1`, `.lnk`, `.iso`, …) requires explicit confirmation, enforced by both the UI and the file service. |
| Themes & languages | Light / dark / follow Windows, WCAG AA contrast in both themes. UI in **English, Korean, Simplified Chinese, and Japanese**. |
| Resilience | The Node.js file service restarts automatically (up to 5 times in 60 s), slow previews are cancelled after 60 s, and `settings.json` is written atomically with an automatic `.bak` recovery. |

### Supported formats

| Category | Formats |
| --- | --- |
| Images | PNG, APNG, JPG/JPEG/JPE/JFIF, WEBP, GIF, BMP, DIB, TIFF, AVIF, SVG/SVGZ, HEIC/HEIF, ICO, CUR, TGA (animated GIF/APNG/WebP play everywhere) |
| Documents | PDF (all pages, streamed up to 128 MB), AI (PDF-compatible), EPS, HWP, HWPX, XLSX (cells), EPUB (cover, TOC, chapter text), Markdown, sandboxed HTML, plain text and source code (UTF-8 / UTF-16 / CP949) |
| Design & illustration | PSD/PSB, CLIP/LIP, KRA, ORA, Aseprite (12 blend modes, animation), FLA, SWF (via Ruffle), PureRef `.pur`, Procreate, BRUSHSET, SUT, ABR, Affinity, MDP, SAI2 |
| Media | Video thumbnails and playback (MP4, MOV, MKV, WEBM, AVI, …) via bundled FFmpeg; audio waveform and playback (WAV, MP3, OGG, FLAC, M4A, AAC, OPUS) |
| 3D & game assets | GLB/GLTF/VRM (offline Draco, Meshopt, KTX2/Basis), OBJ, STL, FBX, PMX/PMD, BLEND thumbnails, DDS (BC1–BC7), KTX/KTX2, EXR, HDR, Unity packages, UASSET/UMAP thumbnails, Spine and Live2D texture galleries |
| Animation timesheets | XDTS, TDTS |
| Fonts | TTF, OTF, WOFF, WOFF2 with editable sample text |
| Archives | ZIP, 7Z, RAR, TAR, GZ/TGZ, BZ2, XZ, CBZ/CBR/CB7 — page through members without extracting |

Files that cannot be decoded directly fall back to the Windows thumbnail provider, or to a same-named PNG/JPG/WEBP next to them. The Korean README ([README.ko.md](README.ko.md)) documents every format, limit, and shortcut in detail.

### Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Alt+←` / `Alt+→` / `Alt+↑` | Back / forward / parent folder |
| `Ctrl+D` | Add or remove a bookmark for the current folder |
| `Ctrl+L` / `Ctrl+F` | Focus the path input / name search |
| `F5` | Refresh |
| `Space` / `Esc` | Open / close the large view |
| `←` `→` · `+` `-` `0` `F` · `R` | In the large view: previous/next · zoom / actual size (100 %) / fit · rotate |
| `PageDown` `PageUp` · `T` · `P` | In the large view: read PDFs and long images page by page · pages/contents rail · always show tools |

## Download and install

Download the official Windows x64 installer from the All Viewer website:

- **English**: [**Download All Viewer on shrimpdev.win**](https://shrimpdev.win/en/programs/allviewer/)
- **한국어**: [**개발새우(shrimpdev.win)에서 내려받기**](https://shrimpdev.win/ko/programs/allviewer/)
- **日本語**: [shrimpdev.win でダウンロード](https://shrimpdev.win/ja/programs/allviewer/) · **简体中文**: [在 shrimpdev.win 下载](https://shrimpdev.win/zh/programs/allviewer/)

Run `AllViewer-Setup-2.7.0-x64.exe`. It installs per user and upgrades an existing installation in place, keeping your settings and bookmarks in `%APPDATA%\폴더 미리보기`. All Viewer requires the **Microsoft Edge WebView2 Runtime 120 or later**; the installer downloads it when missing (offline PCs should install the Evergreen standalone runtime first). The bundled Node.js file service needs no separate installation. Builds are currently unsigned, so Windows SmartScreen may show an "unknown publisher" warning. There is no auto-update: install a newer version over the old one.

## Build from source

On Windows x64, install **Node.js 24 or later**, the **Rust stable** MSVC toolchain, **Visual Studio Build Tools** (Desktop development with C++), and the **Microsoft Edge WebView2 Runtime**.

```powershell
npm ci
npm start                 # tauri dev
npm run build             # portable build in release/tauri/AllViewer-<version>-x64/
npm run build:installer   # NSIS installer in release/tauri/
npm run verify:installer  # extracts the installer and compares every file's SHA-256
```

Run the checks from the repository root:

```powershell
npm test                                               # Node unit tests
cargo fmt --check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
npm run test:ui                                        # WebView2 UI tests (Playwright)
```

### Architecture

- **`src-tauri/`** — Tauri 2 / Rust shell: windows, OS dialogs, clipboard, and process lifetime. A Windows Job Object cleans up the file service and its FFmpeg / 7-Zip child processes when the app closes.
- **`src/service.cjs`** — Node.js file service (sidecar) that decodes files in worker threads and talks to Rust only over stdio. No local HTTP server is opened; media streams through a private `avmedia` protocol with `ETag` checks.
- **`src/ui/`** — the WebView2 front end. PDFs render with PDF.js; FLA and SWF render in a hidden, API-restricted WebView.
- **`vendor/fla-viewer/`** — unmodified FLA parser sources from [lifeart/fla-viewer](https://github.com/lifeart/fla-viewer) (ISC).
- **`scripts/`** — staging, packaging, fixture generation, and installer verification.

## Documentation

| For | Read |
| --- | --- |
| Full feature reference (Korean) | [README.ko.md](README.ko.md) |
| Release history | [Changelog](CHANGELOG.md) |
| Contributing guidelines | [Contributing](CONTRIBUTING.md) |
| Security model and vulnerability reporting | [Security policy](SECURITY.md) |
| Windows code signing policy (SignPath Foundation) | [Code signing policy](CODE_SIGNING.md) |
| Third-party components | [Third-party notices](THIRD-PARTY-NOTICES.md) |

## License

Copyright © 2026 shrimpdev. All Viewer is distributed under the GNU General Public License v3.0 (`GPL-3.0-only`). See [LICENSE](LICENSE) for the full text.

Bundled engines and libraries (PDF.js, Three.js, Ruffle, FFmpeg, 7-Zip, fla-viewer, and others) keep their own licenses, listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Photos shown in the README screenshots are public-domain / CC0 images from Wikimedia Commons ([credits](docs/screenshots/CREDITS.md)).
