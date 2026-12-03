'use strict';
/**
 * Raporlar: yönetici paneli, Excel ve PDF dışa aktarımları.
 * Tarih/saat biçimi: DD.MM.YYYY HH:mm (Europe/Istanbul), sayılar tr-TR.
 */
const path = require('path');
const PDFDocument = require('pdfkit');
const { buildWorkbook } = require('./excel');
const { STAGE_LABELS } = require('./reconcile');
const { stockSummary } = require('./warehouse');
const { withFlow, stepsOf, groupLogs } = require('./production');

const TZ = 'Europe/Istanbul';
const FONT = path.join(__dirname, '..', '..', 'assets', 'fonts', 'DejaVuSans.ttf');
const FONT_B = path.join(__dirname, '..', '..', 'assets', 'fonts', 'DejaVuSans-Bold.ttf');

function fmtDT(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const p = Object.fromEntries(new Intl.DateTimeFormat('tr-TR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(d).map(x => [x.type, x.value]));
  return `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}`;
}
function fmtD(ymd) { if (!ymd) return ''; const [y, m, d] = ymd.slice(0, 10).split('-'); return `${d}.${m}.${y}`; }
const fmtN = n => Number(n || 0).toLocaleString('tr-TR', { maximumFractionDigits: 2 });

/** İstanbul saatine göre bugünün başlangıcı (UTC ISO). */
function todayStartIso(daysAgo = 0) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(Date.now() - daysAgo * 864e5)).map(x => [x.type, x.value]));
  // Türkiye sabit UTC+3
  return new Date(`${p.year}-${p.month}-${p.day}T00:00:00+03:00`).toISOString();
}

const STATUS_TR = { HAZIR: 'Depoda Hazır', KISMI: 'Kısmi Stok', YOK: 'Depoda Yok', TANIMSIZ: 'Tanımsız Ürün' };

