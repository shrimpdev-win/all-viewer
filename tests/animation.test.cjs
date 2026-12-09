const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { animationFixtures } = require('../scripts/animation-fixtures.cjs');
const { createPreview } = require('../src/preview.cjs');
let root;
before(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'viewer-animation-')); await animationFixtures(root); });
after(async () => { await fs.rm(root, { recursive: true, force: true }); });

test('GIF, WebP and APNG (including .png) keep every encoded frame, timing and loop setting', async () => {
  for (const name of ['01 애니메이션.gif', '02 애니메이션.webp', '03 애니메이션.apng', '04 애니메이션.png']) {
    const file = path.join(root, name), original = await fs.readFile(file);
    const result = await createPreview(file, { native: false, root });
    assert.equal(result.kind, 'image', result.reason);
    assert.equal(result.animated, true, name); assert.equal(result.frames, 2);
    assert.equal(result.width, 80); assert.equal(result.height, 60);
    assert.match(result.source, /애니메이션 재생/);
    const bytes = Buffer.from(result.dataUrl.split(',')[1], 'base64');
    assert.deepEqual(bytes, original, `${name} must not be flattened or re-encoded`);
    if (/gif$|webp$/.test(name)) {
      const metadata = await sharp(bytes, { animated: true }).metadata();
      assert.equal(metadata.pages, 2); assert.deepEqual(metadata.delay, [200, 200]); assert.equal(metadata.loop, 0);
    }
  }
});

test('static images retain the normal preview path and are not marked as animations', async () => {
  const result = await createPreview(path.join(root, '05 정지 이미지.png'), { native: false, root });
  assert.equal(result.kind, 'image'); assert.ok(!result.animated);
  assert.equal(result.width, 320); assert.equal(result.height, 180);
  const file = path.join(root, 'static.gif');
  await fs.writeFile(file, await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } }).gif().toBuffer());
  const gif = await createPreview(file, { native: false, root });
  assert.equal(gif.kind, 'image'); assert.ok(!gif.animated);
});
