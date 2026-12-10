All Viewer 2.6.0 uses Tauri 2 (MIT OR Apache-2.0) and the system Microsoft WebView2
runtime (version 120 or later). It does not bundle Electron or a Chromium
distribution. Rust dependency versions, declared licenses and license texts are
included in service/licenses/rust.
Source: https://github.com/tauri-apps/tauri
The bundled Node.js runtime's complete notices are in service/runtime/LICENSE.
PDF.js and Ruffle web engine licenses are also copied to service/licenses/web.

PDF rendering uses PDF.js from pdfjs-dist 6.5.438 (Apache License 2.0,
Copyright Mozilla Foundation and contributors). For WebView2 120 compatibility the
application ships the unmodified legacy build only (pdfjs-dist/legacy/build:
pdf.mjs and pdf.worker.mjs, staged as frontend/engines/pdfjs/build) together with
the CMap, ICC profile, standard font and WASM assets; source maps, type declarations and the
non-legacy build are not distributed. License: service/licenses/web/PDFjs-LICENSE.
Source: https://github.com/mozilla/pdf.js

Three.js and its model loaders and OrbitControls are distributed under the MIT license.
The bundled license is in service/licenses/web/Three-LICENSE-MIT.
Source: https://github.com/mrdoob/three.js
The 3D viewer bundle (src/ui/model3d-bundle.js) also includes these Three.js
add-ons, each unmodified as shipped in the three npm package:
- meshoptimizer decoder (meshopt_decoder.module.js), MIT License,
  Copyright (C) 2016-2026 Arseny Kapoulkine.
  Source: https://github.com/zeux/meshoptimizer
- ktx-parse (MIT License, Copyright (c) Don McCurdy) and zstddec
  (MIT License, Copyright (c) Don McCurdy; it embeds the Zstandard decoder,
  BSD License, Copyright (c) Meta Platforms, Inc. and affiliates), used by KTX2Loader.
  Sources: https://github.com/donmccurdy/KTX-Parse,
  https://github.com/donmccurdy/zstddec, https://github.com/facebook/zstd

Offline 3D decoders are copied unmodified from three/examples/jsm/libs (Draco:
the glTF-targeted build in draco/gltf) into
frontend/engines/three and are loaded only from the application itself; no
decoder is ever downloaded from the network:
- Draco 3D mesh decoder (engines/three/draco: draco_wasm_wrapper.js,
  draco_decoder.wasm), Apache License 2.0, Copyright The Draco Authors.
  Source: https://github.com/google/draco
- Basis Universal transcoder (engines/three/basis: basis_transcoder.js,
  basis_transcoder.wasm), Apache License 2.0, Copyright Binomial LLC.
  Source: https://github.com/BinomialLLC/basis_universal
  The preview service uses the same transcoder files (service/engines/basis)
  to convert BasisLZ/ETC1S and UASTC KTX2 textures to thumbnails.
The Apache License 2.0 text is available at
https://www.apache.org/licenses/LICENSE-2.0 ; neither decoder carries a NOTICE
file in the distributed form, and no changes were made to either.

FLA thumbnail rendering includes source from https://github.com/lifeart/fla-viewer
at commit b14fa1d1e3e2d2b035e174bde472a7941d385b17, by lifeart and contributors.
The upstream package declares the ISC license in package.json; the original
declaration is preserved in the source checkout at vendor/fla-viewer/upstream-package.json.
The installer includes the compiled renderer rather than the development sources.
The vendored TypeScript files are unchanged. All Viewer supplies a separate
adapter to render a still frame offline, with audio/video/font downloads disabled.

ISC license terms:

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.

Bundled JavaScript also includes JSZip (MIT) and pako (MIT/Zlib). Their license
files and those of other runtime dependencies are included under node_modules.

SWF thumbnails use @ruffle-rs/ruffle 0.7.1, under the MIT license option.
Copyright notices and full license: node_modules/@ruffle-rs/ruffle/LICENSE_MIT.
Source: https://github.com/ruffle-rs/ruffle (release v0.7.1).
The unmodified engine runs in a separate sandbox with local engine assets only;
browser scripting, navigation, downloads and external network access are blocked.
SWF ActionScript may run inside the compatibility engine to draw the stage.

Video thumbnails use a separate, unmodified FFmpeg executable via ffmpeg-static
5.3.0 (GPL-3.0-or-later). The distributed Windows binary is FFmpeg 6.1.1,
essentials build from gyan.dev, obtained from the ffmpeg-static b6.1.1 release:
https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1
Its GPL v3 license is included as node_modules/ffmpeg-static/ffmpeg.exe.LICENSE;
build configuration, source revision, and linked-library information are included
as node_modules/ffmpeg-static/ffmpeg.exe.README. This executable is unmodified.
FFmpeg source revision: https://github.com/FFmpeg/FFmpeg/commit/e38092ef93
Builder and dependency source information: https://www.gyan.dev/ffmpeg/builds/
ffmpeg-static wrapper source: https://github.com/eugeneware/ffmpeg-static/tree/v5.3.0

Archive previews use the unmodified 7-Zip 26.05 Windows x64 command-line
executable and library, distributed by 7zip-bin-full 26.5.1 (MIT wrapper).
7-Zip Copyright (C) 1999-2026 Igor Pavlov. 7-Zip is licensed under GNU LGPL
2.1-or-later; parts of 7z.dll additionally carry the unRAR restriction and
BSD licenses. Full redistribution notices and license terms are included at
node_modules/7zip-bin-full/win/x64/License.txt.
7-Zip project and source code: https://www.7-zip.org/
Official source/releases: https://github.com/ip7z/7zip
Binary distribution wrapper: https://github.com/ollm/7zip-bin-full
The app lists archive contents and reads a selected member through stdout.
Only the standard Windows x64 binaries are bundled, with no custom 7z builds.
