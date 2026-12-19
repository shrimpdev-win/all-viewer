// Read-only installer verification: extract to a fresh test directory, never install.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const run = require('node:util').promisify(require('node:child_process').execFile);
const root = path.resolve(__dirname, '..'), version = require('../package.json').version;
async function inventory(directory, base = '') {
  const result = [];
  for (const entry of await fs.readdir(path.join(directory, base), { withFileTypes: true })) {
    const relative = path.join(base, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Unexpected link: ${relative}`);
    if (entry.isDirectory()) result.push(...await inventory(directory, relative));
    else if (entry.isFile()) result.push(relative);
  }
  return result;
}
async function hash(file) { return createHash('sha256').update(await fs.readFile(file)).digest('hex'); }
async function executableMatches(source, unpacked) {
  const portable = await fs.readFile(source), installed = await fs.readFile(unpacked);
  // Tauri deliberately stamps UNK -> NSS in the NSIS copy, then restores the
  // portable executable. Permit only that documented three-byte bundle tag.
  const tag = Buffer.from('__TAURI_BUNDLE_TYPE_VAR_UNK');
  const offset = portable.indexOf(tag);
  if (offset < 0 || portable.indexOf(tag, offset + 1) !== -1) return false;
  Buffer.from('__TAURI_BUNDLE_TYPE_VAR_NSS').copy(portable, offset);
  return createHash('sha256').update(portable).digest('hex') === createHash('sha256').update(installed).digest('hex');
}
(async () => {
  const portable = path.join(root, 'release/tauri', `AllViewer-${version}-x64`);
  const installer = path.join(root, 'release/tauri', `AllViewer-Setup-${version}-x64.exe`);
  const files = await inventory(portable);
  if (!files.includes('AllViewer.exe')) throw new Error('Portable AllViewer.exe missing');
  const host = path.join(root, 'src-tauri/target/release/AllViewer.exe');
  if (await hash(host) !== await hash(path.join(portable, 'AllViewer.exe'))) throw new Error('Portable host differs from release build');
  const { stdout: hostVersion } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "(Get-Item -LiteralPath '.\\AllViewer.exe').VersionInfo.ProductVersion"], { cwd: portable, windowsHide: true });
  if (hostVersion.trim() !== version) throw new Error(`Expected AllViewer.exe ${version}, found ${hostVersion.trim()}`);
  const threeLibs = path.join(root, 'node_modules/three/examples/jsm/libs');
  for (const [source, destination] of [
    ['draco/gltf', '.tauri-stage/frontend/engines/three/draco'],
    ['basis', '.tauri-stage/frontend/engines/three/basis'],
    ['basis', path.join(portable, 'service/engines/basis')],
  ]) {
    const names = source === 'basis' ? ['basis_transcoder.js', 'basis_transcoder.wasm'] : ['draco_wasm_wrapper.js', 'draco_decoder.wasm'];
    for (const name of names) {
      if (await hash(path.join(threeLibs, source, name)) !== await hash(path.resolve(root, destination, name))) throw new Error(`Offline decoder differs: ${destination}/${name}`);
    }
  }
  const servicePackage = JSON.parse(await fs.readFile(path.join(portable, 'service/package.json'), 'utf8'));
  if (servicePackage.version !== version) throw new Error(`Expected service ${version}, found ${servicePackage.version}`);
  for (const module of ['aseprite-preview.cjs', 'model3d-preview.cjs', 'epub-preview.cjs', 'texture-preview.cjs', 'xlsx-preview.cjs']) {
    const relative = path.join('service', 'src', module);
    if (!files.includes(relative)) throw new Error(`Required preview module missing: ${relative}`);
  }
  if (files.some(name => /(?:^|[\\/])(?:electron|chrome_elf|libEGL|libGLESv2)\.(?:exe|dll)$/i.test(name))) throw new Error('Unexpected Chromium/Electron payload');
  await fs.mkdir(path.join(root, '.test-data'), { recursive: true });
  const extracted = await fs.mkdtemp(path.join(root, '.test-data/tauri-installer-'));
  const innerPayload = path.join(root, 'installer/target/release/payload', `all-viewer-${version}.exe`);
  const hasInnerPayload = (await fs.stat(innerPayload).catch(() => null))?.isFile();
  if (!hasInnerPayload) throw new Error(`Missing inner NSIS payload for Modern Custom Setup: ${innerPayload}`);
  await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(__dirname, 'verify-installer-branding.ps1'), '-Installer', installer], { windowsHide: true });
  await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(__dirname, 'verify-installer-branding.ps1'), '-Installer', innerPayload, '-ExpectedDescription',
    require('../package.json').description], { windowsHide: true });
  const payloadHash = await hash(innerPayload);
  const wrapperBytes = await fs.readFile(installer);
  if (!wrapperBytes.includes(Buffer.from(payloadHash, 'ascii'))) {
    throw new Error('Modern Custom Setup binary is missing the verified inner NSIS payload SHA-256 digest');
  }
  await run(require('7zip-bin-full').path7z, ['x', innerPayload, `-o${extracted}`, '-y'], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  for (const [source, embedded] of [['welcome.bmp', 'modern-wizard.bmp'], ['header.bmp', 'modern-header.bmp']]) {
    if (await hash(path.join(root, 'src-tauri/installer', source)) !== await hash(path.join(extracted, '$PLUGINSDIR', embedded))) {
      throw new Error(`Installer artwork differs: ${embedded}`);
    }
  }
  let totalBytes = 0, bundleTagNormalized = false;
  for (const file of files) {
    const source = path.join(portable, file), unpacked = path.join(extracted, file);
    if (await hash(source) !== await hash(unpacked)) {
      if (file !== 'AllViewer.exe' || !await executableMatches(source, unpacked)) throw new Error(`Installer payload differs: ${file}`);
      bundleTagNormalized = true;
    }
    totalBytes += (await fs.stat(source)).size;
  }
  const report = {
    version, runtime: 'Tauri 2 / WebView2', installer: path.relative(root, installer).replaceAll('\\', '/'),
    installerBytes: (await fs.stat(installer)).size, installerSha256: await hash(installer),
    filesVerified: files.length, applicationBytes: totalBytes, bundleTagNormalized,
    extractedAppSha256: await hash(path.join(extracted, 'AllViewer.exe')),
  };
  await fs.writeFile(path.join(root, 'release/tauri', `validation-${version}.json`), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