// ---------------- PANEL ----------------
function dashboard(db) {
  const t0 = todayStartIso();
  const stations = db.prepare('SELECT * FROM stations ORDER BY seq').all();
  const openWos = db.prepare(`SELECT w.*, p.sku FROM work_orders w JOIN products p ON p.id=w.product_id WHERE w.status IN ('PLANLANDI','URETIMDE')`).all();
  const load = Object.fromEntries(stations.map(s => [s.code, { pending: 0, jobs: 0, in_progress: 0 }]));
  const seen = new Set(), seenRun = new Set();   // "İş" = iş emri sayısı (parça adımı sayısı değil)
  for (const wo of openWos) {
    for (const s of withFlow(wo, stepsOf(db, wo.id))) {
      if (s.pending <= 0) continue;
      const L = load[s.station_code], k = `${wo.id}|${s.station_code}`;
      L.pending += s.pending;
      if (!seen.has(k)) { seen.add(k); L.jobs++; }
      if (s.started_at && !seenRun.has(k)) { seenRun.add(k); L.in_progress++; }
    }
  }
  const today = db.prepare(`SELECT station_code, action, SUM(qty) q FROM station_logs WHERE created_at>=? AND action IN ('TAMAMLA','FIRE') GROUP BY station_code, action`).all(t0);
  const stationRows = stations.map(s => {
    const done = today.find(x => x.station_code === s.code && x.action === 'TAMAMLA')?.q || 0;
    const scrap = today.find(x => x.station_code === s.code && x.action === 'FIRE')?.q || 0;
    const l = load[s.code];
    return { ...s, ...l, done_today: done, scrap_today: scrap, load_ratio: s.capacity_per_shift ? l.pending / s.capacity_per_shift : 0 };
  });
  const bottleneck = [...stationRows].sort((a, b) => b.load_ratio - a.load_ratio)[0];

  const kpi = {
    open_wo: openWos.length,
    wip_units: stationRows.reduce((a, s) => a + s.pending, 0),
    cut_today: stationRows.find(s => s.code === 'EBATLAMA')?.done_today || 0,
    packed_today: db.prepare('SELECT COUNT(*) c FROM fg_units WHERE packed_at>=?').get(t0).c,
    stocked_today: db.prepare('SELECT COUNT(*) c FROM fg_units WHERE stocked_at>=?').get(t0).c,
    shipped_today: db.prepare("SELECT COUNT(*) c FROM fg_units WHERE shipped_at>=?").get(t0).c,
    shipments_today: db.prepare("SELECT COUNT(*) c FROM shipments WHERE status='CIKIS_YAPILDI' AND shipped_at>=?").get(t0).c,
    scrap_today: stationRows.reduce((a, s) => a + s.scrap_today, 0),
    fg_on_hand: db.prepare("SELECT COUNT(*) c FROM fg_units WHERE status='DEPODA'").get().c,
    awaiting_stock_in: db.prepare("SELECT COUNT(*) c FROM fg_units WHERE status='PAKETLENDI' OR (status='DEPODA' AND location_code='DEPO-GIRIS')").get().c,
    open_shipments: db.prepare("SELECT COUNT(*) c FROM shipments WHERE status='EMIR'").get().c,
    overdue_wo: openWos.filter(w => w.due_date && w.due_date < new Date().toISOString().slice(0, 10)).length,
    open_orders: db.prepare("SELECT COUNT(*) c FROM orders WHERE status='ACIK'").get().c,
    reserved_units: db.prepare("SELECT COUNT(*) c FROM fg_units WHERE status='SIPARISE_AYRILDI'").get().c,
    packed_to_orders_today: db.prepare('SELECT COUNT(*) c FROM fg_units WHERE packed_at>=? AND order_line_id IS NOT NULL').get(t0).c,
    order_outstanding: db.prepare(`SELECT COALESCE(SUM(l.qty),0) - (SELECT COUNT(*) FROM fg_units u JOIN order_lines l2 ON l2.id=u.order_line_id JOIN orders o2 ON o2.id=l2.order_id
        WHERE o2.status='ACIK' AND u.status IN ('SIPARISE_AYRILDI','SEVK_EDILDI')) c FROM order_lines l JOIN orders o ON o.id=l.order_id WHERE o.status='ACIK'`).get().c,
  };

  const lowMaterials = db.prepare('SELECT code,name,unit,stock_qty,min_stock FROM materials WHERE stock_qty < min_stock ORDER BY stock_qty/NULLIF(min_stock,0)').all();
  const lastRec = db.prepare('SELECT * FROM reconciliations ORDER BY id DESC LIMIT 1').get();
  let criticalShortages = [];
  if (lastRec) {
    criticalShortages = db.prepare(`SELECT l.sku, p.name, SUM(l.missing_qty) missing, SUM(l.uncovered_qty) uncovered
      FROM reconciliation_lines l LEFT JOIN products p ON p.id=l.product_id
      WHERE reconciliation_id=? AND status<>'HAZIR' GROUP BY l.sku ORDER BY uncovered DESC, missing DESC LIMIT 10`).all(lastRec.id);
  }
  // Son 7 gün trendi
  const trend = [];
  for (let i = 6; i >= 0; i--) {
    const a = todayStartIso(i), b = i ? todayStartIso(i - 1) : new Date(Date.now() + 864e5).toISOString();
    trend.push({
      day: fmtDT(a).slice(0, 5),
      packed: db.prepare('SELECT COUNT(*) c FROM fg_units WHERE packed_at>=? AND packed_at<?').get(a, b).c,
      shipped: db.prepare('SELECT COUNT(*) c FROM fg_units WHERE shipped_at>=? AND shipped_at<?').get(a, b).c,
    });
  }
  const recentLogs = db.prepare(`SELECT l.*, u.full_name, w.wo_no, p.sku FROM station_logs l LEFT JOIN users u ON u.id=l.user_id
    LEFT JOIN work_orders w ON w.id=l.work_order_id LEFT JOIN products p ON p.id=w.product_id ORDER BY l.id DESC LIMIT 300`).all();
  return { kpi, stations: stationRows, bottleneck, lowMaterials, lastRec, criticalShortages, trend, recentLogs: groupLogs(recentLogs, 12) };
}

// ---------------- MUTABAKAT DIŞA AKTARIM ----------------
function recRows(rec) {
  return rec.lines.map(l => ({
    row_no: l.row_no, sku: l.sku, name: l.product_name || l.name_in_file || '', customer: l.customer || '', order_no: l.order_no || '', carrier: l.carrier || '',
    requested: l.requested_qty, stock: l.stock_free_before, allocated: l.allocated_qty, missing: l.missing_qty,
    status: STATUS_TR[l.status], status_code: l.status,
    where: Object.entries(l.pipeline.coverage || {}).map(([s, q]) => `${STAGE_LABELS[s]}: ${q}`).join(' | '),
    uncovered: l.uncovered_qty, note: l.match_note || '',
  }));
}

