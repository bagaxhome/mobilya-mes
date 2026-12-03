'use strict';
/**
 * GÜNLÜK EXCEL MUTABAKATI
 *
 * Algoritma:
 *  1. Dosya okunur, başlık/kolonlar tespit edilir, satırlar doğrulanır (hatalılar uyarıyla atlanır).
 *  2. Her satır ürüne eşlenir: SKU (büyük/küçük harf duyarsız) → ürün barkodu → benzersiz ürün adı.
 *     Eşleşmeyen satır TANIMSIZ olur.
 *  3. Her ürün için SERBEST STOK = Depodaki adet − açık sevk emirlerinde ayrılmış adet.
 *  4. Satırlar dosyadaki sırayla (sıra = öncelik) dağıtılır: aynı SKU birden fazla satırda
 *     geçiyorsa stok sırayla tüketilir (aynı stok iki kez sayılmaz).
 *        ayrılan = min(talep, kalan serbest stok)
 *        HAZIR   : ayrılan = talep
 *        KISMI   : 0 < ayrılan < talep
 *        YOK     : ayrılan = 0
 *  5. Eksik (talep − ayrılan) için üretim hattı (pipeline) incelenir: ürünün açık iş emirlerinde
 *     hangi istasyonda kaç adet beklediği bulunur. Eksik, depoya en yakın aşamadan başlanarak
 *     (Depo girişi bekleyen → Paketleme → CNC → Bantlama → Ebatlama → Planlandı) karşılanır;
 *     hiçbir iş emriyle karşılanmayan kısım "uncovered" olarak üretim öncelik listesine düşer.
 */
const { nextNo, now } = require('../db');
const { audit } = require('../audit');
const { AppError } = require('../errors');
const { readTable, extractRows, norm } = require('./excel');
const { pipelineByProduct, createWorkOrder } = require('./production');
const { freeStock, createShipment } = require('./warehouse');
const ord = require('./orders');

const STAGE_ORDER = ['DEPO_GIRIS_BEKLIYOR', 'PAKETLEME', 'CNC', 'BANTLAMA', 'EBATLAMA', 'PLANLANDI'];
const STAGE_LABELS = {
  DEPO_GIRIS_BEKLIYOR: 'Paketlendi – depo girişi bekliyor', PAKETLEME: 'Paketleme', CNC: 'Lazer/CNC Delik',
  BANTLAMA: 'Bantlama', EBATLAMA: 'Ebatlama', PLANLANDI: 'Planlandı (üretime girmedi)', NONE: 'Üretim emri yok',
};

function matchProduct(db, line, byName) {
  let p = db.prepare('SELECT * FROM products WHERE sku=? AND active=1').get(line.sku);
  if (p) return { p };
  p = db.prepare('SELECT * FROM products WHERE barcode=? AND active=1').get(line.sku);
  if (p) return { p, note: `Barkod ile eşleşti (${p.sku})` };
  const skuN = norm(line.sku);
  p = db.prepare('SELECT * FROM products WHERE active=1').all().find(x => norm(x.sku) === skuN);
  if (p) return { p, note: `Kod biçimi farklı, ${p.sku} ile eşleşti` };
  if (line.name) {
    const cands = byName.get(norm(line.name)) || [];
    if (cands.length === 1) return { p: cands[0], note: `Ürün adı ile eşleşti (${cands[0].sku}) — kodu kontrol edin` };
  }
  return { p: null, note: 'Ürün kodu sistemde tanımlı değil' };
}

