const fs = require('node:fs/promises');
const path = require('node:path');
const { runPreviewCommand } = require('./video-preview.cjs');
const { t } = require('./i18n.cjs');

const MAX_PLAYBACK = 16 * 1024 * 1024;
const WAVE_SECONDS = 2 * 60 * 60;
const WAVE_RATE = 4000;
const formats = new Map([
  ['wav', ['wav', 'audio/wav']], ['mp3', ['mp3', 'audio/mpeg']],
  ['ogg', ['ogg', 'audio/ogg']], ['opus', ['ogg', 'audio/opus']],
  ['flac', ['flac', 'audio/flac']], ['m4a', ['mov', 'audio/mp4']], ['aac', ['aac', 'audio/aac']],
]);
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function audioError() {
  return new Error(t("오디오 파형을 읽지 못했습니다. 파일 형식이나 손상 여부를 확인해 주세요."));
}

function readMetadata(log) {
  const time = /^\s*Duration: (\d{1,8}):(\d{2}):(\d{2}(?:\.\d+)?)/m.exec(log);
  const duration = time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : null;
  const stream = /^ {2}Stream #0:\d+[^\r\n]*?: Audio: ([^\r\n]+)/m.exec(log)?.[1] || '';
  const audio = /,\s*(\d+) Hz,\s*([^,\r\n]+)/.exec(stream);
  let channels = null;
  if (audio) {
    const layout = audio[2].trim().split(/[ (]/, 1)[0];
    const mask = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(layout);
    const explicit = /^(\d+) channels?\b/.exec(audio[2]);
    if (mask) channels = Number(mask[1]) + Number(mask[2]) + Number(mask[3] || 0);
    else if (explicit) channels = Number(explicit[1]);
    else channels = ({ mono: 1, stereo: 2, quad: 4, hexagonal: 6, octagonal: 8 })[layout] || null;
  }
  let durationText = '—';
  if (duration !== null) {
    const seconds = Math.floor(duration);
    const fields = [Math.floor(seconds / 60) % 60, seconds % 60];
    if (seconds >= 3600) fields.unshift(Math.floor(seconds / 3600));
    durationText = fields.map(value => String(value).padStart(2, '0')).join(':');
  }
  const codec = /^[\w.-]+/.exec(stream)?.[0] || '—';
  return { duration, durationText, sampleRate: audio ? Number(audio[1]) : null, channels, codec };
}

async function audioPreview(filePath, ext = path.extname(filePath), { includeAudio = true, signal } = {}) {
  signal?.throwIfAborted();
  const format = ext.replace(/^\./, '').toLowerCase();
  const options = formats.get(format);
  if (!options) throw audioError();
  const [demuxer, mime] = options;
  const executable = require('ffmpeg-static');
  if (!executable) throw new Error(t("오디오 미리보기 엔진을 찾지 못했습니다."));
  const absolute = path.resolve(filePath);
  const stat = await fs.stat(absolute);
  if (!stat.isFile() || !stat.size) throw audioError();
  // showwavespic buffers its input until EOF. Keep a reduced mono envelope with
  // a sample budget; rectifying first retains energy above the envelope rate.
  const filter = '[0:a:0]aformat=channel_layouts=mono,aeval=abs(val(0)):c=mono,' +
    `aformat=sample_fmts=s16:sample_rates=${WAVE_RATE}:channel_layouts=mono,` +
    `atrim=end_sample=${WAVE_RATE * WAVE_SECONDS},asetnsamples=n=2048:p=0,apad=whole_len=900,` +
    'showwavespic=s=900x220:colors=#6658df|#9f94f0:scale=sqrt[wave]';
  const args = ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'info', '-max_alloc', '134217728',
    '-threads', '2', '-filter_complex_threads', '1', '-protocol_whitelist', 'file,pipe',
    '-format_whitelist', demuxer, '-f', demuxer, '-max_streams', '32', '-probesize', '8388608',
    '-analyzeduration', '3000000', '-t', String(WAVE_SECONDS)];
  if (demuxer === 'mov') args.push('-enable_drefs', '0', '-use_absolute_path', '0');
  args.push('-i', absolute, '-filter_complex', filter, '-map', '[wave]', '-frames:v', '1',
    '-map_metadata', '-1', '-threads', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1');
  let output;
  try {
    output = await runPreviewCommand(executable, args, {
      signal, timeout: 25000, maxBuffer: 2 * 1024 * 1024, encoding: 'buffer',
    });
  } catch { signal?.throwIfAborted(); throw audioError(); }
  if (!output.stdout.subarray(0, 8).equals(png)) throw audioError();
  const meta = readMetadata(output.stderr.toString('utf8'));
  const notes = [];
  let audioDataUrl = null;
  if (includeAudio && stat.size <= MAX_PLAYBACK) {
    const handle = await fs.open(absolute, 'r');
    try {
      const bytes = Buffer.allocUnsafe(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        signal?.throwIfAborted();
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) throw audioError();
        offset += bytesRead;
      }
      const current = await handle.stat();
      if (current.size !== stat.size || current.mtimeMs !== stat.mtimeMs) throw audioError();
      audioDataUrl = `data:${mime};base64,${bytes.toString('base64')}`;
    } finally { await handle.close(); }
  } else if (includeAudio) notes.push(t("16MB를 초과하는 오디오는 파형만 표시합니다."));
  if (meta.duration === null || meta.duration > WAVE_SECONDS) notes.push(t("파형은 처음 두 시간까지 표시합니다."));
  return {
    kind: 'audio', waveformDataUrl: `data:image/png;base64,${output.stdout.toString('base64')}`,
    audioDataUrl, ...meta, source: t("{0} 오디오 파형", meta.codec),
    ...(notes.length ? { note: notes.join(' ') } : {}),
  };
}

module.exports = { audioPreview };
