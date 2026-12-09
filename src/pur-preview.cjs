const { t } = require('./i18n.cjs');
const fs = require('node:fs/promises');
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_IMAGE = 32 * 1024 * 1024;

// Qt QString/QByteArray lengths are byte counts, in big endian order.
// 2.1 envelope: https://github.com/Vacyyyy/pur-2-file-format/blob/main/FORMAT.md
// Legacy header: https://github.com/FyorDev/PureRef-format/blob/main/pur.hexpat
async function purPreview(filePath, imageResult) {
  const file = await fs.open(filePath, 'r');
  try {
    const size = (await file.stat()).size;
    let cursor = 0;
    async function read(length, position = cursor) {
      if (!Number.isSafeInteger(position) || position < 0 || length < 0 || length > MAX_IMAGE || position + length > size) throw new Error(t("PUR 파일의 미리보기 구조가 잘못되었거나 잘렸습니다."));
      const buffer = Buffer.alloc(length);
      for (let done = 0; done < length;) {
        const { bytesRead } = await file.read(buffer, done, length - done, position + done);
        if (!bytesRead) throw new Error(t("PUR 파일을 끝까지 읽지 못했습니다."));
        done += bytesRead;
      }
      cursor = position + length;
      return buffer;
    }
    async function string() {
      const length = (await read(4)).readUInt32BE();
      if (length === 0xffffffff) return '';
      if (length > 256 || length % 2) throw new Error(t("PUR 버전 정보를 읽을 수 없습니다."));
      return (await read(length)).swap16().toString('utf16le');
    }
    const version = await string(), versionEnd = cursor;
    if (/^2\.\d+(?:\.\d+)?$/.test(version)) {
      await read(4);
      const databaseSize = Number((await read(8)).readBigUInt64BE());
      await string(); // Application version, variable length.
      await string(); // Checksum. Reading only the thumbnail does not verify the entire database.
      const length = (await read(4)).readUInt32BE();
      if (!length || length === 0xffffffff) throw new Error(t("저장된 장면 썸네일이 없습니다. PureRef에서 장면 썸네일 생성을 켜고 다시 저장해 주세요."));
      if (length > MAX_IMAGE || !Number.isSafeInteger(databaseSize) || databaseSize < cursor + length || databaseSize + cursor + length !== size) throw new Error(t("PUR 장면 미리보기의 크기 또는 파일 구조가 올바르지 않습니다."));
      const result = await imageResult(await read(length), t("PureRef {0} · 저장된 장면 미리보기", version));
      return { ...result, note: t("저장된 장면 썸네일 해상도로 표시합니다. 원본 보드 전체 해상도는 PureRef의 장면 내보내기를 사용하세요.") };
    }
    if (!/^1\.\d+(?:\.\d+)?$/.test(version)) throw new Error(t("지원하지 않는 PUR 저장 버전입니다: {0}", version || t("알 수 없음")));
    const counts = await read(4);
    if (!counts.readUInt16BE(2)) throw new Error(t("이 구형 PUR 파일에는 내장 이미지가 없습니다."));
    // Legacy files contain individual PNGs, not a composite board thumbnail.
    const start = versionEnd + 212;
    const prefix = await read(12, start);
    const skip = prefix.subarray(0, 8).equals(PNG) ? 0 : prefix.subarray(4, 12).equals(PNG) ? 4 : -1;
    if (skip < 0) throw new Error(t("구형 PUR의 첫 내장 PNG를 읽지 못했습니다. PureRef에서 최신 형식으로 다시 저장해 주세요."));
    const imageStart = start + skip;
    let end = imageStart + 8, chunks = 0;
    while (end - imageStart < MAX_IMAGE && chunks++ < 100000) {
      const header = await read(8, end), length = header.readUInt32BE(), type = header.toString('ascii', 4);
      if (chunks === 1 && (type !== 'IHDR' || length !== 13)) throw new Error(t("구형 PUR 내장 PNG 헤더가 잘못되었습니다."));
      if (length > MAX_IMAGE || end + length + 12 > size || end + length + 12 - imageStart > MAX_IMAGE) break;
      end += length + 12;
      if (type === 'IEND') {
        if (length !== 0) break;
        const result = await imageResult(await read(end - imageStart, imageStart), t("PureRef {0} · 첫 내장 이미지", version));
        return { ...result, note: t("구형 PUR의 첫 이미지입니다. 보드의 배치·다른 이미지·메모는 포함하지 않습니다. 장면 전체는 PureRef에서 내보내세요.") };
      }
    }
    throw new Error(t("구형 PUR 내장 이미지가 잘렸거나 처리 크기를 넘습니다."));
  } finally { await file.close(); }
}

module.exports = { purPreview };
