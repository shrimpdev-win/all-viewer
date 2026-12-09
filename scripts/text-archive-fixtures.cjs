const fs = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFile } = require('node:child_process');
const run = require('node:util').promisify(execFile);
const sharp = require('sharp');
const { zipSync } = require('fflate');
const { path7z } = require('7zip-bin-full');
const { pdfFixture } = require('./fixtures.cjs');

// A minimal stored RAR4 archive, containing our own bytes; no WinRAR dependency.
function storedRar(name, bytes) {
  function header(type, flags, body) {
    const result = Buffer.alloc(7 + body.length);
    result[2] = type; result.writeUInt16LE(flags, 3); result.writeUInt16LE(result.length, 5); body.copy(result, 7);
    result.writeUInt16LE(zlib.crc32(result.subarray(2)) & 0xffff, 0); return result;
  }
  const filename = Buffer.from(name), file = Buffer.alloc(25 + filename.length);
  file.writeUInt32LE(bytes.length, 0); file.writeUInt32LE(bytes.length, 4); file[8] = 2;
  file.writeUInt32LE(zlib.crc32(bytes), 9); file[17] = 20; file[18] = 0x30;
  file.writeUInt16LE(filename.length, 19); file.writeUInt32LE(0x20, 21); filename.copy(file, 25);
  return Buffer.concat([Buffer.from('526172211a0700', 'hex'), header(0x73, 0, Buffer.alloc(6)), header(0x74, 0x8000, file), bytes, header(0x7b, 0, Buffer.alloc(0))]);
}

async function textArchiveFixtures(root) {
  await fs.mkdir(root, { recursive: true });
  const text = '올 뷰어 텍스트 미리보기\n한글과 English, 숫자 123을 읽습니다.\n<script>globalThis.textScriptExecuted = true</script>\n';
  await fs.writeFile(path.join(root, '01 한글.txt'), text);
  await fs.writeFile(path.join(root, '02 문서.md'), '# 문서 제목\n\n마크다운 원문도 읽습니다.');
  await fs.writeFile(path.join(root, '03 UTF16.txt'), Buffer.concat([Buffer.from([255, 254]), Buffer.from(text, 'utf16le')]));
  await fs.writeFile(path.join(root, '04 CP949.txt'), Buffer.from([0xbe, 0xc8, 0xb3, 0xe7, 0xc7, 0xcf, 0xbc, 0xbc, 0xbf, 0xe4]));
  await fs.writeFile(path.join(root, '05 빈 파일.txt'), '');
  await fs.writeFile(path.join(root, 'README'), '확장자가 없는 텍스트도 표시합니다.');
  const red = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#ed513d' } }).png().toBuffer();
  const blue = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#4664e6' } }).png().toBuffer();
  const zip = async (name, entries) => fs.writeFile(path.join(root, name), zipSync(entries));
  await zip('10 이미지.zip', { '00 실행.exe': Buffer.from('not a preview'), '그림/10 나중.png': blue, '그림/2 먼저.png': red });
  await zip('11 텍스트.zip', { '문서/1 안내.txt': Buffer.from(text), '문서/2 이미지.png': red });
  await zip('12 PDF.zip', { '문서/표지.pdf': pdfFixture('ARCHIVED PDF') });
  await zip('13 지원 없음.zip', { 'program.exe': Buffer.from('not previewable') });
  await zip('14 손상 건너뛰기.zip', { '01 broken.png': Buffer.from('broken'), '02 good.png': red });
  await zip('15 경로 검사.zip', { '../01 탈출.png': blue, '/02 absolute.png': blue, 'C:/03 drive.png': blue, '04 safe.png': red });
  await zip('16 이름 검사.zip', { '01 [cover].png': red, '02 다른.png': blue });
  const content = path.join(root, '압축 원본'); await fs.mkdir(content, { recursive: true });
  await fs.writeFile(path.join(content, '01 표지.png'), red); await fs.writeFile(path.join(content, '02 안내.txt'), text);
  for (const [name, type, extra] of [['17 이미지.7z', '7z', []], ['18 이미지.tar', 'tar', []], ['19 암호.zip', 'zip', ['-psecret']], ['20 암호.7z', '7z', ['-psecret', '-mhe=on']]]) {
    const destination = path.join(root, name);
    await fs.rm(destination, { force: true });
    await run(path7z, ['a', `-t${type}`, '-y', ...extra, destination, '.'], { cwd: content, windowsHide: true, timeout: 15000 });
  }
  await fs.writeFile(path.join(root, '21 이미지.tgz'), zlib.gzipSync(await fs.readFile(path.join(root, '18 이미지.tar'))));
  await fs.writeFile(path.join(root, '22 텍스트.rar'), storedRar('notes.txt', Buffer.from(text)));
  await fs.writeFile(path.join(root, '23 손상.zip'), 'broken archive');
  const stacked = Buffer.alloc(80 * 60 * 3 * 2);
  for (let i = 0; i < 80 * 60; i++) { stacked.set([237, 81, 61], i * 3); stacked.set([70, 100, 230], (80 * 60 + i) * 3); }
  const gif = await sharp(stacked, { raw: { width: 80, height: 120, channels: 3, pageHeight: 60 } }).gif({ delay: [200, 200], loop: 0 }).toBuffer();
  await zip('24 애니메이션.zip', { '움직이는 그림.gif': gif });
  await fs.writeFile(path.join(root, '25 이미지.rar'), storedRar('cover.png', red));
}
module.exports = { textArchiveFixtures, storedRar };
