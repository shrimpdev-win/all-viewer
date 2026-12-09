const fs = require('node:fs/promises');
const path = require('node:path');
const { t } = require('./i18n.cjs');
const { setTimeout: delay } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const THEMES = new Set(['system', 'light', 'dark']);
let counter = Date.now();

function pathKey(value) {
  const normalized = path.normalize(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

async function abandonedLock(file) {
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const stat = await handle.stat();
    let record;
    try { record = JSON.parse(await handle.readFile('utf8')); } catch { /* Incomplete lock. */ }
    const created = Number.isFinite(record?.createdAt) ? record.createdAt : stat.mtimeMs;
    if (Date.now() - created > 5000) return true;
    const owner = record?.pid ?? record;
    if (!Number.isSafeInteger(owner) || owner <= 0) return false;
    try { process.kill(owner, 0); return false; }
    catch (error) { return error.code === 'ESRCH'; }
  } catch (error) {
    if (['ENOENT', 'EPERM', 'EBUSY', 'EACCES'].includes(error.code)) return false;
    throw error;
  } finally { await handle?.close(); }
}

async function unlinkLock(file) {
  for (let attempt = 0; ; attempt++) {
    try { await fs.unlink(file); return; }
    catch (error) {
      if (error.code === 'ENOENT') return;
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 6) throw error;
      await delay(10 * (attempt + 1));
    }
  }
}

async function renameFile(from, to, isCurrent) {
  for (let attempt = 0; isCurrent(); attempt++) {
    try { await fs.rename(from, to); return true; }
    catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 4) throw error;
      await delay(15 * (attempt + 1));
    }
  }
  return false;
}

async function replaceSettings(file, contents, commit) {
  const temporary = `${file}.${process.pid}.${++counter}.tmp`;
  const handle = await fs.open(temporary, 'wx');
  try {
    try {
      await handle.writeFile(contents);
      await handle.sync();
    } finally { await handle.close(); }
    return await commit(temporary);
  } finally { await fs.rm(temporary, { force: true }); }
}

class SettingsStore {
  constructor(file) {
    this.file = file;
    this.data = { root: null, favorites: [] };
    this.pending = Promise.resolve();
    this.corrupted = false;
    this.loadError = null;
    this.backedUpVersion = null;
  }

  async read(file = this.file) {
    const saved = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new SyntaxError();
    const seen = new Set();
    const favorites = (Array.isArray(saved.favorites) ? saved.favorites : []).filter(value => {
      if (typeof value !== 'string' || !path.isAbsolute(value) || seen.has(pathKey(value))) return false;
      seen.add(pathKey(value));
      return true;
    }).map(value => path.normalize(value));
    const data = { ...saved, root: typeof saved.root === 'string' ? saved.root : null, favorites };
    if (Object.hasOwn(saved, 'theme') && !THEMES.has(saved.theme)) data.theme = 'system';
    if (Object.hasOwn(saved, 'language') && !['system', 'en', 'ko', 'zh', 'ja'].includes(saved.language)) data.language = 'system';
    if (Object.hasOwn(saved, 'favoriteLabels')) {
      const labels = saved.favoriteLabels;
      data.favoriteLabels = Object.fromEntries(favorites.flatMap(folder => {
        const label = labels && typeof labels === 'object' && !Array.isArray(labels) ? labels[pathKey(folder)] : null;
        return typeof label === 'string' && label.trim() && label.length <= 80 && !/[\x00-\x1f\x7f]/.test(label) ? [[pathKey(folder), label.trim()]] : [];
      }));
    }
    return data;
  }

  async load() {
    this.loadError = null;
    this.corrupted = false;
    try {
      this.data = await this.read();
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      this.data = { root: null, favorites: [] };
      if (error instanceof SyntaxError) {
        this.corrupted = true;
        this.loadError = t("설정이 손상되어 기본값으로 시작했습니다. 기존 파일은 백업됩니다.");
        try {
          const release = await this.lock();
          try {
            // A concurrent writer may already have repaired the settings.
            try { this.data = await this.read(); this.corrupted = false; this.loadError = null; }
            catch (current) {
              if (!(current instanceof SyntaxError)) throw current;
              await this.backupCorruption();
            }
          } finally { await release(); }
        } catch { /* Recovery can still read a backup from a read-only profile. */ }
        if (this.corrupted) {
          try {
            this.data = await this.read(this.file + '.bak');
            this.loadError = t("설정 파일이 손상되어 마지막으로 저장된 백업에서 복구했습니다.");
          } catch { /* Keep defaults and the original diagnostic if the backup is unusable. */ }
        }
      }
    }
  }

