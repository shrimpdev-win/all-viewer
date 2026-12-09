# Security Policy

## Supported versions

Only the latest release published on [shrimpdev.win](https://shrimpdev.win/en/programs/allviewer/) receives security fixes.

## Reporting a vulnerability

Please report suspected security issues privately by emailing **shrimpdev001@gmail.com**. Do not open a public issue for vulnerabilities.

Include:

- The All Viewer version and Windows / WebView2 versions
- The affected file format or feature
- Clear steps to reproduce, ideally with a minimal generated sample file
- Observed impact and any relevant error messages

Before sharing logs (`%APPDATA%\폴더 미리보기\logs\sidecar.log`) or screenshots, redact personal file names and paths. Please coordinate public disclosure with the maintainer until a fix is available.

## Security model in v2.5.0

All Viewer opens untrusted files, so the design assumes any previewed file may be malicious.

- **Local only.** Files are decoded on your PC. The app opens no local HTTP server and makes no network requests to preview files; 3D decoders (Draco, Basis Universal) and PDF assets are bundled. Media streams through a private `avmedia` protocol that re-checks on every range request that the opened file is inside the current root and that its `ETag` is unchanged.
- **Root confinement.** Navigation and file access within a session are restricted to the chosen root folder. Recursive views skip symbolic links and junctions.
- **No implicit execution.** Double-clicking an unsupported file never launches another program. Opening any of 52 executable extensions (`.exe`, `.msi`, `.bat`, `.ps1`, `.lnk`, `.url`, `.reg`, `.hta`, `.jar`, `.iso`, `.vhdx`, …) through the default program requires explicit confirmation (default: **Cancel**), and the file service independently rejects unconfirmed requests.
- **Sandboxed rendering.** Document macros and FLA ActionScript are never executed. HTML previews render in a sandboxed iframe with scripts and external requests blocked. SWF renders inside Ruffle in a hidden WebView restricted by CSP and Ruffle settings, with no file, save, or OS APIs exposed.
- **Bounded parsing.** Per-file (64 MB; 128 MB for streamed PDFs), pixel (32 MP), ZIP-container (128 MB uncompressed, 32 MB per entry), archive (20,000 listed / 500 browsable members, 64 MB per member, one level of nesting), recursion (5,000 files, depth 32), and 60-second time limits protect against decompression bombs and runaway work.
- **Process isolation.** Format decoders run in a separate Node.js process that communicates with Rust only over stdio, and a Windows Job Object terminates it and its FFmpeg / 7-Zip children when the app exits.
- **Restrictive CSP and capabilities.** The production Content Security Policy blocks remote scripts, objects, and base URIs, and the main window is granted only event listen/unlisten capabilities. See [`src-tauri/tauri.conf.json`](src-tauri/tauri.conf.json).
- **Safe writes.** Settings and PNG/JPG exports use temp-file + `fsync` + rename, refuse to overwrite the source file, and abort if the destination changed after the save dialog closed.
