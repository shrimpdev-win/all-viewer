const { t } = require('./i18n.cjs');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { parentPort } = require('node:worker_threads');
const run = promisify(execFile);

// The service tracks active child PIDs so it can also reap them on worker termination.
function trackPreviewChild(pid, running) {
  if (pid) parentPort?.postMessage({ type: 'archive-process', pid, running });
}

function trackWorkerChild(pid, running) {
  if (pid) parentPort?.postMessage({ type: 'worker-process', pid, running });
}

async function runPreviewCommand(executable, args, options) {
  const task = run(executable, args, { windowsHide: true, timeout: 12000, killSignal: 'SIGKILL', ...options });
  const pid = task.child.pid;
  const closed = new Promise(resolve => task.child.once('close', resolve));
  trackPreviewChild(pid, true);
  try { return await task; }
  finally {
    await closed;
    trackPreviewChild(pid, false);
  }
}

async function videoPreview(filePath, imageResult, { signal } = {}) {
  const executable = require('ffmpeg-static');
  if (!executable) throw new Error(t("영상 미리보기 엔진을 찾지 못했습니다."));
  // Avoid black opening slates where possible; very short movies fall back to frame 1.
  for (const seconds of [1, 0]) {
    try {
      const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-max_alloc', '134217728', '-threads', '2',
        '-filter_threads', '1', '-protocol_whitelist', 'file,pipe',
        '-format_whitelist', 'mov,matroska,webm,avi,asf,flv,mpeg,mpegts,ogg,m4v,h264,hevc',
        '-probesize', '8388608', '-analyzeduration', '3000000', '-ss', String(seconds), '-i', filePath,
        '-map', '0:v:0', '-an', '-sn', '-dn', '-frames:v', '1',
        '-vf', "scale='max(2,trunc(min(1280,1280*dar)/2)*2)':'max(2,trunc(min(1280,1280/dar)/2)*2)',setsar=1",
        '-threads', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'];
      const { stdout } = await runPreviewCommand(executable, args, { signal, maxBuffer: 12 * 1024 * 1024, encoding: 'buffer' });
      if (stdout.length) return await imageResult(stdout, t("영상 썸네일 · {0}", seconds ? t("시작 1초 지점") : t("첫 프레임")));
    } catch (error) {
      signal?.throwIfAborted();
      if (error.killed) break;
      // A seek past the end of the movie may still leave a usable first frame.
    }
  }
  throw new Error(t("영상 프레임을 읽지 못했습니다. 코덱·손상 여부를 확인해 주세요."));
}
module.exports = { videoPreview, runPreviewCommand, trackPreviewChild, trackWorkerChild };
