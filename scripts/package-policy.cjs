// These are alternate builds or development artifacts, not runtime dependencies.
// PDF.js runs in our sandboxed Chromium renderer, so its optional Node canvas
// backend is unused. Keep its CMaps, fonts, and WASM decoders for document fidelity.
const excluded = [
  /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/,
  /(?:^|\/)node_modules\/\.bin(?:\/|$)/,
  /(?:^|\/)(?:\.git|node_gyp_bins)(?:\/|$)/,
  /\.o(?:bj)?$/,
  /^vendor(?:\/|$)/,
  /^node_modules\/@napi-rs\/canvas(?:-[^/]+)?(?:\/|$)/,
  /^node_modules\/pdfjs-dist\/(?:build|web|types|image_decoders)(?:\/|$)/,
  /^node_modules\/pdfjs-dist\/legacy\/(?!build(?:\/|$))/,
  /^node_modules\/pdfjs-dist\/legacy\/build\/(?!pdf(?:\.worker)?\.mjs$)/,
  /^node_modules\/exceljs\/dist(?:\/|$)/,
  /^node_modules\/ag-psd\/(?:src|dist-es)(?:\/|$)/,
  /^node_modules\/ag-psd\/dist\/bundle\.js$/,
  /^node_modules\/(?:jszip|pako)\/dist(?:\/|$)/,
  // heic-decode loads wasm-bundle.js, which embeds its WASM in libheif-bundle.js.
  /^node_modules\/libheif-js\/libheif(?:\/|$)/,
  /^node_modules\/libheif-js\/libheif-wasm\/(?:libheif-bundle\.mjs|libheif\.js|libheif\.wasm)$/,
  /^node_modules\/.*\.(?:map|d\.ts)$/,
  /(?:^|\/)(?:\.v8-cache|\.cache|\.nyc_output|coverage)(?:\/|$)/,
];
function excludeFromPackage(input) {
  const relative = input.replaceAll('\\', '/').replace(/^\//, '');
  return excluded.some(pattern => pattern.test(relative));
}

module.exports = { excludeFromPackage };
