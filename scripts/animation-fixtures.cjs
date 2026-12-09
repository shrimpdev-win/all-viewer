const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { execFile } = require('node:child_process');
const run = require('node:util').promisify(execFile);

async function animationFixtures(folder) {
  await fs.mkdir(path.join(folder, '00 하위폴더'), { recursive: true });
  const width = 80, height = 60;
  const pixels = Buffer.alloc(width * height * 3 * 2);
  for (let i = 0; i < width * height; i++) {
    pixels.set([237, 81, 61], i * 3);
    pixels.set([70, 100, 230], (width * height + i) * 3);
  }
  const input = () => sharp(pixels, { raw: { width, height: height * 2, channels: 3, pageHeight: height } });
  const gif = path.join(folder, '01 애니메이션.gif'), apng = path.join(folder, '03 애니메이션.apng');
  await fs.writeFile(gif, await input().gif({ delay: [200, 200], loop: 0 }).toBuffer());
  await fs.writeFile(path.join(folder, '02 애니메이션.webp'), await input().webp({ lossless: true, delay: [200, 200], loop: 0 }).toBuffer());
  await run(require('ffmpeg-static'), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', gif, '-plays', '0', '-f', 'apng', apng], { windowsHide: true, timeout: 20000 });
  await fs.copyFile(apng, path.join(folder, '04 애니메이션.png'));
  await fs.writeFile(path.join(folder, '05 정지 이미지.png'), await sharp({ create: { width: 320, height: 180, channels: 4, background: '#60977c' } }).png().toBuffer());
  await fs.rm(path.join(folder, '06 미리보기 없는 파일.txt'), { force: true });
  await fs.writeFile(path.join(folder, '06 미리보기 없는 파일.bin'), 'unsupported preview');
}
module.exports = { animationFixtures };
