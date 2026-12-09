const fs = require('node:fs/promises');
const path = require('node:path');
const root = path.resolve(__dirname, '..'), version = require('../package.json').version;
async function artifacts() {
  const bundles = path.join(root, 'src-tauri/target/release/bundle/nsis');
  const installer = path.join(bundles, `All Viewer_${version}_x64-setup.exe`);
  const hasInstaller = (await fs.stat(installer).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  }))?.isFile();
  if (!hasInstaller && process.argv.includes('--require-installer')) throw new Error(`Missing exact NSIS installer: ${installer}`);
  const directory = path.join(root, 'release/tauri', `AllViewer-${version}-x64`);
  await fs.mkdir(directory, { recursive: true });
  if ((await fs.lstat(directory)).isSymbolicLink()) throw new Error('Refusing linked artifact directory');
  const service = path.join(directory, 'service');
  const realDirectory = await fs.realpath(directory);
  if (path.relative(await fs.realpath(root), realDirectory) !== path.relative(root, directory)) throw new Error('Refusing redirected artifact directory');
  await fs.copyFile(path.join(root, 'src-tauri/target/release/AllViewer.exe'), path.join(directory, 'AllViewer.exe'));
  await fs.rm(service, { recursive: true, force: true });
  await fs.cp(path.join(root, '.tauri-stage/service'), service, { recursive: true });
  if (hasInstaller) await fs.copyFile(installer, path.join(root, 'release/tauri', `AllViewer-Setup-${version}-x64.exe`));
  console.log(directory);
}
artifacts().catch(error => { console.error(error); process.exitCode = 1; });