/** Dosyayı okuyup karşılaştırmayı yapar ve sonucu kaydeder. */
async function runReconciliation(db, user, { buffer, fileName, targetDate }) {
  const table = await readTable(buffer, fileName);
  const { rows, warnings, columnMap } = extractRows(table);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(targetDate || '') ? targetDate : new Date().toISOString().slice(0, 10);

  const byName = new Map();
  for (const p of db.prepare('SELECT * FROM products WHERE active=1').all()) {
    for (const k of [norm(p.name), norm(`${p.model} ${p.variant || ''} ${p.color || ''}`)]) {
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k).push(p);
    }
  }

  const stockLeft = new Map();     // productId → kalan serbest stok
  const pipeLeft = new Map();      // productId → {stage: kalan}
  const pipeTotal = new Map();
  const results = [];

  for (const line of rows) {
    const { p, note } = matchProduct(db, line, byName);
    if (!p) {
      results.push({ ...line, product_id: null, status: 'TANIMSIZ', stock_free_before: 0, allocated: 0, missing: line.qty,
        covered: 0, uncovered: line.qty, pipeline: {}, note });
      continue;
    }
    if (!stockLeft.has(p.id)) {
      stockLeft.set(p.id, freeStock(db, p.id).free);
      const pl = pipelineByProduct(db, p.id);
      pipeTotal.set(p.id, pl);
      const left = Object.fromEntries(STAGE_ORDER.map(s => [s, pl[s] || 0]));
      // Üretimdeki ürünler önce açık siparişlere gider: siparişlerin karşılanmamış ihtiyacını düş
      let need = ord.openNeedByProduct(db, p.id);
      for (const st of STAGE_ORDER) { const t = Math.min(need, left[st]); left[st] -= t; need -= t; }
      pipeLeft.set(p.id, left);
    }
    const before = stockLeft.get(p.id);
    const allocated = Math.min(before, line.qty);
    stockLeft.set(p.id, before - allocated);
    const missing = line.qty - allocated;

    // Eksik adetin üretimdeki karşılığı (depoya en yakın aşamadan başlayarak)
    const coverage = {};
    let rest = missing;
    const left = pipeLeft.get(p.id);
    for (const st of STAGE_ORDER) {
      if (rest <= 0) break;
      const take = Math.min(rest, left[st]);
      if (take > 0) { coverage[st] = take; left[st] -= take; rest -= take; }
    }
    if (rest > 0) coverage.NONE = rest;

    results.push({
      ...line, product_id: p.id, product_sku: p.sku, product_name: p.name,
      status: allocated === line.qty ? 'HAZIR' : allocated > 0 ? 'KISMI' : 'YOK',
      stock_free_before: before, allocated, missing, covered: missing - rest, uncovered: rest,
      pipeline: { coverage, product_total: pipeTotal.get(p.id) }, note: note || null,
    });
  }

  const count = s => results.filter(r => r.status === s).length;
  return db.transaction(() => {
    const rec_no = nextNo(db, 'MT', 5);
    const info = db.prepare(`INSERT INTO reconciliations(rec_no,file_name,target_date,total_rows,total_qty,ready_count,partial_count,missing_count,unknown_count,warnings_json,column_map_json,uploaded_by,created_at)
                             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(rec_no, fileName, date, results.length, results.reduce((a, r) => a + r.qty, 0), count('HAZIR'), count('KISMI'), count('YOK'), count('TANIMSIZ'),
        JSON.stringify(warnings), JSON.stringify(columnMap), user.id, now());
    const ins = db.prepare(`INSERT INTO reconciliation_lines(reconciliation_id,row_no,sku,name_in_file,requested_qty,customer,order_no,carrier,product_id,
        stock_free_before,allocated_qty,missing_qty,pipeline_covered,uncovered_qty,status,pipeline_json,match_note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const r of results) {
      ins.run(info.lastInsertRowid, r.row, r.sku, r.name || null, r.qty, r.customer || null, r.order_no || null, r.carrier || null, r.product_id,
        r.stock_free_before, r.allocated, r.missing, r.covered, r.uncovered, r.status, JSON.stringify(r.pipeline), r.note);
    }
    audit(db, user, 'MUTABAKAT_YUKLE', 'reconciliation', rec_no, {
      file: fileName, rows: results.length, hazir: count('HAZIR'), kismi: count('KISMI'), yok: count('YOK'), tanimsiz: count('TANIMSIZ'), uyari: warnings.length,
    });
    return info.lastInsertRowid;
  })();
}

