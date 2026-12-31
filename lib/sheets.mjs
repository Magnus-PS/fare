// Price sheets, shared by the app (index.html loads this at boot) and tools/shelf.mjs. Plain ESM, no dependencies.
// Format and rules: docs/RECEIPTS.md section 11. Two layouts are read:
//   long: one row per item per store (columns store, item_id, price, pack, on_sale, none_here, seen_on, ...), the single-store sheets
//   wide: the comparison sheet, one row per item with each store across the top ("Trader Joe's price", "... pack", "... seen_on", "... last")
// Files can be CSV or .xlsx (Excel, Google Sheets, Numbers). A row that can't be read is listed with the reason, never guessed.

export const LONG_COLS = ['store', 'item_id', 'item', 'aisle', 'must_be', 'compare_per', 'known_price', 'known_date', 'price', 'pack', 'on_sale', 'none_here', 'seen_on', 'notes'];
const LONG_REQUIRED = ['store', 'item_id', 'price', 'pack', 'on_sale', 'none_here', 'seen_on'];
export const WIDE_FIXED = ['item_id', 'item', 'aisle', 'must_be', 'compare_per'];
export const WIDE_PER_STORE = ['price', 'pack', 'seen_on', 'last'];

// ---------- CSV ----------
export function parseCSV(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const csvCell = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
export const toCSV = rows => rows.map(r => r.map(c => csvCell(c && typeof c === 'object' ? c.v : c)).join(',')).join('\n');

// ---------- Zip (just enough for .xlsx) ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };

// Stored (uncompressed) zip; sheets are small, so compression isn't worth the code.
function zip(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let off = 0;
  for (const [name, text] of files) {
    const n = enc.encode(name), d = enc.encode(text), crc = crc32(d);
    const h = new DataView(new ArrayBuffer(30));
    [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, 0, 2], [12, 0x21, 2], [14, crc, 4], [18, d.length, 4], [22, d.length, 4], [26, n.length, 2], [28, 0, 2]]
      .forEach(([o, v, s]) => s === 4 ? h.setUint32(o, v, true) : h.setUint16(o, v, true));
    const c = new DataView(new ArrayBuffer(46));
    [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, 0, 2], [14, 0x21, 2], [16, crc, 4], [20, d.length, 4], [24, d.length, 4], [28, n.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, off, 4]]
      .forEach(([o, v, s]) => s === 4 ? c.setUint32(o, v, true) : c.setUint16(o, v, true));
    parts.push(new Uint8Array(h.buffer), n, d);
    central.push(new Uint8Array(c.buffer), n);
    off += 30 + n.length + d.length;
  }
  const size = central.reduce((t, p) => t + p.length, 0), e = new DataView(new ArrayBuffer(22));
  [[0, 0x06054b50, 4], [8, files.length, 2], [10, files.length, 2], [12, size, 4], [16, off, 4]].forEach(([o, v, s]) => s === 4 ? e.setUint32(o, v, true) : e.setUint16(o, v, true));
  const all = [...parts, ...central, new Uint8Array(e.buffer)], out = new Uint8Array(all.reduce((t, p) => t + p.length, 0));
  let p = 0; for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}

async function unzip(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), dec = new TextDecoder(), files = {};
  let e = bytes.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip file');
  let p = v.getUint32(e + 16, true);
  for (let i = 0, n = v.getUint16(e + 10, true); i < n; i++) {
    const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nl)), lo = v.getUint32(p + 42, true);
    p += 46 + nl + xl + cl;
    if (!/\.(xml|rels)$/.test(name)) continue;
    const start = lo + 30 + v.getUint16(lo + 26, true) + v.getUint16(lo + 28, true), raw = bytes.subarray(start, start + csize);
    if (method === 0) files[name] = dec.decode(raw);
    else if (method === 8) files[name] = await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
  }
  return files;
}

