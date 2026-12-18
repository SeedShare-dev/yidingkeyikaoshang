// public/lib/docx-export.js — 零依赖生成 .docx（ZIP STORE + OOXML）
// 用途：把题库导出成 Word（题目本 / 答案解析本），方便打印、二次编辑、发给别人。
const encoder = new TextEncoder();

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 极简 ZIP（STORE，无压缩）：Word/WPS 都能正常打开 */
function zipStore(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const f of files) {
    const nameBytes = encoder.encode(f.name);
    const data = typeof f.data === 'string' ? encoder.encode(f.data) : f.data;
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 0, true);
    dv.setUint16(8, 0, true);          // 0 = store
    dv.setUint16(10, 0, true);         // time
    dv.setUint16(12, 0x21, true);      // date (1980-01-01)
    dv.setUint32(14, crc, true);
    dv.setUint32(18, data.length, true);
    dv.setUint32(22, data.length, true);
    dv.setUint16(26, nameBytes.length, true);
    dv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    locals.push(local, data);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x21, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centrals.length, true);
  ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let p = 0;
  for (const chunk of [...locals, ...centrals, end]) { out.set(chunk, p); p += chunk.length; }
  return out;
}

const escXml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

function para(text, style = 'body') {
  const size = { title: 36, h1: 30, h2: 26, body: 21, meta: 18 }[style] || 21; // half-points
  const bold = style === 'title' || style === 'h1' || style === 'h2' ? '<w:b/>' : '';
  const align = style === 'title' ? '<w:jc w:val="center"/>' : '';
  const color = style === 'meta' ? '<w:color w:val="777777"/>' : '';
  const lines = String(text ?? '').split('\n');
  const runs = lines.map((l, i) => `<w:r><w:rPr>${bold}<w:sz w:val="${size}"/>${color}</w:rPr><w:t xml:space="preserve">${escXml(l)}</w:t></w:r>${i < lines.length - 1 ? '<w:r><w:br/></w:r>' : ''}`).join('');
  return `<w:p><w:pPr>${align}<w:spacing w:before="60" w:after="60"/></w:pPr>${runs}</w:p>`;
}

/**
 * 生成 .docx 字节
 * @param {{title?:string, paragraphs?: Array<{text:string, style?:string}>}} doc
 * @returns {Uint8Array}
 */
export function buildDocx({ title = '题库', paragraphs = [] } = {}) {
  const body = [
    ...(title ? [para(title, 'title')] : []),
    ...paragraphs.map((p) => para(typeof p === 'string' ? p : p.text, (p && p.style) || 'body')),
  ].join('');
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  return zipStore([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rels },
    { name: 'word/document.xml', data: document },
  ]);
}

/** 把题目数组排成 Word 段落（题目本 / 解析本两种版式） */
export function questionsToParagraphs(questions, { withAnswer = false } = {}) {
  const out = [];
  (questions || []).forEach((q, i) => {
    const num = q.num != null ? q.num : i + 1;
    out.push({ text: `${num}. ${String(q.prompt || '').trim()}`, style: 'body' });
    for (const o of (q.options || [])) out.push({ text: `    ${o}`, style: 'body' });
    if (withAnswer) {
      out.push({ text: `【答案】${q.answer || '（未收录）'}`, style: 'h2' });
      if (q.analysis) out.push({ text: `【解析】${String(q.analysis).trim()}`, style: 'body' });
    }
    out.push({ text: '', style: 'meta' });
  });
  return out;
}