function getReconciliation(db, id) {
  const rec = db.prepare(`SELECT r.*, u.full_name AS uploaded_by_name FROM reconciliations r LEFT JOIN users u ON u.id=r.uploaded_by WHERE r.id=?`).get(id);
  if (!rec) throw new AppError('Mutabakat kaydı bulunamadı.', 404);
  rec.warnings = JSON.parse(rec.warnings_json);
  rec.column_map = JSON.parse(rec.column_map_json);
  rec.lines = db.prepare(`SELECT l.*, p.sku AS product_sku, p.name AS product_name, p.category, p.color
                          FROM reconciliation_lines l LEFT JOIN products p ON p.id=l.product_id
                          WHERE reconciliation_id=? ORDER BY row_no`).all(id)
    .map(l => ({ ...l, pipeline: JSON.parse(l.pipeline_json) }));
  rec.shipments = db.prepare('SELECT id, ship_no, status, customer_name FROM shipments WHERE reconciliation_id=?').all(id);
  rec.orders = db.prepare('SELECT id, order_no, status, customer_name FROM orders WHERE reconciliation_id=?').all(id);
  rec.work_orders = db.prepare(`SELECT w.id, w.wo_no, w.qty, w.status, p.sku FROM work_orders w JOIN products p ON p.id=w.product_id WHERE reconciliation_id=?`).all(id);
  rec.priority_list = priorityList(rec);
  return rec;
}

/** Eksik adetlerin ürün bazında toplanmış üretim öncelik listesi. */
function priorityList(rec) {
  const map = new Map();
  for (const l of rec.lines) {
    if (l.status === 'TANIMSIZ' || l.missing_qty === 0) continue;
    const k = l.product_id;
    const cur = map.get(k) || { product_id: k, sku: l.product_sku, name: l.product_name, missing: 0, covered: 0, uncovered: 0,
      first_row: l.row_no, customers: new Set(), stages: {} };
    cur.missing += l.missing_qty; cur.covered += l.pipeline_covered; cur.uncovered += l.uncovered_qty;
    if (l.customer) cur.customers.add(l.customer);
    for (const [st, q] of Object.entries(l.pipeline.coverage || {})) cur.stages[st] = (cur.stages[st] || 0) + q;
    map.set(k, cur);
  }
  return [...map.values()]
    .sort((a, b) => b.uncovered - a.uncovered || a.first_row - b.first_row)
    .map((x, i) => ({ ...x, rank: i + 1, customers: [...x.customers].join(', '),
      stage_text: Object.entries(x.stages).map(([s, q]) => `${STAGE_LABELS[s]}: ${q}`).join(' | ') }));
}

/**
 * Tek tıkla sevk emirleri: HAZIR (ve isteğe bağlı KISMI'nin hazır kısmı) satırları
 * Müşteri + Sipariş No + Kargo firmasına göre gruplanır, her grup bir sevk emri olur.
 */
function createShipmentsFromRec(db, user, id, { includePartial = true, defaultCarrier = 'Belirtilmedi' } = {}) {
  const rec = getReconciliation(db, id);
  const eligible = rec.lines.filter(l => l.allocated_qty > 0 && (l.status === 'HAZIR' || (includePartial && l.status === 'KISMI')));
  if (!eligible.length) throw new AppError('Sevk emri oluşturulabilecek hazır satır yok.');
  if (rec.shipments.some(s => s.status !== 'IPTAL')) throw new AppError('Bu mutabakattan daha önce sevk emri oluşturulmuş. Tekrar oluşturmak için önce mevcut emirleri iptal edin.');
  if (rec.orders.some(o => o.status !== 'IPTAL')) throw new AppError('Bu mutabakat siparişe dönüştürülmüş; sevkiyatı Siparişler ekranından yapın.');
  const groups = new Map();
  for (const l of eligible) {
    const key = [l.customer || 'Müşteri belirtilmedi', l.order_no || '', l.carrier || defaultCarrier].join('§');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ product_id: l.product_id, qty: l.allocated_qty });
  }
  return db.transaction(() => {
    const ids = [];
    for (const [key, lines] of groups) {
      const [customer_name, order_no, carrier] = key.split('§');
      ids.push(createShipment(db, user, { customer_name, order_no, carrier, planned_date: rec.target_date,
        notes: `${rec.rec_no} mutabakatından oluşturuldu` }, lines, { reconciliation_id: rec.id }));
    }
    audit(db, user, 'MUTABAKAT_SEVK_EMRI', 'reconciliation', rec.rec_no, { shipments: ids.length });
    return ids;
  })();
}