async function reconciliationXlsx(rec, factory) {
  const rows = recRows(rec);
  const base = [
    { header: 'Excel Satır', key: 'row_no', width: 9 }, { header: 'Ürün Kodu', key: 'sku', width: 16 }, { header: 'Ürün / Model', key: 'name', width: 38 },
    { header: 'Müşteri / Bayi', key: 'customer', width: 24 }, { header: 'Sipariş No', key: 'order_no', width: 14 }, { header: 'Kargo', key: 'carrier', width: 14 },
    { header: 'Talep', key: 'requested', width: 8 },
  ];
  const fill = r => ({ HAZIR: 'FFE2F0D9', KISMI: 'FFFFF2CC', YOK: 'FFF8CBAD', TANIMSIZ: 'FFD9D9D9' }[r.status_code]);
  const title = `${factory} — Günlük Sevk Mutabakatı ${rec.rec_no} (${fmtD(rec.target_date)}) — Rapor: ${fmtDT(new Date().toISOString())}`;
  const summary = [
    { k: 'Mutabakat No', v: rec.rec_no }, { k: 'Dosya', v: rec.file_name }, { k: 'Sevk Tarihi', v: fmtD(rec.target_date) },
    { k: 'Yükleme', v: `${fmtDT(rec.created_at)} — ${rec.uploaded_by_name || ''}` }, { k: 'Toplam satır', v: rec.total_rows }, { k: 'Toplam talep adedi', v: rec.total_qty },
    { k: 'Depoda Hazır (satır)', v: rec.ready_count }, { k: 'Kısmi Stok (satır)', v: rec.partial_count }, { k: 'Depoda Yok (satır)', v: rec.missing_count },
    { k: 'Tanımsız ürün (satır)', v: rec.unknown_count }, { k: 'Hazır adet', v: rows.reduce((a, r) => a + r.allocated, 0) },
    { k: 'Eksik adet', v: rows.reduce((a, r) => a + r.missing, 0) }, { k: 'İş emri olmayan eksik', v: rows.reduce((a, r) => a + r.uncovered, 0) },
    { k: 'Atlanan/uyarılı satır', v: rec.warnings.length },
  ];
  return buildWorkbook([
    { name: 'Özet', title, columns: [{ header: 'Gösterge', key: 'k', width: 28 }, { header: 'Değer', key: 'v', width: 50 }], rows: summary },
    { name: 'Depoda Hazır', title, columns: [...base, { header: 'Depodan Ayrılan', key: 'allocated', width: 12 }], rows: rows.filter(r => r.status_code === 'HAZIR') },
    { name: 'Kısmi Stok', title, columns: [...base, { header: 'Mevcut (Ayrılan)', key: 'allocated', width: 12 }, { header: 'Eksik', key: 'missing', width: 8 },
      { header: 'Eksik Nerede?', key: 'where', width: 50 }, { header: 'Emri Olmayan', key: 'uncovered', width: 10 }], rows: rows.filter(r => r.status_code === 'KISMI') },
    { name: 'Eksikler', title, columns: [...base, { header: 'Eksik', key: 'missing', width: 8 }, { header: 'Durum', key: 'status', width: 14 },
      { header: 'Eksik Nerede? (istasyon)', key: 'where', width: 55 }, { header: 'Emri Olmayan', key: 'uncovered', width: 10 }, { header: 'Not', key: 'note', width: 30 }],
      rows: rows.filter(r => r.status_code === 'YOK' || r.status_code === 'TANIMSIZ') },
    { name: 'Üretim Öncelik', title, columns: [{ header: 'Sıra', key: 'rank', width: 6 }, { header: 'Ürün Kodu', key: 'sku', width: 16 }, { header: 'Ürün', key: 'name', width: 38 },
      { header: 'Toplam Eksik', key: 'missing', width: 12 }, { header: 'Üretimde Karşılanan', key: 'covered', width: 14 }, { header: 'Yeni Üretilmesi Gereken', key: 'uncovered', width: 16 },
      { header: 'Üretimdeki Dağılım', key: 'stage_text', width: 55 }, { header: 'Müşteriler', key: 'customers', width: 40 }], rows: rec.priority_list },
    { name: 'Tüm Satırlar', title, rowFill: fill, columns: [...base, { header: 'Serbest Stok (öncesi)', key: 'stock', width: 12 }, { header: 'Ayrılan', key: 'allocated', width: 9 },
      { header: 'Eksik', key: 'missing', width: 8 }, { header: 'Durum', key: 'status', width: 14 }, { header: 'Eksik Nerede?', key: 'where', width: 50 },
      { header: 'Emri Olmayan', key: 'uncovered', width: 10 }, { header: 'Not', key: 'note', width: 30 }], rows },
    { name: 'Uyarılar', title, columns: [{ header: 'Excel Satır', key: 'row', width: 10 }, { header: 'Ürün Kodu', key: 'sku', width: 16 }, { header: 'Uyarı', key: 'message', width: 70 }], rows: rec.warnings },
  ]);
}