// ---------- .xlsx ----------
const xmlEsc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const xmlText = s => s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (_, e) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[e.toLowerCase()] ?? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1))));
const colName = i => { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
const colIndex = s => [...s].reduce((t, c) => t * 26 + c.charCodeAt(0) - 64, 0) - 1;

// Cells are strings or numbers, or {v, s} with a style: 1 header, 2 reference (grey), 3 aisle band, 4 fill-in box.
// opts: {widths: [n...], freeze: {rows, cols}, sheet: 'Prices'}
export function writeXLSX(rows, opts = {}) {
  const { widths = [], freeze, sheet = 'Prices' } = opts;
  const cells = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((c, ci) => {
    const { v, s } = c && typeof c === 'object' ? c : { v: c, s: 0 };
    const ref = colName(ci) + (ri + 1), st = s ? ` s="${s}"` : '';
    if (v === '' || v == null) return s ? `<c r="${ref}"${st}/>` : '';
    return typeof v === 'number' ? `<c r="${ref}"${st}><v>${v}</v></c>` : `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const pane = freeze ? `<pane xSplit="${freeze.cols}" ySplit="${freeze.rows}" topLeftCell="${colName(freeze.cols)}${freeze.rows + 1}" activePane="bottomRight" state="frozen"/>` : '';
  const cols = widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook ${ns}><sheets><sheet name="${xmlEsc(sheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><i/><sz val="10"/><color rgb="FF6B7A70"/><name val="Calibri"/></font></fonts>'
      + '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE2EEE6"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF1F4F1"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFBEA"/></patternFill></fill></fills>'
      + '<borders count="2"><border/><border><left style="thin"><color rgb="FFC9D3CC"/></left><right style="thin"><color rgb="FFC9D3CC"/></right><top style="thin"><color rgb="FFC9D3CC"/></top><bottom style="thin"><color rgb="FFC9D3CC"/></bottom></border></borders>'
      + '<cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="5"><xf/>'
      + '<xf fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf>'
      + '<xf fontId="2" borderId="1" applyFont="1" applyBorder="1"/><xf fontId="1" fillId="3" applyFont="1" applyFill="1"/><xf fillId="4" borderId="1" applyFill="1" applyBorder="1"/></cellXfs></styleSheet>'],
    ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet ${ns}><sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>${cols}<sheetData>${cells}</sheetData></worksheet>`],
  ]);
}

// The first worksheet as rows of strings. Numbers come back as their shortest text (6.29, not 6.2899999999999991).
export async function readXLSX(bytes) {
  const f = await unzip(bytes);
  const rel = (f['xl/workbook.xml'] || '').match(/<sheet\b[^>]*\br:id="([^"]+)"/), rels = f['xl/_rels/workbook.xml.rels'] || '';
  let target = rel && (rels.match(new RegExp(`<Relationship\\b[^>]*Id="${rel[1]}"[^>]*Target="([^"]+)"`)) || rels.match(new RegExp(`<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="${rel[1]}"`)) || [])[1];
  target = target ? (target.startsWith('/') ? target.slice(1) : 'xl/' + target) : Object.keys(f).find(k => /^xl\/worksheets\/[^/]+\.xml$/.test(k));
  const xml = f[target];
  if (!xml) throw new Error('no worksheet in this file');
  const runs = s => [...s.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => xmlText(m[1])).join('');
  const shared = [...(f['xl/sharedStrings.xml'] || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => runs(m[1]));
  const rows = [];
  for (const m of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = +((m[1].match(/\br="(\d+)"/) || [])[1] || rows.length + 1) - 1, row = [];
    for (const c of (m[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = (c[1].match(/\br="([A-Z]+)\d+"/) || [])[1], t = (c[1].match(/\bt="(\w+)"/) || [])[1], body = c[2] || '';
      const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let val = '';
      if (t === 's') val = shared[+v] ?? '';
      else if (t === 'inlineStr') val = runs(body);
      else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
      else if (v != null) val = t === 'str' || t === 'e' || isNaN(+v) ? xmlText(v) : String(+(+v).toPrecision(12));
      row[ref ? colIndex(ref) : row.length] = val;
    }
    rows[r] = Array.from(row, x => x ?? '');
  }
  return Array.from(rows, x => x ?? []);
}

// Any uploaded file as rows. CSV and .xlsx are read; anything else gets a reason the person can act on.
export async function fileRows(name, bytes) {
  if (bytes[0] === 0x50 && bytes[1] === 0x4B) return readXLSX(bytes);
  if (/\.(png|jpe?g|heic|heif|webp|gif|pdf)$/i.test(name) || (bytes[0] === 0xFF && bytes[1] === 0xD8) || (bytes[0] === 0x89 && bytes[1] === 0x50))
    throw new Error('is a photo; photos of a price sheet are read in a Claude Code session, then checked (docs/RECEIPTS.md, "Photo of a price sheet")');
  if (/\.(xls|numbers|ods)$/i.test(name)) throw new Error('use File > Download (or Export) as .xlsx or .csv');
  return parseCSV(new TextDecoder().decode(bytes));
}

// ---------- Reading values ----------
export const readFlag = v => { const s = v.trim().toLowerCase(); return ['', 'n', 'no', 'false', '0'].includes(s) ? false : ['y', 'yes', 'true', 'x', '1'].includes(s) ? true : null; };
export const readPrice = v => { const s = v.replace(/[$,\s]/g, ''); return /^(\d+(\.\d*)?|\.\d+)$/.test(s) && +s > 0 ? +s : null; };
// YYYY-MM-DD, the M/D/YYYY Sheets often exports, or an Excel date serial. Null when it isn't a real date, or is in the future.
export function readDate(v, now) {
  const s = v.trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/), y, mo, d;
  if (m) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})$/))) [mo, d, y] = [+m[1], +m[2], +m[3] < 100 ? 2000 + +m[3] : +m[3]];
  else if (/^\d{5}$/.test(s)) { const t = new Date(Date.UTC(1899, 11, 30) + +s * 864e5); [y, mo, d] = [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()]; }
  else return null;
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  const iso = t.toISOString().slice(0, 10);
  return iso > now ? null : iso;
}
// A comparison-sheet price cell: "6.29", "$6.29", "6.29 S" or "6.29 sale" (on sale), "none" or "-" (not sold here), "n/a".
const NONE_WORDS = new Set(['none', '-', '–', '—', 'n/a', 'na', 'no']);
function wideCell(v) {
  const s = v.trim();
  if (!s) return { price: '', sale: '', none: '' };
  if (NONE_WORDS.has(s.toLowerCase())) return { price: '', sale: '', none: 'y' };
  const m = s.match(/^(.*?)\s*(?:s|sale)$/i);
  return m && m[1] ? { price: m[1], sale: 'y', none: '' } : { price: s, sale: '', none: '' };
}

