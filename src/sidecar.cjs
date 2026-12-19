// Private stdin/stdout IPC. No TCP port, HTTP server, or browser filesystem API.
const readline = require('node:readline');
const { once } = require('node:events');
const { t } = require('./i18n.cjs');
const { createService } = require('./service.cjs');
const MAX_ACTIVE_REQUESTS = 128;
// Leave room for one maximum-sized export (90 MiB) alongside small control requests.
const MAX_ACTIVE_CHARS = 96 * 1024 * 1024;
let activeChars = 0, writes = 0, listEpoch = 0;
let nextId = 1, service;
const requests = new Map();
const inFlight = new Map();
const serialize = (_key, value) => value instanceof Uint8Array || value?.type === 'Buffer'
  ? { __bytes: Buffer.from(value.data || value).toString('base64') } : value;
let pendingWrite = Promise.resolve();
function send(value, replacer = serialize) {
  writes++;
  pendingWrite = pendingWrite.then(async () => {
    if (!process.stdout.write(JSON.stringify(value, replacer) + '\n')) await once(process.stdout, 'drain');
  }).finally(() => { writes--; });
  return pendingWrite;
}
// Keep diagnostics off the protocol stream.
console.log = (...args) => console.error(...args);
function native(method, args) {
  if (inputClosed) return Promise.reject(new Error('IPC input closed'));
  if (method === 'list-progress') {
    if (process.env.VIEWER_TRACE_IPC) console.error('native notify', method);
    return send({ notify: method, args }, null);
  }
  return new Promise((resolve, reject) => {
    const nativeId = nextId++;
    if (process.env.VIEWER_TRACE_IPC) console.error('native request', nativeId, method);
    requests.set(nativeId, { resolve, reject });
    send({ nativeId, method, args }).catch(error => { requests.delete(nativeId); reject(error); });
  });
}
async function handleMessage(message) {
  try {
    if (message.type === 'cancel-request') {
      inFlight.get(message.id)?.abort();
      return;
    }
    if (message.nativeId) {
      if (process.env.VIEWER_TRACE_IPC) console.error('native reply', message.nativeId, Boolean(message.error));
      const request = requests.get(message.nativeId); requests.delete(message.nativeId);
      if (message.error) {
        const error = new Error(message.error);
        error.code = /\bos error (\d+)\b/i.exec(message.error)?.[1] || 'UNKNOWN';
        request?.reject(error);
      } else request?.resolve(message.value);
      return;
    }
    if (message.method === '__init') {
      service = createService({ hasMediaProtocol: true, ...message.args[0] }, native);
      await service; return send({ id: message.id, value: { ok: true } });
    } else if (message.method === '__shutdown') {
      await (await service)?.shutdown();
      return send({ id: message.id, value: { ok: true } });
    } else {
      const controller = new AbortController();
      inFlight.set(message.id, controller);
      try {
        // Register cancellation before waiting for earlier writes to drain.
        const epoch = listEpoch;
        if (message.method === 'cancel-list') listEpoch++;
        else if (writes) await pendingWrite;
        const backend = await service;
        const { signal } = controller;
        const preview = ['preview', 'archive-entry', 'regenerate-preview'].includes(message.method);
        if (signal.aborted || (epoch !== listEpoch && (preview || message.method === 'list'))) {
          const value = preview
            ? { ok: true, value: { kind: 'unavailable', canceled: true, reason: t("미리보기 요청이 취소되었습니다.") } }
            : { ok: false, error: t("폴더 탐색이 취소되었습니다.") };
          return send({ id: message.id, value });
        }
        const value = await backend.dispatch(message.method, message.args, { signal });
        if (process.env.VIEWER_TRACE_IPC) console.error('service reply', message.id, message.method, value.ok);
        return send({ id: message.id, value });
      } finally { inFlight.delete(message.id); }
    }
  } catch (error) {
    console.error(error);
    if (message?.id) return send({ id: message.id, value: { ok: false, error: error.message } });
  }
}

let inputClosed = false;
async function serve() {
  const active = new Set();
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    let message;
    try { message = JSON.parse(line); } catch (error) { console.error(error); continue; }
    // Native dialog replies must be readable even when all dispatch slots are occupied.
    if (message?.type === 'cancel-request' || message?.nativeId || message?.method === '__shutdown') {
      await handleMessage(message);
      continue;
    }
    const length = line.length;
    if (message?.method !== 'cancel-list' && (active.size >= MAX_ACTIVE_REQUESTS || activeChars + length > MAX_ACTIVE_CHARS)) {
      const rejection = send({ id: message?.id, value: { ok: false, error: t("요청을 처리하지 못했습니다. (오류 코드 {0})", 'SERVICE_BUSY') } });
      if (writes >= MAX_ACTIVE_REQUESTS * 2) await rejection;
      continue;
    }
    const task = handleMessage(message);
    activeChars += length;
    active.add(task);
    task.then(() => { active.delete(task); activeChars -= length; }, error => { console.error(error); process.exit(1); });
    // Enforce an emergency ceiling even for a flood of cancel-list acknowledgements.
    if (active.size >= MAX_ACTIVE_REQUESTS * 2) await task;
  }
  inputClosed = true;
  for (const controller of inFlight.values()) controller.abort();
  for (const request of requests.values()) request.reject(new Error('IPC input closed'));
  requests.clear();
  await (await service)?.shutdown();
  await Promise.all(active);
  await pendingWrite;
  await new Promise(resolve => process.stdout.end(resolve));
}
serve().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
process.on('uncaughtException', error => { console.error(error); process.exit(1); });