async function priorityXlsx(rec, factory) {
  return buildWorkbook([{ name: 'Üretim Öncelik Listesi', title: `${factory} — Üretim Öncelik Listesi (${rec.rec_no} / ${fmtD(rec.target_date)})`,
    columns: [{ header: 'Sıra', key: 'rank', width: 6 }, { header: 'Ürün Kodu', key: 'sku', width: 16 }, { header: 'Ürün', key: 'name', width: 40 },
      { header: 'Toplam Eksik', key: 'missing', width: 12 }, { header: 'Üretimde Karşılanan', key: 'covered', width: 14 },
      { header: 'Yeni Üretilmesi Gereken', key: 'uncovered', width: 16 }, { header: 'Üretimdeki Dağılım', key: 'stage_text', width: 55 }, { header: 'Müşteriler', key: 'customers', width: 40 }],
    rows: rec.priority_list }]);
}

function reconciliationPdf(rec, factory) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 28, bufferPages: true, info: { Title: `Mutabakat ${rec.rec_no}` } });
  doc.registerFont('R', FONT); doc.registerFont('B', FONT_B);
  const rows = recRows(rec);
  doc.font('B').fontSize(14).text(`${factory} — Günlük Sevk / Stok Mutabakat Raporu`);
  doc.font('R').fontSize(9).fillColor('#444')
    .text(`Mutabakat: ${rec.rec_no}   Sevk tarihi: ${fmtD(rec.target_date)}   Dosya: ${rec.file_name}   Yükleyen: ${rec.uploaded_by_name || ''}   Rapor: ${fmtDT(new Date().toISOString())}`);
  doc.moveDown(0.4).fillColor('#000').font('B').fontSize(10)
    .text(`Toplam ${rec.total_rows} satır / ${fmtN(rec.total_qty)} adet  •  Hazır: ${rec.ready_count}  •  Kısmi: ${rec.partial_count}  •  Yok: ${rec.missing_count}  •  Tanımsız: ${rec.unknown_count}  •  Eksik adet: ${fmtN(rows.reduce((a, r) => a + r.missing, 0))}  •  İş emri olmayan: ${fmtN(rows.reduce((a, r) => a + r.uncovered, 0))}`);
  doc.moveDown(0.5);

  const cols = [
    { h: 'Sat.', k: 'row_no', w: 28 }, { h: 'Ürün Kodu', k: 'sku', w: 70 }, { h: 'Ürün', k: 'name', w: 150 }, { h: 'Müşteri', k: 'customer', w: 100 },
    { h: 'Talep', k: 'requested', w: 34 }, { h: 'Hazır', k: 'allocated', w: 34 }, { h: 'Eksik', k: 'missing', w: 34 }, { h: 'Durum', k: 'status', w: 62 },
    { h: 'Eksik nerede? / Not', k: 'where', w: 274 },
  ];
  const colors = { HAZIR: '#e2f0d9', KISMI: '#fff2cc', YOK: '#f8cbad', TANIMSIZ: '#e0e0e0' };
  const drawHeader = () => {
    let x = doc.page.margins.left; const y = doc.y;
    doc.rect(x, y, cols.reduce((a, c) => a + c.w, 0), 16).fill('#1f4e78');
    doc.fillColor('#fff').font('B').fontSize(8);
    for (const c of cols) { doc.text(c.h, x + 2, y + 4, { width: c.w - 4, lineBreak: false }); x += c.w; }
    doc.fillColor('#000').font('R'); doc.y = y + 16;
  };
  const section = (title, list) => {
    if (!list.length) return;
    if (doc.y > doc.page.height - 90) doc.addPage();
    doc.font('B').fontSize(11).fillColor('#000').text(`${title} (${list.length})`, doc.page.margins.left); doc.moveDown(0.2);
    drawHeader();
    for (const r of list) {
      const vals = cols.map(c => String(c.k === 'where' ? [r.where, r.note].filter(Boolean).join(' — ') : r[c.k] ?? ''));
      doc.font('R').fontSize(7.5);
      const h = Math.max(...cols.map((c, i) => doc.heightOfString(vals[i], { width: c.w - 4 }))) + 5;
      if (doc.y + h > doc.page.height - doc.page.margins.bottom - 14) { doc.addPage(); drawHeader(); }
      let x = doc.page.margins.left; const y = doc.y;
      doc.rect(x, y, cols.reduce((a, c) => a + c.w, 0), h).fill(colors[r.status_code]).fillColor('#000');
      cols.forEach((c, i) => { doc.text(vals[i], x + 2, y + 2.5, { width: c.w - 4 }); x += c.w; });
      doc.y = y + h;
    }
    doc.moveDown(0.6);
  };
  section('1. Depoda Hazır Olanlar', rows.filter(r => r.status_code === 'HAZIR'));
  section('2. Kısmi Stokta Olanlar', rows.filter(r => r.status_code === 'KISMI'));
  section('3. Depoda Olmayanlar / Eksikler', rows.filter(r => r.status_code === 'YOK' || r.status_code === 'TANIMSIZ'));
  if (rec.priority_list.length) {
    if (doc.y > doc.page.height - 120) doc.addPage();
    doc.font('B').fontSize(11).text('4. Üretim Öncelik Listesi', doc.page.margins.left); doc.moveDown(0.2);
    doc.font('R').fontSize(8);
    for (const p of rec.priority_list) {
      if (doc.y > doc.page.height - 50) doc.addPage();
      doc.text(`${p.rank}. ${p.sku} — ${p.name}: eksik ${p.missing}, üretimde ${p.covered}, YENİ ÜRETİLECEK ${p.uncovered}. ${p.stage_text}`, { width: 780 });
    }
  }
  if (rec.warnings.length) {
    doc.moveDown(0.5).font('B').fontSize(10).text(`Atlanan satırlar / uyarılar (${rec.warnings.length})`);
    doc.font('R').fontSize(8);
    for (const w of rec.warnings.slice(0, 200)) doc.text(`Satır ${w.row}${w.sku ? ' (' + w.sku + ')' : ''}: ${w.message}`);
  }
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.font('R').fontSize(7).fillColor('#888').text(`${rec.rec_no} — Sayfa ${i + 1}/${range.count}`, 28, doc.page.height - 20, { lineBreak: false });
  }
  doc.end();
  return doc;
}

