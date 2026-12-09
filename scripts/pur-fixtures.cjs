const fs = require('node:fs/promises');
function qstring(value) {
  const text = Buffer.from(value, 'utf16le').swap16(), size = Buffer.alloc(4); size.writeUInt32BE(text.length);
  return Buffer.concat([size, text]);
}
function purHeader(image, databaseSize = 36864) {
  const location = Buffer.alloc(12); location.writeBigUInt64BE(BigInt(databaseSize), 4);
  const size = Buffer.alloc(4); size.writeUInt32BE(image.length);
  return Buffer.concat([qstring('2.1'), location, qstring('2.1.3'), qstring('0'.repeat(32)), size, image]);
}
async function writePur(filePath, image, databaseSize = 36864) {
  const header = purHeader(image, databaseSize), prefix = Buffer.alloc(header.length);
  prefix.write('SQLite format 3\0');
  const file = await fs.open(filePath, 'w');
  try {
    await file.truncate(databaseSize + header.length);
    await file.write(header, 0, header.length, 0);
    await file.write(prefix, 0, prefix.length, databaseSize);
  } finally { await file.close(); }
}
function legacyPur(image, second = image) {
  const header = Buffer.alloc(224); qstring('1.10').copy(header); header.writeUInt16BE(2, 12); header.writeUInt16BE(2, 14);
  const bytes = Buffer.concat([header, image, second]); bytes.writeBigUInt64BE(BigInt(bytes.length), 16);
  return bytes;
}
module.exports = { qstring, purHeader, writePur, legacyPur };
