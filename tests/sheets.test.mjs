// node --test
// The comparison sheet (stores across the top) and .xlsx files: lib/sheets.mjs, used by the app and tools/shelf.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readRows, readXLSX, writeXLSX, fileRows, comparisonRows, toCSV, parseCSV, readDate } from '../lib/sheets.mjs';
import { packRatio } from '../tools/receipt-lib.mjs';
import { observationsFrom } from '../tools/shelf.mjs';

const STORES = [{ id: 'traderjoes', name: "Trader Joe's" }, { id: 'costco', name: 'Costco' }, { id: 'wildfork', name: 'Wild Fork', carries: ['Meat & fish'] }];
const ING = { eggs: ['Eggs, pasture-raised', 'Dairy & eggs', 'dozen', 'past'], beef: ['Beef', 'Meat & fish', '16 oz', 'grass'] };
const CAT = { STORES, ING, packRatio };
const NOW = '2026-12-08';
const HEAD = ['item_id', 'item', "Trader Joe's price", "Trader Joe's pack", "Trader Joe's seen_on", 'Costco price', 'Costco pack', 'Costco seen_on', 'Wild Fork price', 'Wild Fork last'];
const read = (...rows) => readRows('s.csv', [HEAD, ...rows], CAT, NOW);

test('a comparison row gives one price per store, compared per catalog pack', () => {
  const r = read(['eggs', 'Eggs', '4.49', '', '2026-12-06', '9', '24 ct', '12/7/2026', 'n/a', '']);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.prices.map(p => [p.sid, p.price, p.pack, p.ratio, p.date]), [['traderjoes', 4.49, 'dozen', 1, '2026-12-06'], ['costco', 9, '24 ct', 2, '2026-12-07']]);
});

test('S or sale marks a sale price, none or a dash marks not sold here, n/a where the aisle is not stocked is ignored', () => {
  const r = read(['eggs', '', '3.99 S', '', '', 'none', '', '', 'n/a', ''], ['beef', '', '-', '', '', '7.5 sale', '2 lb', '', '8', '$12.00 old']);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.prices.map(p => [p.id, p.sid, p.price, p.on_sale]), [['eggs', 'traderjoes', 3.99, true], ['beef', 'costco', 7.5, true], ['beef', 'wildfork', 8, false]]);
  assert.deepEqual(r.none.map(n => [n.id, n.sid]), [['eggs', 'costco'], ['beef', 'traderjoes']]);
});

test('the grey "last" column is reference only and never read as a price', () => {
  assert.deepEqual(read(['beef', '', '', '', '', '', '', '', '', '6.99 · Nov 5']).prices, []);
});

test('comparison rows that cannot be checked are listed with the store, never guessed', () => {
  const r = read(['eggs', '', '?', '', '', '5', 'bunch', '', '4', ''], ['nope', '', '1', '', '', '', '', '', '', ''], ['', 'note', '2', '', '', '', '', '', '', '']);
  assert.equal(r.prices.length, 0);
  assert.deepEqual(r.problems, [
    "s.csv row 2 (Trader Joe's): can't read price \"?\"",
    's.csv row 2 (Costco): can\'t compare pack "bunch" with dozen; use oz or a count',
    "s.csv row 2 (Wild Fork): Wild Fork doesn't stock Dairy & eggs",
    "s.csv row 3 (Trader Joe's): unknown item \"nope\"",
    's.csv row 4: prices but no item_id',
  ]);
});

test('store columns match by name or id, ignoring case and curly apostrophes; unknown stores are reported', () => {
  const r = readRows('s.csv', [['item_id', 'TRADER JOE’S price', 'costco price', 'Aldi price'], ['eggs', '4', '5', '6']], CAT, NOW);
  assert.deepEqual(r.prices.map(p => p.sid), ['traderjoes', 'costco']);
  assert.match(r.problems[0], /"aldi price" doesn't name a Fare store/);
});

test('Excel date serials are read as dates', () => {
  assert.equal(readDate('46363', NOW), '2026-12-07');
  assert.equal(readDate('46400', NOW), null);
});

test('the downloaded comparison sheet round-trips through .xlsx and CSV', async () => {
  const items = Object.entries(ING).map(([id, d]) => ({ id, d }));
  const rows = comparisonRows(items, STORES, (it, sid) => sid === 'costco' && it.id === 'eggs' ? { price: '9', pack: '24 ct', seen_on: '2026-12-01', last: '$4.50 / dozen · Nov 5' } : null, r => r);
  const back = await readXLSX(writeXLSX(rows, { freeze: { rows: 1, cols: 2 } }));
  assert.deepEqual(back, parseCSV(toCSV(rows)));
  assert.deepEqual(back[0].slice(0, 6), ['item_id', 'item', 'aisle', 'must_be', 'compare_per', "Trader Joe's price"]);
  const r = readRows('s.xlsx', back, CAT, NOW);
  assert.deepEqual([r.problems, r.prices.map(p => [p.id, p.sid, p.price, p.pack])], [[], [['eggs', 'costco', 9, '24 ct']]]);
});

test('an .xlsx saved by a spreadsheet app (shared strings, numbers, deflate) is read', async () => {
  // Built by hand the way Excel and Google Sheets write it: shared strings, numeric cells, skipped cells, compressed parts.
  const { deflateRawSync } = await import('node:zlib');
  const enc = s => new TextEncoder().encode(s);
  const files = {
    'xl/workbook.xml': '<workbook xmlns:r="r"><sheets><sheet name="S" sheetId="1" r:id="rId7"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId7" Type="ws" Target="worksheets/sheet3.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>item_id</t></si><si><t>Costco price</t></si><si><r><t>eg</t></r><r><t>gs</t></r></si><si><t>Costco seen_on</t></si></sst>',
    'xl/worksheets/sheet3.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c><c r="D1" t="s"><v>3</v></c></row>'
      + '<row r="3"><c r="A3" t="s"><v>2</v></c><c r="C3"><v>6.2899999999999991</v></c><c r="D3" s="5"><v>46363</v></c></row></sheetData></worksheet>',
  };
  const parts = [], central = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = enc(name), d = deflateRawSync(enc(text)), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt32LE(d.length, 18); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(d.length, 20); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    parts.push(h, n, d); central.push(c, n); off += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(central.length / 2, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  const rows = await fileRows('Fare prices.xlsx', new Uint8Array(Buffer.concat([...parts, cd, e])));
  assert.deepEqual(rows, [['item_id', '', 'Costco price', 'Costco seen_on'], [], ['eggs', '', '6.29', '46363']]);
  const r = readRows('x', rows, CAT, NOW);
  assert.deepEqual(r.prices.map(p => [p.price, p.date]), [[6.29, '2026-12-07']]);
});

test('a photo is pointed to the Claude Code route instead of being read', async () => {
  await assert.rejects(fileRows('IMG_2041.jpg', new Uint8Array([0xFF, 0xD8, 0xFF])), /photos of a price sheet are read in a Claude Code session/);
});

test('shelf.mjs logs comparison-sheet prices as manual shelf prices', () => {
  const o = observationsFrom('s.csv', [HEAD, ['eggs', '', '', '', '', '9', '24 ct', '2026-12-07', '', '']], { STORES, ING }, NOW).observations[0];
  assert.deepEqual([o.id, o.price, o.store_pack, o.provenance, o.purchased_on], ['shelf-eggs-costco-2026-12-07', 4.5, '24 ct', 'manual', '2026-12-07']);
});
