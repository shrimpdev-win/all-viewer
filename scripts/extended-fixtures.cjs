const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { zipSync, strToU8 } = require('fflate');
const { DatabaseSync } = require('node:sqlite');

function flaFixture() {
  // A real XFL timeline with no embedded preview, a late first keyframe, and a library symbol.
  const shape = '<DOMShape><fills><FillStyle index="1"><SolidColor color="#ed513d"/></FillStyle></fills><edges><Edge fillStyle1="1" edges="! 0 0 | 2400 0 | 2400 1600 | 0 1600 | 0 0"/></edges></DOMShape>';
  const symbol = `<DOMSymbolItem xmlns="http://ns.adobe.com/xfl/2008/" name="Red"><timeline><DOMTimeline name="Red"><layers><DOMLayer name="Artwork"><frames><DOMFrame index="0" duration="1"><elements>${shape}</elements></DOMFrame></frames></DOMLayer></layers></DOMTimeline></timeline></DOMSymbolItem>`;
  const document = '<DOMDocument xmlns="http://ns.adobe.com/xfl/2008/" width="240" height="160" frameRate="24" backgroundColor="#ffffff"><symbols><Include href="Red.xml"/></symbols><timelines><DOMTimeline name="Scene 1"><layers><DOMLayer name="Art"><frames><DOMFrame index="0" duration="4"><elements/></DOMFrame><DOMFrame index="4" duration="20"><Actionscript><script><![CDATA[globalThis.flaScriptExecuted = true;]]></script></Actionscript><elements><DOMSymbolInstance libraryItemName="Red" symbolType="graphic"><matrix><Matrix tx="60" ty="40"/></matrix></DOMSymbolInstance></elements></DOMFrame></frames></DOMLayer></layers></DOMTimeline></timelines></DOMDocument>';
  return zipSync({ 'DOMDocument.xml': strToU8(document), 'LIBRARY/Red.xml': strToU8(symbol) });
}

async function clipFixture(target, png, { large = false } = {}) {
  const databasePath = `${target}.fixture.sqlite`;
  const db = new DatabaseSync(databasePath);
  try { db.exec('DROP TABLE IF EXISTS CanvasPreview; CREATE TABLE CanvasPreview(MainId INTEGER, ImageData BLOB)'); db.prepare('INSERT INTO CanvasPreview VALUES (1, ?)').run(png); }
  finally { db.close(); }
  const database = await fs.readFile(databasePath); await fs.unlink(databasePath);
  const chunk = (tag, size) => { const header = Buffer.alloc(16); header.write(tag); header.writeBigUInt64BE(BigInt(size), 8); return header; };
  const externalSize = large ? 70 * 1024 * 1024 : 0;
  const offset = 24 + (large ? 16 + externalSize : 0);
  const header = Buffer.alloc(24); header.write('CSFCHUNK'); header.writeBigUInt64BE(BigInt(offset + 16 + database.length + 16), 8); header.writeBigUInt64BE(24n, 16);
  const file = await fs.open(target, 'w');
  try {
    await file.write(header, 0, header.length, 0);
    if (large) await file.write(chunk('CHNKExta', externalSize), 0, 16, 24);
    await file.write(chunk('CHNKSQLi', database.length), 0, 16, offset);
    await file.write(database, 0, database.length, offset + 16);
    await file.write(chunk('CHNKFoot', 0), 0, 16, offset + 16 + database.length);
  } finally { await file.close(); }
}

async function extendedFixtures(folder, png, svg) {
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, '장면 직접 렌더링.fla'), flaFixture());
  const psd = require('ag-psd');
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const doc = { width: info.width, height: info.height, imageData: { width: info.width, height: info.height, data: new Uint8ClampedArray(data) }, children: [] };
  await fs.writeFile(path.join(folder, '합성 이미지.psd'), psd.writePsdBuffer(doc));
  await fs.writeFile(path.join(folder, '대형 문서.psb'), psd.writePsdBuffer(doc, { psb: true }));
  await clipFixture(path.join(folder, '클립스튜디오.clip'), png);
  await fs.writeFile(path.join(folder, '벡터.svg'), svg);
  await fs.writeFile(path.join(folder, '압축 벡터.svgz'), require('node:zlib').gzipSync(svg));
  await fs.writeFile(path.join(folder, '크리타.kra'), zipSync({ 'mergedimage.png': png }));
  await fs.writeFile(path.join(folder, '오픈래스터.ora'), zipSync({ 'mergedimage.png': png }));
  for (const format of ['jpeg', 'webp', 'gif', 'tiff', 'avif']) await fs.writeFile(path.join(folder, `이미지.${format}`), await sharp(png).toFormat(format).toBuffer());
  const tgaHeader = Buffer.alloc(18); tgaHeader[2] = 10; tgaHeader.writeUInt16LE(8, 12); tgaHeader.writeUInt16LE(8, 14); tgaHeader[16] = 24; tgaHeader[17] = 32;
  await fs.writeFile(path.join(folder, '압축 이미지.tga'), Buffer.concat([tgaHeader, Buffer.from([0xbf, 30, 80, 220])]));
  const icoHeader = Buffer.alloc(22); icoHeader.writeUInt16LE(1, 2); icoHeader.writeUInt16LE(1, 4); icoHeader[6] = 64; icoHeader[7] = 64; icoHeader.writeUInt16LE(1, 10); icoHeader.writeUInt16LE(32, 12);
  const icon = await sharp(png).resize(64, 64).png().toBuffer(); icoHeader.writeUInt32LE(icon.length, 14); icoHeader.writeUInt32LE(22, 18);
  await fs.writeFile(path.join(folder, '아이콘.ico'), Buffer.concat([icoHeader, icon]));
}
module.exports = { extendedFixtures, flaFixture, clipFixture };