// ---------------- DİĞER DIŞA AKTARIMLAR ----------------
async function shipmentsXlsx(db, { from, to }, factory) {
  const rows = db.prepare(`SELECT s.*, p.sku, p.name, l.qty, u.full_name AS shipped_by_name FROM shipments s
    JOIN shipment_lines l ON l.shipment_id=s.id JOIN products p ON p.id=l.product_id LEFT JOIN users u ON u.id=s.shipped_by
    WHERE s.status='CIKIS_YAPILDI' AND (? IS NULL OR s.shipped_at>=?) AND (? IS NULL OR s.shipped_at<?) ORDER BY s.shipped_at DESC`)
    .all(from || null, from || null, to || null, to || null)
    .map(r => ({ ...r, shipped_at: fmtDT(r.shipped_at), recipient_type: r.recipient_type === 'BAYI' ? 'Bayi' : 'Müşteri',
      barcodes: db.prepare('SELECT GROUP_CONCAT(u.barcode, \', \') b FROM fg_units u JOIN products p ON p.id=u.product_id WHERE shipment_id=? AND p.sku=?').get(r.id, r.sku).b }));
  return buildWorkbook([{ name: 'Sevkiyat Geçmişi', title: `${factory} — Kargo / Sevkiyat Çıkış Kayıtları`, columns: [
    { header: 'Sevk No', key: 'ship_no', width: 18 }, { header: 'Çıkış Tarihi', key: 'shipped_at', width: 17 }, { header: 'Tür', key: 'recipient_type', width: 9 },
    { header: 'Müşteri / Bayi', key: 'customer_name', width: 28 }, { header: 'Kargo / Nakliye', key: 'carrier', width: 16 }, { header: 'Takip No', key: 'tracking_no', width: 16 },
    { header: 'Plaka', key: 'vehicle_plate', width: 12 }, { header: 'İrsaliye No', key: 'waybill_no', width: 14 }, { header: 'Sipariş No', key: 'order_no', width: 14 },
    { header: 'Ürün Kodu', key: 'sku', width: 16 }, { header: 'Ürün', key: 'name', width: 36 }, { header: 'Adet', key: 'qty', width: 7 },
    { header: 'Ürün Barkodları', key: 'barcodes', width: 50 }, { header: 'Çıkışı Yapan', key: 'shipped_by_name', width: 18 }], rows }]);
}

