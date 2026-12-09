const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const ExcelJS = require('exceljs');
const CFB = require('cfb');
const { zipSync, strToU8 } = require('fflate');

function pdfFixture(title = 'PROJECT PREVIEW') {
  const content = `0.94 0.93 0.98 rg 0 0 600 800 re f\n0.40 0.34 0.85 rg 48 515 504 200 re f\nBT /F1 25 Tf 1 1 1 rg 76 640 Td (${title}) Tj ET\nBT /F1 13 Tf 0.3 0.3 0.4 rg 50 460 Td (Design overview - November 2026) Tj ET\n0.85 0.84 0.92 rg 50 390 500 16 re f 50 355 410 16 re f 50 320 460 16 re f\n0.8 0.75 0.93 rg 50 90 230 170 re f\n0.75 0.83 0.89 rg 300 90 250 170 re f\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`,
  ];
  let text = '%PDF-1.4\n', offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(text)); text += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const start = Buffer.byteLength(text);
  text += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(text);
}

async function createFixtures(root) {
  await fs.mkdir(path.join(root, '01 디자인', '인쇄물'), { recursive: true });
  await fs.mkdir(path.join(root, '02 문서'), { recursive: true });
  await fs.mkdir(path.join(root, '03 빈 폴더'), { recursive: true });
  const art = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="700" height="500"><rect width="700" height="500" fill="#e4e7e0"/><circle cx="515" cy="150" r="115" fill="#acbca4"/><rect x="90" y="120" width="240" height="300" rx="6" fill="#f7f3e8"/><rect x="116" y="155" width="190" height="140" fill="#6a7c67"/><text x="130" y="235" fill="#fff" font-family="sans-serif" font-size="36">STUDIO</text><path d="M132 333h145m-145 25h100m-100 25h128" stroke="#b9bea9" stroke-width="7"/></svg>');
  const png = await sharp(art).png().toBuffer();
  await require('./extended-fixtures.cjs').extendedFixtures(path.join(root, '01 디자인', '확장 형식'), png, art);
  await fs.writeFile(path.join(root, '01 디자인', '브랜드 시안.png'), png);
  await fs.writeFile(path.join(root, '01 디자인', '브랜드 가이드.pdf'), pdfFixture('BRAND GUIDELINES'));
  await fs.writeFile(path.join(root, '01 디자인', '로고.ai'), pdfFixture('STUDIO / IDENTITY'));
  const tiff = await sharp(png).tiff().toBuffer();
  const postscript = Buffer.from('%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 700 500\nshowpage\n');
  const header = Buffer.alloc(30); header.writeUInt32LE(0xc6d3d0c5, 0); header.writeUInt32LE(30, 4); header.writeUInt32LE(postscript.length, 8); header.writeUInt32LE(30 + postscript.length, 20); header.writeUInt32LE(tiff.length, 24); header.writeUInt16LE(0xffff, 28);
  await fs.writeFile(path.join(root, '01 디자인', '인쇄 시안.eps'), Buffer.concat([header, postscript, tiff]));
  // These are extraction fixtures, not full authoring documents.
  await fs.writeFile(path.join(root, '01 디자인', '애니메이션.fla'), zipSync({ 'thumbnail.png': png, 'DOMDocument.xml': strToU8('<DOMDocument width="700" height="500"/>') }));
  await fs.writeFile(path.join(root, '01 디자인', '미리보기 없는 파일.fla'), zipSync({ 'DOMDocument.xml': strToU8('<DOMDocument width="700" height="500"/>') }));
  await fs.writeFile(path.join(root, '01 디자인', '인쇄물', '표지.pdf'), pdfFixture('COVER DESIGN'));
  const hwp = CFB.utils.cfb_new(); CFB.utils.cfb_add(hwp, 'PrvImage', png); CFB.utils.cfb_add(hwp, 'PrvText', Buffer.from('프로젝트 기획안\n브랜드 디자인 및 인쇄물 제작\n진행 일정과 검토 내용을 정리합니다.', 'utf16le'));
  await fs.writeFile(path.join(root, '02 문서', '기획안.hwp'), CFB.write(hwp, { type: 'buffer' }));
  const textHwp = CFB.utils.cfb_new(); CFB.utils.cfb_add(textHwp, 'PrvText', Buffer.from('회의록\n2026년 11월 디자인 검토\n1. 표지 시안 확정\n2. 인쇄 일정 확인\n3. 최종 파일 전달', 'utf16le'));
  await fs.writeFile(path.join(root, '02 문서', '회의록.hwp'), CFB.write(textHwp, { type: 'buffer' }));
  const book = new ExcelJS.Workbook(); const sheet = book.addWorksheet('제작 일정');
  sheet.addRows([['항목', '담당', '진행 상태', '수량', '예산'], ['브랜드 가이드', '디자인팀', '검토 중', 1, 1200000], ['인쇄물 제작', '제작팀', '진행 중', 300, 450000], ['썸네일 정리', '운영팀', '완료', 28, 80000], ['합계', '', '', { formula: 'SUM(D2:D4)', result: 329 }, { formula: 'SUM(E2:E4)', result: 1730000 }]]);
  sheet.getRow(1).eachCell(cell => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF60977C' } }; cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; });
  book.addWorksheet('연락처').addRows([['담당자', '이메일'], ['디자인팀', 'design@example.test']]);
  await book.xlsx.writeFile(path.join(root, '02 문서', '제작 일정.xlsx'));
  await fs.writeFile(path.join(root, '02 문서', '빈 통합문서.xlsx'), await new ExcelJS.Workbook().xlsx.writeBuffer());
  await fs.writeFile(path.join(root, '02 문서', '참고.txt'), '미리보기 지원 대상이 아닌 파일도 목록에 표시됩니다.');
  return root;
}
module.exports = { createFixtures, pdfFixture };
if (require.main === module) createFixtures(path.resolve('.test-data', '샘플 라이브러리')).then(root => console.log(root)).catch(error => { console.error(error); process.exitCode = 1; });