/**
 * Mutabakat satırlarını SİPARİŞE dönüştürür (Müşteri + Sipariş No + Kargo bazında gruplanır).
 * Depoda olanlar anında siparişe ayrılır; eksikler üretimden paketlendikçe otomatik bu siparişlere yönlenir.
 */
function createOrdersFromRec(db, user, id) {
  const rec = getReconciliation(db, id);
  const lines = rec.lines.filter(l => l.product_id);
  if (!lines.length) throw new AppError('Siparişe dönüştürülecek tanımlı ürün satırı yok.');
  if (rec.orders.some(o => o.status !== 'IPTAL')) throw new AppError('Bu mutabakat daha önce siparişe dönüştürülmüş.');
  if (rec.shipments.some(s => s.status !== 'IPTAL')) throw new AppError('Bu mutabakattan sevk emri oluşturulmuş; önce onları iptal edin.');
  const groups = new Map();
  for (const l of lines) {
    const key = [l.customer || 'Müşteri belirtilmedi', l.order_no || '', l.carrier || ''].join('§');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ product_id: l.product_id, qty: l.requested_qty });
  }
  return db.transaction(() => {
    const ids = [];
    for (const [key, ls] of groups) {
      const [customer_name, order_no, carrier] = key.split('§');
      const exists = order_no && db.prepare('SELECT 1 FROM orders WHERE order_no=?').get(order_no);
      ids.push(ord.createOrder(db, user, { customer_name, order_no: exists ? '' : order_no, carrier, due_date: rec.target_date,
        notes: `${rec.rec_no} mutabakatından${exists ? ` (müşteri sipariş no: ${order_no})` : ''}` }, ls, { reconciliation_id: rec.id }));
    }
    audit(db, user, 'MUTABAKAT_SIPARIS', 'reconciliation', rec.rec_no, { orders: ids.length });
    return ids;
  })();
}

/** Karşılanmayan eksikler için iş emri açar (öncelik: Acil). */
function createWorkOrdersFromRec(db, user, id, { priority = 1 } = {}) {
  const rec = getReconciliation(db, id);
  const list = rec.priority_list.filter(x => x.uncovered > 0);
  if (!list.length) throw new AppError('Karşılanmamış eksik yok; tüm eksikler mevcut iş emirleriyle üretimde.');
  if (rec.work_orders.some(w => w.status !== 'IPTAL')) throw new AppError('Bu mutabakattan daha önce iş emri açılmış.');
  return db.transaction(() => {
    const ids = list.map(x => createWorkOrder(db, user, { product_id: x.product_id, qty: x.uncovered, priority, due_date: rec.target_date,
      notes: `${rec.rec_no} mutabakatı eksik karşılama (müşteri: ${x.customers || '-'})`, source: 'MUTABAKAT', reconciliation_id: rec.id }));
    audit(db, user, 'MUTABAKAT_IS_EMRI', 'reconciliation', rec.rec_no, { work_orders: ids.length });
    return ids;
  })();
}

module.exports = { runReconciliation, getReconciliation, createShipmentsFromRec, createWorkOrdersFromRec, createOrdersFromRec, STAGE_LABELS, STAGE_ORDER };
