const fs = require('node:fs/promises');
const path = require('node:path');
const run = require('node:util').promisify(require('node:child_process').execFile);
module.exports = async function collectRustLicenses(destination) {
  const root = path.resolve(__dirname, '..');
  const { stdout } = await run('cargo', ['metadata', '--locked', '--format-version', '1', '--manifest-path', path.join(root, 'src-tauri/Cargo.toml')], { windowsHide: true, maxBuffer: 20 * 1024 * 1024 });
  const { packages } = JSON.parse(stdout), list = [];
  for (const pkg of packages.filter(pkg => pkg.source)) {
    const directory = path.dirname(pkg.manifest_path), output = path.join(destination, `${pkg.name}-${pkg.version}`);
    const files = (await fs.readdir(directory, { withFileTypes: true })).filter(entry => entry.isFile() && /^(?:licen[cs]e|copying|notice|copyright)/i.test(entry.name));
    await fs.mkdir(output, { recursive: true });
    for (const file of files) await fs.copyFile(path.join(directory, file.name), path.join(output, file.name));
    list.push({ name: pkg.name, version: pkg.version, license: pkg.license, repository: pkg.repository, files: files.map(file => file.name) });
  }
  await fs.writeFile(path.join(destination, 'index.json'), JSON.stringify(list, null, 2));
};
