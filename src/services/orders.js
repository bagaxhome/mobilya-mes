'use strict';
/**
 * SİPARİŞ YÖNETİMİ VE PAKETLEME SONRASI YÖNLENDİRME
 *
 * Sipariş açıldığında: depodaki SERBEST stoktan (FIFO) hemen ayrılır.
 *   → depoda yeterli ürün yoksa kalan miktar üretimden karşılanmayı bekler.
 * Paketleme tamamlandığında (allocateNewUnits):
 *   Senaryo 1 – Sipariş var, depoda yok  : ürün doğrudan siparişe ayrılır → SEVK-ALANI
 *   Senaryo 2 – Sipariş yok              : ürün mamul depoya girer (DEPO-GIRIS) → stok
 *   Senaryo 3 – Üretim > sipariş ihtiyacı : önce sipariş kadarı ayrılır, kalanı depoya girer
 * Öncelik: termin tarihi en yakın → en eski sipariş.
 */
const { nextNo, now } = require('../db');
const { audit } = require('../audit');
const { AppError, toInt, req: must } = require('../errors');
const wh = require('./warehouse');

/** Sipariş satırı için ayrılmamış (karşılanmamış) adet. */
function outstanding(db, lineId) {
  const l = db.prepare('SELECT qty FROM order_lines WHERE id=?').get(lineId);
  const c = db.prepare("SELECT COUNT(*) c FROM fg_units WHERE order_line_id=? AND status IN ('SIPARISE_AYRILDI','SEVK_EDILDI')").get(lineId).c;
  return Math.max(0, l.qty - c);
}

function openLinesForProduct(db, productId) {
  return db.prepare(`SELECT l.*, o.order_no, o.customer_name FROM order_lines l JOIN orders o ON o.id=l.order_id
    WHERE l.product_id=? AND o.status='ACIK' ORDER BY COALESCE(o.due_date,'9999'), o.id`).all(productId);
}

const reserve = (db, unitId, lineId) => db.prepare("UPDATE fg_units SET status='SIPARISE_AYRILDI', order_line_id=?, location_code='SEVK-ALANI' WHERE id=?").run(lineId, unitId);

/** Paketlemeden yeni çıkan ürünleri siparişlere / depoya yönlendirir. */
function allocateNewUnits(db, user, productId, unitIds) {
  const routing = { orders: [], stock: 0 };
  let i = 0;
  for (const line of openLinesForProduct(db, productId)) {
    if (i >= unitIds.length) break;
    const need = outstanding(db, line.id);
    const n = Math.min(need, unitIds.length - i);
    for (let k = 0; k < n; k++) reserve(db, unitIds[i++], line.id);
    if (n) routing.orders.push({ order_no: line.order_no, customer: line.customer_name, qty: n });
  }
  routing.stock = unitIds.length - i;   // kalanlar DEPO-GIRIS adresinde stokta
  return routing;
}

/** Siparişin karşılanmamış kısmını depodaki serbest stoktan ayırır. */
function allocateFromStock(db, user, orderId) {
  let total = 0;
  for (const line of db.prepare('SELECT * FROM order_lines WHERE order_id=?').all(orderId)) {
    const need = Math.min(outstanding(db, line.id), wh.freeStock(db, line.product_id).free);
    if (need <= 0) continue;
    const ids = db.prepare("SELECT id FROM fg_units WHERE product_id=? AND status='DEPODA' ORDER BY stocked_at, id LIMIT ?").all(line.product_id, need);
    for (const u of ids) db.prepare("UPDATE fg_units SET status='SIPARISE_AYRILDI', order_line_id=? WHERE id=?").run(line.id, u.id);
    total += ids.length;
  }
  return total;
}

