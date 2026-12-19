const { t } = require('./i18n.cjs');
const { parentPort, workerData } = require('node:worker_threads');
const { createPreview } = require('./preview.cjs');
// Three pool workers already decode in parallel.
require('sharp').concurrency(1);

let nextShellReqId = 1;
const pendingShellRequests = new Map();

async function requestNativeShellThumbnail(filePath, signal) {
  if (!parentPort) return null;
  signal?.throwIfAborted();
  return await new Promise((resolve, reject) => {
    const reqId = nextShellReqId++;
    const onAbort = () => {
      pendingShellRequests.delete(reqId);
      reject(signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    pendingShellRequests.set(reqId, {
      resolve(data) {
        signal?.removeEventListener('abort', onAbort);
        resolve(typeof data === 'string' && data ? data : null);
      },
      reject(error) {
        signal?.removeEventListener('abort', onAbort);
        reject(error);
      },
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      parentPort.postMessage({ type: 'shell-thumbnail-request', reqId, filePath });
    } catch {
      pendingShellRequests.delete(reqId);
      signal?.removeEventListener('abort', onAbort);
      resolve(null);
    }
  });
}

async function runJob(filePath, options) {
  if (options.prepareImageExport) {
    return require('./image-export.cjs').prepareImageExport(filePath, input => options.archiveEntryIndex != null
      ? require('./archive-preview.cjs').archiveEntryPreview(input, options.archiveEntryIndex, options, createPreview)
      : createPreview(input, options));
  }
  if (options.archiveEntryIndex != null) {
    return require('./archive-preview.cjs').archiveEntryPreview(filePath, options.archiveEntryIndex, options, createPreview);
  }
  if (options?.epubChapter !== undefined) {
    const href = typeof options.epubChapter === 'string' ? options.epubChapter : options.epubChapter?.href ?? options.href;
    return require('./epub-preview.cjs').epubChapter(filePath, href);
  }
  if (options?.encodeImage) {
    const { dataUrl, format } = options.encodeImage;
    return { kind: 'encoded-image', ...await require('./image-export.cjs').encodeImage(dataUrl, format) };
  }
  return createPreview(filePath, options);
}

async function handleJob(job) {
  if (!job?.filePath) return;
  const { filePath, jobId } = job;
  const options = { ...job.options, cacheDependencies: new Map() };
  for (const key of ['archiveEntryIndex', 'fullResolution', 'preferSheet', 'includeAudio', 'thumbnail']) {
    if (job[key] !== undefined) options[key] = job[key];
  }
  if (options.hasNativeShellThumbnail === true && parentPort) {
    options.shellThumbnail = requestNativeShellThumbnail;
  }
  if (options.language) require('./i18n.cjs').setLanguage(options.language, options.systemLocale);
  try {
    const result = await runJob(filePath, options);
    const payload = jobId !== undefined ? { ...result, jobId } : result;
    if (options.cacheDependencies.size) {
      payload.dependencies = [...(payload.dependencies || []), ...options.cacheDependencies.values()];
    }
    const bytes = result?.bytes;
    const transfer = bytes instanceof Uint8Array && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? [bytes.buffer] : [];
    try {
      parentPort.postMessage(payload, transfer);
    } catch {
      parentPort.postMessage(payload);
    }
  } catch (error) {
    parentPort.postMessage({ kind: 'unavailable', reason: t("미리보기를 읽지 못했습니다: {0}", error?.code || error?.message || t("알 수 없는 오류")), ...(jobId !== undefined ? { jobId } : {}) });
  }
}

if (workerData?.filePath) handleJob(workerData);
parentPort?.on('message', message => {
  if (message?.type === 'shell-thumbnail-reply') {
    const entry = pendingShellRequests.get(message.reqId);
    if (entry) {
      pendingShellRequests.delete(message.reqId);
      entry.resolve(message.data ?? null);
    }
    return;
  }
  handleJob(message);
});
parentPort?.once('close', () => {
  for (const entry of pendingShellRequests.values()) entry.resolve(null);
  pendingShellRequests.clear();
});
