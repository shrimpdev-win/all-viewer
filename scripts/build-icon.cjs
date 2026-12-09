const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');

module.exports = async function buildIcon() {
  const sizes = [16, 32, 48, 64, 128, 256];
  const source = path.join(__dirname, '../assets/icon.svg');
  const images = await Promise.all(sizes.map(size => sharp(source).resize(size, size).png().toBuffer()));
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, index) => {
    const position = 6 + index * 16;
    header[position] = size === 256 ? 0 : size; header[position + 1] = header[position];
    header.writeUInt16LE(1, position + 4); header.writeUInt16LE(32, position + 6);
    header.writeUInt32LE(images[index].length, position + 8); header.writeUInt32LE(offset, position + 12);
    offset += images[index].length;
  });
  await fs.writeFile(path.join(__dirname, '../assets/icon.ico'), Buffer.concat([header, ...images]));
  await fs.writeFile(path.join(__dirname, '../assets/icon.png'), images.at(-1));
};