function createOrder(db, user, h, lines, { reconciliation_id = null } = {}) {
  const customer_name = must(h.customer_name, 'Müşteri / bayi adı');
  if (!Array.isArray(lines) || !lines.length) throw new AppError('Siparişte en az bir ürün satırı olmalıdır.');
  const map = new Map();
  lines.forEach((l, i) => {
    const p = l.product_id ? db.prepare('SELECT * FROM products WHERE id=?').get(l.product_id) : db.prepare('SELECT * FROM products WHERE sku=?').get(String(l.sku || '').trim());
    if (!p) throw new AppError(`${i + 1}. satır: ürün bulunamadı.`);
    map.set(p.id, (map.get(p.id) || 0) + toInt(l.qty, `${i + 1}. satır adet`));
  });
  let order_no = String(h.order_no || '').trim();
  if (order_no && db.prepare('SELECT 1 FROM orders WHERE order_no=?').get(order_no)) throw new AppError(`"${order_no}" numaralı sipariş zaten kayıtlı.`);
  return db.transaction(() => {
    if (!order_no) order_no = nextNo(db, 'SP');
    const r = db.prepare(`INSERT INTO orders(order_no,customer_name,recipient_type,carrier,due_date,address,notes,reconciliation_id,created_by,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(order_no, customer_name, h.recipient_type === 'BAYI' ? 'BAYI' : 'MUSTERI', h.carrier || null,
      h.due_date || null, h.address || null, h.notes || null, reconciliation_id, user.id, now());
    for (const [pid, qty] of map) db.prepare('INSERT INTO order_lines(order_id,product_id,qty) VALUES (?,?,?)').run(r.lastInsertRowid, pid, qty);
    const fromStock = allocateFromStock(db, user, r.lastInsertRowid);
    audit(db, user, 'SIPARIS_OLUSTUR', 'order', order_no, { customer_name, lines: [...map].map(([p, q]) => ({ product_id: p, qty: q })), from_stock: fromStock });
    return r.lastInsertRowid;
  })();
}

function orderDetail(db, id) {
  const o = db.prepare('SELECT o.*, u.full_name AS created_by_name FROM orders o LEFT JOIN users u ON u.id=o.created_by WHERE o.id=?').get(id);
  if (!o) throw new AppError('Sipariş bulunamadı.', 404);
  o.lines = db.prepare(`SELECT l.*, p.sku, p.name,
      (SELECT COUNT(*) FROM fg_units u WHERE u.order_line_id=l.id AND u.status='SIPARISE_AYRILDI') AS reserved,
      (SELECT COUNT(*) FROM fg_units u WHERE u.order_line_id=l.id AND u.status='SEVK_EDILDI') AS shipped
      FROM order_lines l JOIN products p ON p.id=l.product_id WHERE order_id=?`).all(id)
    .map(l => ({ ...l, outstanding: Math.max(0, l.qty - l.reserved - l.shipped) }));
  o.units = db.prepare(`SELECT u.barcode, u.status, u.location_code, u.packed_at, p.sku, w.wo_no FROM fg_units u JOIN order_lines l ON l.id=u.order_line_id
      JOIN products p ON p.id=u.product_id LEFT JOIN work_orders w ON w.id=u.work_order_id WHERE l.order_id=? ORDER BY u.id`).all(id);
  o.shipments = db.prepare('SELECT id, ship_no, status, shipped_at, carrier FROM shipments WHERE order_id=? ORDER BY id').all(id);
  return o;
}

function listOrders(db, { status, q } = {}) {
  return db.prepare(`SELECT o.*,
      (SELECT SUM(qty) FROM order_lines WHERE order_id=o.id) AS total_qty,
      (SELECT COUNT(*) FROM fg_units u JOIN order_lines l ON l.id=u.order_line_id WHERE l.order_id=o.id AND u.status='SIPARISE_AYRILDI') AS reserved,
      (SELECT COUNT(*) FROM fg_units u JOIN order_lines l ON l.id=u.order_line_id WHERE l.order_id=o.id AND u.status='SEVK_EDILDI') AS shipped,
      (SELECT GROUP_CONCAT(p.sku||' x'||l.qty, ', ') FROM order_lines l JOIN products p ON p.id=l.product_id WHERE l.order_id=o.id) AS items
    FROM orders o WHERE (? IS NULL OR o.status=?) AND (? IS NULL OR o.order_no LIKE ? OR o.customer_name LIKE ?
      OR EXISTS (SELECT 1 FROM order_lines l JOIN products p ON p.id=l.product_id WHERE l.order_id=o.id AND p.sku LIKE ?))
    ORDER BY CASE o.status WHEN 'ACIK' THEN 0 ELSE 1 END, COALESCE(o.due_date,'9999'), o.id DESC LIMIT 500`)
    .all(status || null, status || null, q || null, `%${q}%`, `%${q}%`, `%${q}%`)
    .map(o => ({ ...o, outstanding: Math.max(0, (o.total_qty || 0) - o.reserved - o.shipped) }));
}

/** Siparişe ayrılmış ürünleri sevk eder (kısmi sevkiyat desteklenir). */
function shipOrder(db, user, id, info = {}) {
  return db.transaction(() => {
    const o = orderDetail(db, id);
    if (o.status !== 'ACIK') throw new AppError('Yalnız açık siparişler sevk edilebilir.');
    const lines = o.lines.filter(l => l.reserved > 0).map(l => ({ product_id: l.product_id, qty: l.reserved }));
    if (!lines.length) throw new AppError('Bu siparişe ayrılmış, sevke hazır ürün yok.');
    const sid = wh.createShipment(db, user, {
      customer_name: o.customer_name, recipient_type: o.recipient_type, carrier: info.carrier || o.carrier, order_no: o.order_no,
      address: o.address, tracking_no: info.tracking_no, waybill_no: info.waybill_no, vehicle_plate: info.vehicle_plate, driver_name: info.driver_name,
      notes: `Sipariş ${o.order_no}`,
    }, lines, { allowShortage: true, order_id: o.id });
    wh.confirmShipment(db, user, sid, { barcodes: info.barcodes || [] });
    closeIfDone(db, user, id);
    return sid;
  })();
}

function closeIfDone(db, user, id) {
  const o = orderDetail(db, id);
  if (o.status === 'ACIK' && o.lines.every(l => l.shipped >= l.qty)) {
    db.prepare("UPDATE orders SET status='TAMAMLANDI' WHERE id=?").run(id);
    audit(db, user, 'SIPARIS_TAMAMLANDI', 'order', o.order_no, {});
  }
}

function cancelOrder(db, user, id, reason) {
  reason = must(reason, 'İptal nedeni');
  db.transaction(() => {
    const o = orderDetail(db, id);
    if (o.status !== 'ACIK') throw new AppError('Yalnız açık siparişler iptal edilebilir.');
    const released = db.prepare(`UPDATE fg_units SET status='DEPODA', order_line_id=NULL,
        location_code=CASE WHEN location_code='SEVK-ALANI' THEN 'DEPO-GIRIS' ELSE location_code END
      WHERE status='SIPARISE_AYRILDI' AND order_line_id IN (SELECT id FROM order_lines WHERE order_id=?)`).run(id).changes;
    db.prepare("UPDATE orders SET status='IPTAL', notes=COALESCE(notes||' | ','')||? WHERE id=?").run('İPTAL: ' + reason, id);
    audit(db, user, 'SIPARIS_IPTAL', 'order', o.order_no, { reason, released });
  })();
}

/** Açık siparişlerin ürün bazında henüz karşılanmamış toplam ihtiyacı. */
function openNeedByProduct(db, productId) {
  return openLinesForProduct(db, productId).reduce((a, l) => a + outstanding(db, l.id), 0);
}

module.exports = { createOrder, orderDetail, listOrders, shipOrder, cancelOrder, allocateNewUnits, allocateFromStock, openNeedByProduct, closeIfDone };