  async backupCorruption() {
    const stat = await fs.stat(this.file, { bigint: true });
    const version = [stat.dev, stat.ino, stat.mtimeNs, stat.size].join(':');
    if (this.backedUpVersion === version) return;
    const directory = path.dirname(this.file);
    const prefix = path.basename(this.file) + '.corrupt-';
    const backups = (await fs.readdir(directory)).filter(name =>
      name.startsWith(prefix) && /^\d+\.bak$/.test(name.slice(prefix.length)))
      .sort((a, b) => parseInt(b.slice(prefix.length), 10) - parseInt(a.slice(prefix.length), 10));
    const raw = await fs.readFile(this.file);
    if (!backups.length || !raw.equals(await fs.readFile(path.join(directory, backups[0])))) {
      // Advance the timestamp if another version was backed up within this millisecond.
      const previous = backups.length ? Number.parseInt(backups[0].slice(prefix.length), 10) : 0;
      const name = `${prefix}${Math.max(Date.now(), previous + 1)}.bak`;
      await fs.writeFile(path.join(directory, name), raw, { flag: 'wx' });
      backups.unshift(name);
    }
    for (const name of backups.slice(10)) await fs.unlink(path.join(directory, name));
    this.backedUpVersion = version;
  }

  async lock(file = this.file + '.lock', deadline = performance.now() + 4000) {
    const nonce = randomUUID();
    let transientErrors = 0;
    while (performance.now() < deadline) {
      let handle;
      try {
        handle = await fs.open(file, 'wx');
        await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: Date.now(), nonce }));
        await handle.close();
        handle = null;
        const withOwner = async action => {
          const releaseGuard = file === this.file + '.lock' ? await this.lock(file + '.reap') : null;
          try {
            const record = await fs.readFile(file, 'utf8').catch(error => {
              if (error.code !== 'ENOENT') throw error;
            });
            let owner;
            try { owner = JSON.parse(record); } catch { return; }
            if (owner?.nonce === nonce) return await action();
          } finally { await releaseGuard?.(); }
        };
        const release = () => withOwner(() => unlinkLock(file));
        release.commit = async action => {
          const result = await withOwner(async () => ({ value: await action() }));
          if (!result) throw new Error(t("설정 파일 잠금 대기 시간이 초과되었습니다."));
          return result.value;
        };
        return release;
      } catch (error) {
        if (handle) {
          await handle.close();
          await unlinkLock(file);
          throw error;
        }
        if (['EPERM', 'EBUSY', 'EACCES'].includes(error.code) && ++transientErrors <= 15) {
          const remaining = deadline - performance.now();
          if (remaining > 0) {
            await delay(Math.min(10 + Math.random() * 15, remaining));
            continue;
          }
        }
        if (error.code !== 'EEXIST') throw error;
        transientErrors = 0;
      }
      if (await abandonedLock(file)) {
        // Serialize recovery so a second waiter cannot unlink a new owner's lock.
        const releaseRecovery = file === this.file + '.lock' ? await this.lock(file + '.reap', deadline) : null;
        try { if (await abandonedLock(file)) await unlinkLock(file); }
        finally { await releaseRecovery?.(); }
        continue;
      }
      const remaining = deadline - performance.now();
      if (remaining > 0) await delay(Math.min(25 + Math.random() * 25, remaining));
    }
    throw new Error(t("설정 파일 잠금 대기 시간이 초과되었습니다."));
  }

  update(change, isCurrent = () => true) {
    const write = this.pending.catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const release = await this.lock();
      try {
        if (!isCurrent()) return this.data;
        let base;
        try { base = await this.read(); }
        catch (error) {
          if (error instanceof SyntaxError) {
            await this.backupCorruption();
            try { base = await this.read(this.file + '.bak'); }
            catch (backupError) {
              if (backupError.code !== 'ENOENT' && !(backupError instanceof SyntaxError)) throw backupError;
            }
          } else if (error.code !== 'ENOENT') throw error;
          base ??= { root: null, favorites: [] };
        }
        this.corrupted = false;
        const next = { ...base, ...change(base) };
        const contents = JSON.stringify(next, null, 2);
        const saved = await replaceSettings(this.file, contents, temporary =>
          release.commit(() => renameFile(temporary, this.file, isCurrent)));
        if (!saved) return this.data;
        this.backedUpVersion = null;
        this.data = next;
        const backup = this.file + '.bak';
        await replaceSettings(backup, contents, temporary =>
          release.commit(() => renameFile(temporary, backup, () => true))).catch(() => {});
        return next;
      } finally {
        await release();
      }
    });
    this.pending = write;
    return write;
  }
}

module.exports = { SettingsStore, pathKey, THEMES };