// Header "Trader Joe's price" -> {sid: 'traderjoes', field: 'price'}. A store matches by name or id, ignoring case.
function wideColumns(head, STORES) {
  const cols = [], unknown = [];
  head.forEach((h, i) => {
    const m = h.match(/^(.+?)[\s_]+(price|pack|seen[\s_]?on|last)$/);
    if (!m) return;
    const label = m[1].trim(), s = STORES.find(s => s.id.toLowerCase() === label || s.name.toLowerCase() === label);
    if (s) cols.push({ i, sid: s.id, field: m[2].replace(/[\s_]/, '_').replace('seenon', 'seen_on') });
    else if (m[2] === 'price') unknown.push(h);
  });
  return { cols, unknown };
}

// Rows (from CSV or .xlsx) into prices. cat: {STORES, ING, packRatio}. Store ids and catalog item ids decide each price.
// Returns {prices: [{sid, id, price, pack, ratio, on_sale, date, datedToday, notes}], none: [{sid, id, date}], problems: [...]}
export function readRows(name, rows, cat, now) {
  const { STORES, ING, packRatio } = cat;
  const head = (rows[0] || []).map(h => String(h).trim().toLowerCase().replace(/[\u2018\u2019]/g, "'")), out = { prices: [], none: [], problems: [] };
  const records = [];
  if (head.includes('store') || !head.includes('item_id')) {
    const missing = LONG_REQUIRED.filter(c => !head.includes(c));
    if (missing.length) { out.problems.push(`${name}: not a Fare price sheet (missing ${missing.join(', ')})`); return out; }
    rows.slice(1).forEach((cells, i) => {
      if (!cells.some(c => String(c).trim())) return;
      const get = c => String(cells[head.indexOf(c)] ?? '').trim();
      records.push({ where: `${name} row ${i + 2}`, store: get('store'), item_id: get('item_id'), price: get('price'), pack: get('pack'), on_sale: get('on_sale'), none_here: get('none_here'), seen_on: get('seen_on'), notes: get('notes') });
    });
  } else {
    const { cols, unknown } = wideColumns(head, STORES), idc = head.indexOf('item_id');
    if (idc < 0 || !cols.some(c => c.field === 'price')) { out.problems.push(`${name}: not a Fare price sheet (missing store price columns, like "Costco price")`); return out; }
    unknown.forEach(h => out.problems.push(`${name}: column "${h}" doesn't name a Fare store, so it was skipped`));
    const sids = [...new Set(cols.map(c => c.sid))];
    rows.slice(1).forEach((cells, i) => {
      const get = (sid, f) => { const c = cols.find(c => c.sid === sid && c.field === f); return c ? String(cells[c.i] ?? '').trim() : ''; };
      const id = String(cells[idc] ?? '').trim(), filled = sids.filter(s => get(s, 'price'));
      if (!id) { if (filled.length) records.push({ where: `${name} row ${i + 2}`, error: 'prices but no item_id' }); return; }
      for (const sid of sids) {
        const raw = get(sid, 'price'), pack = get(sid, 'pack'), seen = get(sid, 'seen_on');
        if (!raw) continue; // a pack or date with no price changes nothing
        const c = wideCell(raw);
        records.push({ where: `${name} row ${i + 2} (${STORES.find(s => s.id === sid).name})`, store: sid, item_id: id, price: c.price, pack, on_sale: c.sale, none_here: c.none, seen_on: seen, notes: '', wide: true });
      }
    });
  }
  for (const r of records) {
    const bad = msg => { out.problems.push(`${r.where}: ${msg}`); };
    if (r.error) { bad(r.error); continue; }
    const store = STORES.find(s => s.id === r.store), d = ING[r.item_id], none = readFlag(r.none_here);
    if (!store) { bad(`unknown store "${r.store}"`); continue; }
    if (!d) { bad(`unknown item "${r.item_id}"`); continue; }
    if (none === null) { bad(`can't read none_here "${r.none_here}"; use y or leave it blank`); continue; }
    if (none && r.price) { bad(`${d[0]} has a price and none_here; keep one`); continue; }
    if (store.carries && !store.carries.includes(d[1])) { if (r.price) bad(`${store.name} doesn't stock ${d[1]}`); else if (none && !r.wide) bad(`${store.name} doesn't stock ${d[1]}`); continue; }
    if (!none && !r.price) continue;
    const date = r.seen_on ? readDate(r.seen_on, now) : now;
    if (!date) { bad(`can't use date "${r.seen_on}"; use a past date like 2026-11-08`); continue; }
    if (none) { out.none.push({ sid: r.store, id: r.item_id, date }); continue; }
    const price = readPrice(r.price), on_sale = readFlag(r.on_sale), pack = r.pack || d[2], ratio = packRatio(pack, d[2]);
    if (price == null) { bad(`can't read price "${r.price}"`); continue; }
    if (on_sale === null) { bad(`can't read on_sale "${r.on_sale}"; use y or leave it blank`); continue; }
    if (!ratio) { bad(`can't compare pack "${pack}" with ${d[2]}; use oz or a count`); continue; }
    out.prices.push({ sid: r.store, id: r.item_id, price, pack, ratio, on_sale, date, datedToday: !r.seen_on, notes: r.notes });
  }
  return out;
}

