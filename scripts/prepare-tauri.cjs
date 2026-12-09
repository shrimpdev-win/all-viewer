const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { excludeFromPackage } = require('./package-policy.cjs');
const project = path.resolve(__dirname, '..');
const stage = path.join(project, '.tauri-stage');
async function copy(from, to, filter = () => true) { await fs.cp(from, to, { recursive: true, filter, force: true }); }
async function prepare() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('This distribution currently targets Windows x64.');
  await require('./build-icon.cjs')(); await require('./build-fla.cjs')();
  await require('./build-3d.cjs')();
  // Only remove this generated staging directory; never an installed application.
  const relative = path.relative(project, path.resolve(stage));
  if (relative !== '.tauri-stage' || (await fs.lstat(stage).catch(() => null))?.isSymbolicLink()) throw new Error('Unsafe staging path');
  await fs.rm(stage, { recursive: true, force: true });
  const frontend = path.join(stage, 'frontend'), service = path.join(stage, 'service');
  await fs.mkdir(frontend, { recursive: true }); await fs.mkdir(path.join(service, 'runtime'), { recursive: true });
  for (const directory of ['ui', 'fla', 'swf']) {
    await copy(path.join(project, 'src', directory), path.join(frontend, 'src', directory), file => !/\.(cjs|ts)$/.test(file) && path.basename(file) !== 'model3d-src.js');
  }
  for (const module of ['modal-zoom.js', 'virtual-grid.js']) {
    await fs.access(path.join(frontend, 'src/ui', module));
  }
  await copy(path.join(project, 'src/render-bridge.js'), path.join(frontend, 'src/render-bridge.js'));
  await copy(path.join(project, 'src/translations.json'), path.join(frontend, 'src/translations.json'));
  await copy(path.join(project, 'assets'), path.join(frontend, 'assets'));
  const pdfRoot = path.join(project, 'node_modules/pdfjs-dist');
  const pdfStage = path.join(frontend, 'engines/pdfjs');
  for (const directory of ['cmaps', 'iccs', 'standard_fonts', 'wasm']) {
    await copy(path.join(pdfRoot, directory), path.join(pdfStage, directory), file => !excludeFromPackage(path.relative(project, file)));
  }
  // Keep the public module URLs stable and ship the WebView2 120 polyfills.
  await fs.mkdir(path.join(pdfStage, 'build'));
  for (const name of ['pdf.mjs', 'pdf.worker.mjs']) {
    await fs.copyFile(path.join(pdfRoot, 'legacy/build', name), path.join(pdfStage, 'build', name));
  }
  const threeLibs = path.join(project, 'node_modules/three/examples/jsm/libs');
  for (const file of ['draco_wasm_wrapper.js', 'draco_decoder.wasm']) {
    await copy(path.join(threeLibs, 'draco/gltf', file), path.join(frontend, 'engines/three/draco', file));
  }
  for (const file of ['basis_transcoder.js', 'basis_transcoder.wasm']) {
    await copy(path.join(threeLibs, 'basis', file), path.join(frontend, 'engines/three/basis', file));
    await copy(path.join(threeLibs, 'basis', file), path.join(service, 'engines/basis', file));
  }
  await copy(path.join(project, 'node_modules/@ruffle-rs/ruffle'), path.join(frontend, 'src/swf/engine'), file => !/\.(map|ts)$/.test(file));
  // The sidecar uses top-level CommonJS modules, its translations and the shell thumbnail helper.
  await copy(path.join(project, 'src'), path.join(service, 'src'), file => {
    const relative = path.relative(path.join(project, 'src'), file);
    return !relative || (!relative.includes(path.sep) && (relative.endsWith('.cjs') || ['translations.json', 'shell-thumbnail.ps1'].includes(relative)));
  });
  const npmCli = process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  const listing = execFileSync(process.execPath, [npmCli, 'ls', '--omit=dev', '--all', '--parseable'], { cwd: project, encoding: 'utf8', windowsHide: true });
  const directories = [...new Set(listing.trim().split(/\r?\n/).filter(file => file.startsWith(project + path.sep + 'node_modules' + path.sep)))];
  for (const source of directories) {
    const relative = path.relative(project, source).replaceAll('\\', '/');
    if (excludeFromPackage(relative) || /^node_modules\/(?:@ruffle-rs|pdfjs-dist)(?:\/|$)/.test(relative)) continue;
    await copy(source, path.join(service, relative), file => {
      const name = path.relative(project, file).replaceAll('\\', '/');
      if (excludeFromPackage(name)) return false;
      if (/^node_modules\/7zip-bin-full\/(?:linux|mac)(?:\/|$)/.test(name)) return false;
      if (/^node_modules\/7zip-bin-full\/win\/(?:ia32|arm|arm64)(?:\/|$)/.test(name)) return false;
      if (/^node_modules\/7zip-bin-full\/win\/x64\/7zc(?:\/|$)/.test(name)) return false;
      return true;
    });
  }
  await fs.copyFile(process.execPath, path.join(service, 'runtime/node.exe'));
  const nodeLicense = path.join(path.dirname(process.execPath), 'LICENSE');
  await fs.copyFile(nodeLicense, path.join(service, 'runtime/LICENSE'));
  await require('./rust-licenses.cjs')(path.join(service, 'licenses/rust'));
  await fs.mkdir(path.join(service, 'licenses/web'), { recursive: true });
  await fs.copyFile(path.join(project, 'node_modules/@ruffle-rs/ruffle/LICENSE_MIT'), path.join(service, 'licenses/web/Ruffle-LICENSE-MIT'));
  await fs.copyFile(path.join(project, 'node_modules/three/LICENSE'), path.join(service, 'licenses/web/Three-LICENSE-MIT'));
  await fs.copyFile(path.join(project, 'node_modules/pdfjs-dist/LICENSE'), path.join(service, 'licenses/web/PDFjs-LICENSE'));
  await fs.copyFile(path.join(project, 'THIRD-PARTY-NOTICES.md'), path.join(service, 'THIRD-PARTY-NOTICES.md'));
  await fs.copyFile(path.join(project, 'package.json'), path.join(service, 'package.json'));
  console.log('Tauri frontend and preview service prepared.');
}
if (require.main === module) prepare().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = prepare;
