const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);

class Bits {
  constructor() { this.bits = []; }
  unsigned(value, count) { for (let i = count - 1; i >= 0; i--) this.bits.push((value >>> i) & 1); }
  signed(value, count) { this.unsigned(value < 0 ? 2 ** count + value : value, count); }
  bytes() { const bytes = Buffer.alloc(Math.ceil(this.bits.length / 8)); this.bits.forEach((bit, i) => { bytes[i >> 3] |= bit << (7 - (i & 7)); }); return bytes; }
}
const u16 = value => { const bytes = Buffer.alloc(2); bytes.writeUInt16LE(value); return bytes; };
function rect(x1, x2, y1, y2) {
  const count = Math.ceil(Math.log2(Math.max(Math.abs(x1), Math.abs(x2), Math.abs(y1), Math.abs(y2)) + 1)) + 1;
  const bits = new Bits(); bits.unsigned(count, 5); for (const value of [x1, x2, y1, y2]) bits.signed(value, count); return bits.bytes();
}
function tag(id, data = Buffer.alloc(0)) {
  if (data.length < 63) return Buffer.concat([u16(id * 64 + data.length), data]);
  const length = Buffer.alloc(4); length.writeUInt32LE(data.length); return Buffer.concat([u16(id * 64 + 63), length, data]);
}
function swfFixture(compressed = false) {
  const edges = new Bits(); edges.unsigned(1, 4); edges.unsigned(0, 4);
  edges.unsigned(0, 1); edges.unsigned(5, 5); edges.unsigned(1, 5); edges.signed(0, 1); edges.signed(0, 1); edges.unsigned(1, 1);
  for (const [vertical, delta] of [[0, 2400], [1, 1600], [0, -2400], [1, -1600]]) {
    const count = Math.ceil(Math.log2(Math.abs(delta) + 1)) + 1;
    edges.unsigned(1, 1); edges.unsigned(1, 1); edges.unsigned(count - 2, 4); edges.unsigned(0, 1); edges.unsigned(vertical, 1); edges.signed(delta, count);
  }
  edges.unsigned(0, 6);
  const shape = Buffer.concat([u16(1), rect(0, 2400, 0, 1600), Buffer.from([1, 0, 237, 81, 61, 0]), edges.bytes()]);
  const matrix = new Bits(); matrix.unsigned(0, 1); matrix.unsigned(0, 1); matrix.unsigned(12, 5); matrix.signed(1200, 12); matrix.signed(800, 12);
  const body = Buffer.concat([rect(0, 4800, 0, 3200), u16(24 * 256), u16(1), tag(9, Buffer.from([255, 255, 255])), tag(2, shape), tag(26, Buffer.concat([Buffer.from([6]), u16(1), u16(1), matrix.bytes()])), tag(1), tag(0)]);
  const header = Buffer.alloc(8); header.write(compressed ? 'CWS' : 'FWS'); header[3] = 8; header.writeUInt32LE(8 + body.length, 4);
  return Buffer.concat([header, compressed ? require('node:zlib').deflateSync(body) : body]);
}
async function mediaFixtures(folder) {
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, '플래시.swf'), swfFixture());
  await fs.writeFile(path.join(folder, '압축 플래시.swf'), swfFixture(true));
  const psd = require('ag-psd');
  const width = 700, height = 500;
  const pixels = await sharp({ create: { width, height, channels: 4, background: '#60977c' } }).raw().toBuffer();
  const tiny = await sharp({ create: { width: 80, height: 60, channels: 3, background: '#ed513d' } }).jpeg().toBuffer();
  const document = { width, height, imageData: { width, height, data: new Uint8ClampedArray(pixels) }, children: [], imageResources: { thumbnailRaw: { width: 80, height: 60, data: tiny } } };
  await fs.writeFile(path.join(folder, '작은 썸네일이 있는 PSD.psd'), psd.writePsdBuffer(document));
  const fallback = { ...document, imageResources: { ...document.imageResources, versionInfo: { hasRealMergedData: false, writerName: 'Fixture', readerName: 'Fixture', fileVersion: 1 } } };
  await fs.writeFile(path.join(folder, '썸네일만 있는 PSD.psd'), psd.writePsdBuffer(fallback));
  const stacked = Buffer.alloc(80 * 60 * 3 * 2);
  for (let i = 0; i < 80 * 60; i++) { stacked.set([237, 81, 61], i * 3); stacked.set([70, 100, 230], (80 * 60 + i) * 3); }
  await fs.writeFile(path.join(folder, '움직이는 그림.gif'), await sharp(stacked, { raw: { width: 80, height: 120, channels: 3, pageHeight: 60 } }).gif({ delay: [200, 200], loop: 0 }).toBuffer());
  const ffmpeg = require('ffmpeg-static');
  for (const [extension, codec] of [['mp4', 'mpeg4'], ['mov', 'mpeg4'], ['mkv', 'mpeg4'], ['avi', 'mpeg4'], ['wmv', 'wmv2'], ['webm', 'libvpx'], ['flv', 'flv']]) {
    await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'color=c=0xed513d:size=320x180:rate=5', '-t', '2', '-threads', '1', '-c:v', codec, path.join(folder, `영상.${extension}`)], { windowsHide: true, timeout: 20000 });
  }
  // A 0.2-second movie exercises the seek-to-first-frame fallback.
  await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'color=c=0x60977c:size=160x90:rate=5', '-t', '0.2', '-threads', '1', '-c:v', 'mpeg4', path.join(folder, '짧은 영상.mp4')], { windowsHide: true, timeout: 20000 });
  await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'color=c=0xed513d:size=320x180:rate=5', '-vf', 'setsar=2', '-t', '2', '-threads', '1', '-c:v', 'mpeg4', path.join(folder, '넓은 비율.mp4')], { windowsHide: true, timeout: 20000 });
}
module.exports = { mediaFixtures, swfFixture };
if (require.main === module) mediaFixtures(path.resolve('.test-data/media-library')).catch(error => { console.error(error); process.exitCode = 1; });
