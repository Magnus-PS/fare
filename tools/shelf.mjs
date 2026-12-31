#!/usr/bin/env node
// Log prices from filled-in price sheets (docs/RECEIPTS.md section 11). No API calls.
//   node tools/shelf.mjs <sheet.csv|sheet.xlsx> [more ...]    log them
//   node tools/shelf.mjs --check <sheet> [more ...]           show what would be logged, write nothing (review step)
//   node tools/shelf.mjs prompt                               print the transcription prompt for a photo of a printed sheet
// Both layouts are read: the comparison sheet (stores across the top) and the single-store sheets. Prices go to
// local/observations.json as provenance "manual", then data/prices.json is rebuilt. Re-running is safe: one item, store
// and date is one price, and the latest file replaces it. Reading rules live in lib/sheets.mjs, shared with the app.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packRatio } from './receipt-lib.mjs';
import { run as derivePrices } from './derive-prices.mjs';
import { parseCSV, readRows, fileRows } from '../lib/sheets.mjs';

export { parseCSV };
const ROOT = new URL('..', import.meta.url);
const round2 = n => Math.round(n * 100) / 100;
const localToday = () => new Date().toLocaleDateString('en-CA');

// Rows into observations. Blank price means no change. Anything that can't be checked is listed in `problems`, never guessed.
export function observationsFrom(name, rows, catalog, today = localToday()) {
  const r = readRows(name, rows, { ...catalog, packRatio }, today);
  return {
    none: r.none.length, problems: r.problems,
    observations: r.prices.map(x => ({
      id: `shelf-${x.id}-${x.sid}-${x.date}${x.on_sale ? '-sale' : ''}`, ingredient_id: x.id, description: x.notes ? `Shelf price: ${x.notes}` : 'Shelf price', store_id: x.sid,
      price: round2(x.price / x.ratio), pack: catalog.ING[x.id][2], store_pack: x.pack, purchased_on: x.date, logged_on: today,
      provenance: 'manual', on_sale: x.on_sale, needs_review: false, entered: x.price,
    })),
  };
}
// One CSV sheet's text into observations (kept for the tests and for scripts).
export const readSheet = (name, text, catalog, today) => {
  const r = observationsFrom(name, parseCSV(text), catalog, today);
  r.observations.forEach(o => delete o.entered);
  return r;
};

// New rows replace an earlier file's row with the same id; everything else in the log is untouched.
export function merge(existing, incoming) {
  const ids = new Set(incoming.map(o => o.id));
  return [...existing.filter(o => !ids.has(o.id)), ...incoming];
}

export function promptText(catalog) {
  const names = catalog.STORES.map(s => s.name).join(', ');
  return `Transcribe this photo of a printed Fare price sheet into CSV. Copy what is handwritten; do not infer anything.

Output one CSV in a code block and nothing else. Header row:
item_id,<Store> price,<Store> pack,<Store> seen_on   (repeat the three columns for each store column on the sheet, left to right)
Use each store's name exactly as printed in the column header (one of: ${names}).

One row per printed item row, in the printed order:
- item_id: the small code printed under the item name (like "grdbeef"). Copy it exactly.
- price: the handwritten price only, as a plain number (6.29). If the price is marked as a sale (an "S", "sale" or a circle), write it as "6.29 S". If the person wrote NONE, a dash or crossed the box out, write "none". Leave it blank if the box is empty.
- pack: the handwritten pack size (like "32 oz", "2 lb", "24 ct"), blank if none is written.
- seen_on: the date written in that store's header, as YYYY-MM-DD, on every row where that store has a price or "none". Blank if no date is written.
- If any handwriting is unclear, write "?" in that cell instead of guessing. Never use the grey "last" prices printed on the sheet; they are old prices, not what was written.
- Leave out rows where nothing is written for any store, and the "n/a" boxes.

Save the reply as local/sheets/<date>-sheet.csv, then run: node tools/shelf.mjs --check local/sheets/<date>-sheet.csv`;
}

async function main() {
  const args = process.argv.slice(2), catalog = JSON.parse(readFileSync(new URL('data/catalog.json', ROOT), 'utf8'));
  if (args[0] === 'prompt') { console.log(promptText(catalog)); return; }
  const check = args.includes('--check'), files = args.filter(a => a !== '--check');
  if (!files.length) { console.log('usage: node tools/shelf.mjs [--check] <sheet.csv|sheet.xlsx> [more ...]  |  node tools/shelf.mjs prompt'); process.exit(1); }
  const added = [], problems = [];
  let none = 0;
  for (const f of files) {
    let rows;
    try { rows = await fileRows(basename(f), new Uint8Array(readFileSync(f))); } catch (e) { problems.push(`${f}: ${e.code === 'ENOENT' ? "can't read this file" : e.message}`); continue; }
    const r = observationsFrom(basename(f), rows, catalog);
    added.push(...r.observations); problems.push(...r.problems); none += r.none;
  }
  if (check) {
    // The review step: compare each line with the sheet (or photo) before logging.
    const name = id => catalog.ING[id][0], store = id => catalog.STORES.find(s => s.id === id).name;
    console.log(`Would log ${added.length} shelf prices (nothing written):`);
    for (const o of added) console.log(`  ${name(o.ingredient_id).padEnd(34)} ${store(o.store_id).padEnd(13)} $${o.entered.toFixed(2)} for ${o.store_pack.padEnd(10)} -> $${o.price.toFixed(2)} per ${o.pack.padEnd(8)} ${o.purchased_on}${o.on_sale ? '  on sale' : ''}`);
    if (none) console.log(`${none} marked none here (those marks stay in the app; upload the sheet there too).`);
    if (problems.length) console.log(`${problems.length} ${problems.length === 1 ? 'problem' : 'problems'} to fix in the file first:\n  ${problems.join('\n  ')}`);
    return;
  }
  added.forEach(o => delete o.entered);
  if (added.length) {
    const log = new URL('local/observations.json', ROOT);
    mkdirSync(new URL('local/', ROOT), { recursive: true });
    writeFileSync(log, JSON.stringify(merge(existsSync(log) ? JSON.parse(readFileSync(log, 'utf8')) : [], added), null, 2) + '\n');
  }
  console.log(`Logged ${added.length} shelf prices to local/observations.json.`);
  if (none) console.log(`Skipped ${none} none_here rows: those marks stay in the app, so upload the sheet there too.`);
  if (problems.length) console.log(`Skipped ${problems.length} with problems:\n  ${problems.join('\n  ')}`);
  if (added.length) derivePrices();
  if (!added.length && problems.length) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
