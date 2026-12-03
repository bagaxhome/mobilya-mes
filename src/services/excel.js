'use strict';
/**
 * Excel/CSV okuma ve kolon eşleştirme.
 *  - .xlsx  → ExcelJS
 *  - .xls   → SheetJS (eski BIFF formatı)
 *  - .csv   → yerleşik ayrıştırıcı (; , veya TAB ayırıcı, UTF-8 / Windows-1254 kodlama)
 * Başlık satırı ilk 15 satır içinde otomatik bulunur; kolon adları Türkçe karakter,
 * büyük/küçük harf ve boşluktan bağımsız eşleştirilir.
 */
const ExcelJS = require('exceljs');
const { AppError } = require('../errors');

const MAX_ROWS = 5000;

/** Kolon eş anlamlıları (normalize edilmiş halleri). */
const COLUMN_ALIASES = {
  sku: ['urunkodu', 'sku', 'stokkodu', 'kod', 'malzemekodu', 'urunkod', 'stokkod', 'barkod', 'urunbarkodu'],
  name: ['modelvaryant', 'modelvaryantadi', 'model', 'urunadi', 'urun', 'modeladi', 'varyant', 'urunaciklamasi', 'stokadi'],
  qty: ['adet', 'miktar', 'cikisadedi', 'cikacakadet', 'talepadedi', 'sevkadedi', 'siparisadedi', 'cikmasigerekenadet', 'istenenadet'],
  customer: ['musteri', 'musteribayi', 'bayi', 'alici', 'musteriadi', 'unvan', 'cari', 'cariadi', 'musteriunvani'],
  order_no: ['siparisno', 'siparis', 'siparisnumarasi', 'siparisnu'],
  carrier: ['kargo', 'kargofirmasi', 'nakliye', 'nakliyefirmasi', 'tasiyici', 'kargosirketi'],
};
const COLUMN_LABELS = { sku: 'Ürün Kodu (SKU)', name: 'Model / Varyant', qty: 'Adet', customer: 'Müşteri / Bayi', order_no: 'Sipariş No', carrier: 'Kargo Firması' };

function norm(s) {
  return String(s ?? '').toLocaleLowerCase('tr')
    .replace(/ı/g, 'i').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's').replace(/ö/g, 'o').replace(/ç/g, 'c')
    .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
}

function cellText(v) {
  if (v == null) return '';
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map(t => t.text).join('');
    if ('result' in v) return cellText(v.result);
    if (v.text != null) return String(v.text);
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    if (v.error) return '';
  }
  return String(v);
}

// ---------------- Dosya okuma → 2B dizi ----------------
async function readXlsx(buf) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf); } catch { throw new AppError('Excel dosyası açılamadı. Dosya bozuk veya şifreli olabilir; .xlsx olarak yeniden kaydedip deneyin.'); }
  const ws = wb.worksheets.find(w => w.rowCount > 0) || wb.worksheets[0];
  if (!ws) throw new AppError('Excel dosyasında çalışma sayfası bulunamadı.');
  const rows = [];
  ws.eachRow({ includeEmpty: true }, (row, n) => {
    const vals = [];
    for (let c = 1; c <= row.cellCount; c++) vals.push(cellText(row.getCell(c).value).trim());
    rows[n - 1] = vals;
  });
  return Array.from(rows, r => r || []);
}

function readXls(buf) {
  const XLSX = require('xlsx');
  let wb;
  try { wb = XLSX.read(buf, { type: 'buffer', cellDates: true, dense: true }); } catch { throw new AppError('.xls dosyası okunamadı. Dosyayı .xlsx olarak kaydedip yeniden yükleyin.'); }
  const ws = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' }).map(r => r.map(c => String(c).trim()));
}

function decodeText(buf) {
  let s = buf.toString('utf8');
  if (s.includes('�')) s = new TextDecoder('windows-1254').decode(buf); // Türkçe Excel'in ANSI CSV çıktısı
  return s.replace(/^﻿/, '');
}

function parseCsv(text) {
  const first = text.split(/\r?\n/).find(l => l.trim()) || '';
  const delim = [';', '\t', ','].map(d => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cur.trim()); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur.trim()); rows.push(row); row = []; cur = '';
    } else cur += ch;
  }
  if (cur || row.length) { row.push(cur.trim()); rows.push(row); }
  return rows;
}

async function readTable(buf, fileName) {
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  if (!buf?.length) throw new AppError('Yüklenen dosya boş.');
  if (ext === 'xlsx' || ext === 'xlsm') return readXlsx(buf);
  if (ext === 'xls') return readXls(buf);
  if (ext === 'csv' || ext === 'txt') return parseCsv(decodeText(buf));
  throw new AppError(`Desteklenmeyen dosya türü ".${ext}". Lütfen .xlsx, .xls veya .csv yükleyin.`);
}