async function stockXlsx(db, factory) {
  return buildWorkbook([{ name: 'Mamul Stok', title: `${factory} — Mamul Depo Stok Durumu (${fmtDT(new Date().toISOString())})`, columns: [
    { header: 'Kategori', key: 'category', width: 14 }, { header: 'Ürün Kodu', key: 'sku', width: 16 }, { header: 'Ürün', key: 'name', width: 40 },
    { header: 'Renk', key: 'color', width: 14 }, { header: 'Koli/Set', key: 'package_count', width: 8 }, { header: 'Depoda', key: 'on_hand', width: 9 },
    { header: 'Sevk Emrinde Ayrılan', key: 'reserved', width: 12 }, { header: 'Siparişe Ayrılan', key: 'reserved_orders', width: 12 },
    { header: 'Siparişte Bekleyen (üretimden)', key: 'order_waiting', width: 14 }, { header: 'Serbest', key: 'free', width: 9 }, { header: 'Depo Girişi Bekleyen', key: 'awaiting_stock_in', width: 12 },
    { header: 'Raf Adresleri', key: 'locations', width: 40 }], rows: stockSummary(db) }]);
}

async function templateXlsx(db) {
  const prods = db.prepare('SELECT sku, name FROM products WHERE active=1 ORDER BY sku LIMIT 6').all();
  const customers = ['Yıldız Mobilya Bayi - Ankara', 'Ev Dekor Ltd. Şti.', 'Online Sipariş - Ahmet K.', 'Kuzey Bayi - Samsun', 'Ege Home - İzmir', 'Online Sipariş - Elif D.'];
  const carriers = ['Yurtiçi Kargo', 'Aras Kargo', 'MNG Kargo', 'Kendi Aracımız', 'Horoz Lojistik', 'Sürat Kargo'];
  return buildWorkbook([
    { name: 'Sevk Listesi', columns: [
      { header: 'Ürün Kodu', key: 'sku', width: 16 }, { header: 'Model / Varyant', key: 'name', width: 40 }, { header: 'Adet', key: 'qty', width: 8 },
      { header: 'Müşteri / Bayi', key: 'customer', width: 30 }, { header: 'Sipariş No', key: 'order', width: 14 }, { header: 'Kargo Firması', key: 'carrier', width: 18 }],
      rows: prods.map((p, i) => ({ sku: p.sku, name: p.name, qty: (i % 4) + 1, customer: customers[i], order: `SP-${24100 + i}`, carrier: carriers[i] })) },
    { name: 'Açıklama', columns: [{ header: 'Kolon', key: 'k', width: 18 }, { header: 'Zorunlu', key: 'z', width: 9 }, { header: 'Açıklama / Kabul edilen başlıklar', key: 'a', width: 90 }], rows: [
      { k: 'Ürün Kodu', z: 'EVET', a: 'Sistemdeki ürün kodu (SKU) veya ürün barkodu. Başlık: Ürün Kodu, SKU, Stok Kodu, Kod, Barkod' },
      { k: 'Adet', z: 'EVET', a: 'Çıkması gereken adet (pozitif tam sayı). Başlık: Adet, Miktar, Çıkış Adedi, Sevk Adedi, Sipariş Adedi' },
      { k: 'Model / Varyant', z: 'Hayır', a: 'Bilgi amaçlı; kod bulunamazsa ürün adıyla eşleştirmede kullanılır. Başlık: Model, Ürün Adı, Varyant' },
      { k: 'Müşteri / Bayi', z: 'Hayır', a: 'Sevk emri gruplamasında kullanılır. Başlık: Müşteri, Bayi, Alıcı, Cari' },
      { k: 'Sipariş No', z: 'Hayır', a: 'Sevk emri gruplamasında kullanılır. Başlık: Sipariş No, Sipariş' },
      { k: 'Kargo Firması', z: 'Hayır', a: 'Sevk emrinin kargo firması. Başlık: Kargo, Kargo Firması, Nakliye' },
      { k: 'Kurallar', z: '', a: 'Başlık satırı ilk 15 satır içinde olmalı. Boş satırlar ve "Toplam" satırları yok sayılır. Satır sırası = sevk önceliği.' },
    ] },
  ]);
}

module.exports = { dashboard, reconciliationXlsx, reconciliationPdf, priorityXlsx, shipmentsXlsx, stockXlsx, templateXlsx, fmtDT, fmtD, todayStartIso };