// ---------- The comparison sheet ----------
// items: [{id, d: [name, aisle, compare_per, rule]}] in display order. stores: [{id, name, carries}].
// cell(item, sid) -> {last: 'text for reference', price, pack, seen_on, sale} for what's already known (all optional).
// mustBe(rule) -> label. Returns rows with styles for writeXLSX; toCSV reads the same rows.
export function comparisonRows(items, stores, cell, mustBe) {
  const head = [...WIDE_FIXED, ...stores.flatMap(s => WIDE_PER_STORE.map(f => `${s.name} ${f}`))].map(v => ({ v, s: 1 }));
  const rows = [head];
  for (const it of items) {
    const row = [it.id, it.d[0], it.d[1], mustBe(it.d[3]), it.d[2]];
    for (const s of stores) {
      if (s.carries && !s.carries.includes(it.d[1])) { row.push({ v: 'n/a', s: 2 }, { v: '', s: 2 }, { v: '', s: 2 }, { v: '', s: 2 }); continue; }
      const c = cell(it, s.id) || {};
      row.push({ v: c.price ? (c.sale ? `${c.price} S` : c.price) : c.none ? 'none' : '', s: 4 }, { v: c.pack || '', s: 4 }, { v: c.seen_on || '', s: 4 }, { v: c.last || '', s: 2 });
    }
    rows.push(row);
  }
  return rows;
}
export const comparisonWidths = stores => [14, 30, 13, 16, 11, ...stores.flatMap(() => [10, 10, 12, 20])];