// ---------------- Başlık ve kolon eşleştirme ----------------
function detectColumns(rows) {
  for (let r = 0; r < Math.min(rows.length, 15); r++) {
    const headers = rows[r] || [];
    const map = {};
    headers.forEach((h, idx) => {
      const n = norm(h);
      if (!n) return;
      for (const [key, aliases] of Object.entries(COLUMN_ALIASES)) {
        if (map[key] !== undefined) continue;
        if (aliases.includes(n)) { map[key] = idx; return; }
      }
    });
    // kısmi eşleşme (ör. "Ürün Kodu / SKU", "Çıkış Adedi (adet)")
    headers.forEach((h, idx) => {
      const n = norm(h);
      if (!n || Object.values(map).includes(idx)) return;
      for (const [key, aliases] of Object.entries(COLUMN_ALIASES)) {
        if (map[key] === undefined && aliases.some(a => a.length >= 4 && n.includes(a))) { map[key] = idx; return; }
      }
    });
    if (map.sku !== undefined && map.qty !== undefined) return { headerRow: r, map, headers };
  }
  const sample = (rows.find(r => r && r.some(Boolean)) || []).filter(Boolean).slice(0, 12);
  const missing = [];
  const anyMap = {};
  for (const h of sample) for (const [k, a] of Object.entries(COLUMN_ALIASES)) if (a.includes(norm(h))) anyMap[k] = true;
  if (!anyMap.sku) missing.push('"Ürün Kodu" (SKU)');
  if (!anyMap.qty) missing.push('"Adet"');
  throw new AppError(
    `Zorunlu kolon(lar) bulunamadı: ${missing.join(' ve ') || '"Ürün Kodu" ve "Adet"'}. ` +
    `Dosyada okunan başlıklar: ${sample.length ? sample.map(s => `"${s}"`).join(', ') : '(boş)'}. ` +
    'Kabul edilen başlık örnekleri — Ürün Kodu: "Ürün Kodu", "SKU", "Stok Kodu"; Adet: "Adet", "Miktar", "Çıkış Adedi". ' +
    'Örnek şablonu Mutabakat ekranından indirebilirsiniz.', 422);
}

/** Satırları doğrular. Hatalı satırlar atlanır ve uyarı listesine eklenir. */
function extractRows(rows) {
  const { headerRow, map, headers } = detectColumns(rows);
  const out = []; const warnings = [];
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const get = k => (map[k] === undefined ? '' : String(row[map[k]] ?? '').trim());
    const sku = get('sku'); const qtyRaw = get('qty');
    const excelRow = r + 1;
    if (!row.some(c => String(c ?? '').trim())) continue; // boş satır
    if (['toplam', 'geneltoplam', 'total'].includes(norm(sku))) continue; // alt toplam satırları
    if (!sku) { warnings.push({ row: excelRow, message: 'Ürün kodu boş — satır atlandı.' }); continue; }
    const qn = Number(qtyRaw.replace(/\s|adet/gi, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
    if (!qtyRaw) { warnings.push({ row: excelRow, sku, message: 'Adet boş — satır atlandı.' }); continue; }
    if (!Number.isFinite(qn)) { warnings.push({ row: excelRow, sku, message: `Adet sayısal değil ("${qtyRaw}") — satır atlandı.` }); continue; }
    if (qn <= 0) { warnings.push({ row: excelRow, sku, message: `Adet 0 veya negatif (${qtyRaw}) — satır atlandı.` }); continue; }
    if (!Number.isInteger(qn)) { warnings.push({ row: excelRow, sku, message: `Adet tam sayı değil (${qtyRaw}) — satır atlandı.` }); continue; }
    out.push({ row: excelRow, sku, name: get('name'), qty: qn, customer: get('customer'), order_no: get('order_no'), carrier: get('carrier') });
    if (out.length > MAX_ROWS) throw new AppError(`Dosyada ${MAX_ROWS} satırdan fazla kayıt var. Lütfen listeyi bölerek yükleyin.`);
  }
  if (!out.length) throw new AppError('Dosyada işlenebilir geçerli satır bulunamadı.' + (warnings.length ? ' İlk hata: ' + `Satır ${warnings[0].row}: ${warnings[0].message}` : ''), 422);
  const columnMap = Object.fromEntries(Object.entries(map).map(([k, i]) => [COLUMN_LABELS[k], headers[i]]));
  return { rows: out, warnings, columnMap };
}

// ---------------- Dışa aktarım yardımcıları ----------------
/** sheets: [{ name, columns:[{header,key,width,numFmt}], rows:[{}] , title }] */
async function buildWorkbook(sheets, { title } = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Mobilya MES';
  wb.created = new Date();
  for (const sh of sheets) {
    const ws = wb.addWorksheet(sh.name.slice(0, 31), { views: [{ state: 'frozen', ySplit: sh.title ? 2 : 1 }] });
    let headerRowNo = 1;
    if (sh.title || title) {
      ws.addRow([sh.title || title]).font = { bold: true, size: 13 };
      headerRowNo = 2;
    }
    ws.addRow(sh.columns.map(c => c.header));
    const hr = ws.getRow(headerRowNo);
    hr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    hr.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E78' } }; c.alignment = { vertical: 'middle', wrapText: true }; });
    sh.columns.forEach((c, i) => { ws.getColumn(i + 1).width = c.width || 16; if (c.numFmt) ws.getColumn(i + 1).numFmt = c.numFmt; });
    for (const r of sh.rows) {
      const row = ws.addRow(sh.columns.map(c => r[c.key] ?? ''));
      if (sh.rowFill) { const f = sh.rowFill(r); if (f) row.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: f } }; }); }
    }
    if (sh.rows.length) ws.autoFilter = { from: { row: headerRowNo, column: 1 }, to: { row: headerRowNo, column: sh.columns.length } };
  }
  return wb.xlsx.writeBuffer();
}

module.exports = { readTable, extractRows, detectColumns, buildWorkbook, norm, parseCsv, COLUMN_ALIASES, COLUMN_LABELS };
