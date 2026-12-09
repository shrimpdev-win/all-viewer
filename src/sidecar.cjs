// Private stdin/stdout IPC. No TCP port, HTTP server, or browser filesystem API.
const readline = require('node:readline');
const { once } = require('node:events');
const { t } = require('./i18n.cjs');
const { createService } = require('./service.cjs');
const MAX_ACTIVE_REQUESTS = 128;
let nextId = 1, service;
const requests = new Map();
const inFlight = new Map();
const serialize = (_key, value) => value instanceof Uint8Array || value?.type === 'Buffer'
  ? { __bytes: Buffer.from(value.data || value).toString('base64') } : value;
let pendingWrite = Promise.resolve();
function send(value) {
  pendingWrite = pendingWrite.then(async () => {
    if (!process.stdout.write(JSON.stringify(value, serialize) + '\n')) await once(process.stdout, 'drain');
  });
  return pendingWrite;
}
// Keep diagnostics off the protocol stream.
console.log = (...args) => console.error(...args);
function native(method, args) {
  if (inputClosed) return Promise.reject(new Error('IPC input closed'));
  return new Promise((resolve, reject) => {
    const nativeId = nextId++;
    if (process.env.VIEWER_TRACE_IPC) console.error('native request', nativeId, method);
    requests.set(nativeId, { resolve, reject });
    send({ nativeId, method, args }).catch(reject);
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
        const value = await (await service).dispatch(message.method, message.args, { signal: controller.signal });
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
    await pendingWrite;
    let message;
    try { message = JSON.parse(line); } catch (error) { console.error(error); continue; }
    // Native dialog replies must be readable even when all dispatch slots are occupied.
    if (message?.type === 'cancel-request' || message?.nativeId || message?.method === 'cancel-list' || message?.method === '__shutdown') {
      await handleMessage(message);
      continue;
    }
    if (active.size >= MAX_ACTIVE_REQUESTS) {
      await send({ id: message?.id, value: { ok: false, error: t("요청을 처리하지 못했습니다. (오류 코드 {0})", 'SERVICE_BUSY') } });
      continue;
    }
    const task = handleMessage(message);
    active.add(task);
    task.then(() => active.delete(task), error => { console.error(error); process.exit(1); });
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
