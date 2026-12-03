'use strict';
/**
 * Hammadde girişi, mamul depo kabulü, stok sorguları ve sevkiyat (kargo çıkışı).
 */
const { nextNo, now } = require('../db');
const { audit } = require('../audit');
const { AppError, toInt, toNum, req } = require('../errors');

// ---------------- HAMMADDE ----------------
function receiveMaterial(db, user, { material_id, lot_no, waybill_no, supplier, qty, unit_price }) {
  const m = db.prepare('SELECT * FROM materials WHERE id=?').get(material_id);
  if (!m) throw new AppError('Hammadde bulunamadı.');
  lot_no = req(lot_no, 'Lot no');
  waybill_no = req(waybill_no, 'İrsaliye no');
  supplier = req(supplier, 'Tedarikçi');
  qty = toNum(qty, 'Miktar');
  if (qty <= 0) throw new AppError('Miktar 0\'dan büyük olmalıdır.');
  const price = unit_price === '' || unit_price == null ? null : toNum(unit_price, 'Birim fiyat');
  if (db.prepare('SELECT 1 FROM material_lots WHERE material_id=? AND lot_no=?').get(material_id, lot_no)) {
    throw new AppError(`"${m.code}" için "${lot_no}" lot numarası daha önce girilmiş.`);
  }
  return db.transaction(() => {
    const ts = now();
    const lot = db.prepare(`INSERT INTO material_lots(material_id,lot_no,waybill_no,supplier,qty_in,qty_remaining,unit_price,received_at,received_by)
                            VALUES (?,?,?,?,?,?,?,?,?)`).run(material_id, lot_no, waybill_no, supplier, qty, qty, price, ts, user.id);
    db.prepare(`INSERT INTO material_movements(material_id,lot_id,movement_type,qty,note,user_id,created_at) VALUES (?,?,'GIRIS',?,?,?,?)`)
      .run(material_id, lot.lastInsertRowid, qty, `İrsaliye ${waybill_no} / ${supplier}`, user.id, ts);
    db.prepare('UPDATE materials SET stock_qty=round(stock_qty+?,4) WHERE id=?').run(qty, material_id);
    audit(db, user, 'HAMMADDE_GIRIS', 'material', m.code, { lot_no, waybill_no, supplier, qty });
    return lot.lastInsertRowid;
  })();
}

/** Sayım düzeltmesi: fiili sayım ile sistem stoğu arasındaki farkı FIFO lotlara yansıtır. */
function adjustMaterial(db, user, { material_id, counted_qty, note }) {
  const m = db.prepare('SELECT * FROM materials WHERE id=?').get(material_id);
  if (!m) throw new AppError('Hammadde bulunamadı.');
  const counted = toNum(counted_qty, 'Sayılan miktar');
  note = req(note, 'Açıklama');
  const diff = Math.round((counted - m.stock_qty) * 10000) / 10000;
  if (diff === 0) throw new AppError('Sayım sonucu sistem stoğu ile aynı; düzeltme gerekmiyor.');
  db.transaction(() => {
    const ts = now();
    if (diff > 0) {
      const lot = db.prepare(`INSERT INTO material_lots(material_id,lot_no,waybill_no,supplier,qty_in,qty_remaining,received_at,received_by)
                              VALUES (?,?,?,?,?,?,?,?)`).run(m.id, 'SAYIM-' + Date.now(), '-', 'Sayım fazlası', diff, diff, ts, user.id);
      db.prepare(`INSERT INTO material_movements(material_id,lot_id,movement_type,qty,note,user_id,created_at) VALUES (?,?,'SAYIM_DUZELTME',?,?,?,?)`)
        .run(m.id, lot.lastInsertRowid, diff, note, user.id, ts);
    } else {
      let need = -diff;
      for (const lot of db.prepare('SELECT * FROM material_lots WHERE material_id=? AND qty_remaining>0 ORDER BY received_at,id').all(m.id)) {
        if (need <= 0) break;
        const take = Math.min(need, lot.qty_remaining);
        db.prepare('UPDATE material_lots SET qty_remaining=round(qty_remaining-?,4) WHERE id=?').run(take, lot.id);
        db.prepare(`INSERT INTO material_movements(material_id,lot_id,movement_type,qty,note,user_id,created_at) VALUES (?,?,'SAYIM_DUZELTME',?,?,?,?)`)
          .run(m.id, lot.id, -take, note, user.id, ts);
        need = Math.round((need - take) * 10000) / 10000;
      }
    }
    db.prepare('UPDATE materials SET stock_qty=? WHERE id=?').run(counted, m.id);
    audit(db, user, 'HAMMADDE_SAYIM', 'material', m.code, { before: m.stock_qty, counted, diff, note });
  })();
}

// ---------------- MAMUL DEPO ----------------
/** Paketlenmiş ürünlerin raf adresine yerleştirilerek stoğa alınması. */
function stockIn(db, user, { barcodes, location_code }) {
  location_code = req(location_code, 'Raf/adres');
  const loc = db.prepare('SELECT * FROM locations WHERE code=? AND active=1').get(location_code);
  if (!loc) throw new AppError(`"${location_code}" geçerli bir depo adresi değil.`);
  const list = [...new Set((barcodes || []).map(b => String(b).trim().toUpperCase()).filter(Boolean))];
  if (!list.length) throw new AppError('En az bir ürün barkodu okutulmalıdır.');
  return db.transaction(() => {
    const errs = [];
    const units = list.map(bc => {
      const u = db.prepare('SELECT u.*, p.sku FROM fg_units u JOIN products p ON p.id=u.product_id WHERE u.barcode=?').get(bc);
      if (!u) errs.push(`${bc}: barkod bulunamadı`);
      else if (!['PAKETLENDI', 'DEPODA'].includes(u.status)) errs.push(`${bc}: durumu "${u.status}" (yalnız paketlenmiş/depodaki ürünler rafa yerleştirilebilir)`);
      return u;
    });
    if (errs.length) throw new AppError('Depo girişi yapılamadı:\n' + errs.join('\n'));
    const ts = now();
    const upd = db.prepare("UPDATE fg_units SET status='DEPODA', location_code=?, stocked_at=?, stocked_by=? WHERE id=?");
    for (const u of units) upd.run(location_code, ts, user.id, u.id);
    const bySku = {};
    for (const u of units) bySku[u.sku] = (bySku[u.sku] || 0) + 1;
    audit(db, user, 'DEPO_GIRIS', 'fg_unit', location_code, { count: units.length, bySku });
    return units.length;
  })();
}

function moveLocation(db, user, { barcode, location_code }) {
  const u = db.prepare("SELECT * FROM fg_units WHERE barcode=?").get(String(barcode || '').trim().toUpperCase());
  if (!u) throw new AppError('Barkod bulunamadı.');
  if (u.status !== 'DEPODA') throw new AppError('Yalnız depodaki ürünün adresi değiştirilebilir.');
  if (!db.prepare('SELECT 1 FROM locations WHERE code=? AND active=1').get(location_code)) throw new AppError('Geçersiz depo adresi.');
  db.prepare('UPDATE fg_units SET location_code=? WHERE id=?').run(location_code, u.id);
  audit(db, user, 'DEPO_ADRES_DEGISTIR', 'fg_unit', u.barcode, { from: u.location_code, to: location_code });
}

/** Ürün bazlı stok: depoda, açık sevk emirlerinde ayrılan ve serbest adet. */
function stockSummary(db, { q } = {}) {
  const rows = db.prepare(`
    SELECT p.id, p.sku, p.name, p.model, p.category, p.color, p.variant, p.package_count,
      (SELECT COUNT(*) FROM fg_units u WHERE u.product_id=p.id AND u.status='DEPODA') AS on_hand,
      (SELECT COUNT(*) FROM fg_units u WHERE u.product_id=p.id AND (u.status='PAKETLENDI' OR (u.status='DEPODA' AND u.location_code='DEPO-GIRIS'))) AS awaiting_stock_in,
      (SELECT COALESCE(SUM(l.qty),0) FROM shipment_lines l JOIN shipments s ON s.id=l.shipment_id
         WHERE l.product_id=p.id AND s.status='EMIR' AND s.order_id IS NULL) AS reserved,
      (SELECT COUNT(*) FROM fg_units u WHERE u.product_id=p.id AND u.status='SIPARISE_AYRILDI') AS reserved_orders,
      (SELECT COALESCE(SUM(ol.qty),0) FROM order_lines ol JOIN orders o ON o.id=ol.order_id WHERE ol.product_id=p.id AND o.status='ACIK')
        - (SELECT COUNT(*) FROM fg_units u JOIN order_lines ol ON ol.id=u.order_line_id JOIN orders o ON o.id=ol.order_id
           WHERE ol.product_id=p.id AND o.status='ACIK' AND u.status IN ('SIPARISE_AYRILDI','SEVK_EDILDI')) AS order_waiting,
      (SELECT GROUP_CONCAT(location_code||' ('||c||')', ', ') FROM
         (SELECT location_code, COUNT(*) c FROM fg_units u WHERE u.product_id=p.id AND u.status='DEPODA' GROUP BY location_code)) AS locations
    FROM products p WHERE p.active=1 ORDER BY p.category, p.sku`).all();
  const term = (q || '').toLocaleLowerCase('tr');
  return rows
    .map(r => ({ ...r, free: Math.max(0, r.on_hand - r.reserved) }))
    .filter(r => !term || [r.sku, r.name, r.model, r.category, r.color].join(' ').toLocaleLowerCase('tr').includes(term));
}

function freeStock(db, productId) {
  const on = db.prepare("SELECT COUNT(*) c FROM fg_units WHERE product_id=? AND status='DEPODA'").get(productId).c;
  const res = db.prepare(`SELECT COALESCE(SUM(l.qty),0) c FROM shipment_lines l JOIN shipments s ON s.id=l.shipment_id
                          WHERE l.product_id=? AND s.status='EMIR' AND s.order_id IS NULL`).get(productId).c;
  return { on_hand: on, reserved: res, free: Math.max(0, on - res) };
}

// ---------------- SEVKİYAT ----------------
function validateHeader(h) {
  return {
    recipient_type: h.recipient_type === 'BAYI' ? 'BAYI' : 'MUSTERI',
    customer_name: req(h.customer_name, 'Müşteri / bayi adı'),
    carrier: req(h.carrier, 'Kargo / nakliye firması'),
    tracking_no: h.tracking_no?.trim() || null,
    vehicle_plate: h.vehicle_plate?.trim()?.toLocaleUpperCase('tr') || null,
    driver_name: h.driver_name?.trim() || null,
    waybill_no: h.waybill_no?.trim() || null,
    order_no: h.order_no?.trim() || null,
    address: h.address?.trim() || null,
    planned_date: h.planned_date || null,
    notes: h.notes?.trim() || null,
  };
}

function normalizeLines(db, lines) {
  if (!Array.isArray(lines) || !lines.length) throw new AppError('Sevkiyatta en az bir ürün satırı olmalıdır.');
  const map = new Map();
  for (const [i, l] of lines.entries()) {
    const p = l.product_id ? db.prepare('SELECT * FROM products WHERE id=?').get(l.product_id)
                           : db.prepare('SELECT * FROM products WHERE sku=?').get(String(l.sku || '').trim());
    if (!p) throw new AppError(`${i + 1}. satır: ürün bulunamadı (${l.sku || l.product_id}).`);
    const qty = toInt(l.qty, `${i + 1}. satır adet`);
    map.set(p.id, { product: p, qty: (map.get(p.id)?.qty || 0) + qty });
  }
  return [...map.values()];
}

/** Sevk emri oluşturur (stok ayrılır ama düşülmez). */
function createShipment(db, user, header, lines, { reconciliation_id = null, allowShortage = false, order_id = null } = {}) {
  const h = validateHeader(header);
  const ls = normalizeLines(db, lines);
  return db.transaction(() => {
    if (!allowShortage) {
      const errs = [];
      for (const l of ls) {
        const s = freeStock(db, l.product.id);
        if (l.qty > s.free) errs.push(`${l.product.sku} ${l.product.name}: talep ${l.qty}, serbest stok ${s.free} (depoda ${s.on_hand}, emirlerde ayrılmış ${s.reserved})`);
      }
      if (errs.length) throw new AppError('Yetersiz mamul stoğu — sevk emri oluşturulamadı:\n' + errs.join('\n'), 409);
    }
    const ship_no = nextNo(db, 'SV');
    const info = db.prepare(`INSERT INTO shipments(ship_no,status,recipient_type,customer_name,carrier,tracking_no,vehicle_plate,driver_name,waybill_no,order_no,address,planned_date,reconciliation_id,order_id,notes,created_by,created_at)
      VALUES (@ship_no,'EMIR',@recipient_type,@customer_name,@carrier,@tracking_no,@vehicle_plate,@driver_name,@waybill_no,@order_no,@address,@planned_date,@reconciliation_id,@order_id,@notes,@created_by,@created_at)`)
      .run({ ...h, ship_no, reconciliation_id, order_id, created_by: user.id, created_at: now() });
    const ins = db.prepare('INSERT INTO shipment_lines(shipment_id,product_id,qty) VALUES (?,?,?)');
    for (const l of ls) ins.run(info.lastInsertRowid, l.product.id, l.qty);
    audit(db, user, 'SEVK_EMRI_OLUSTUR', 'shipment', ship_no, { ...h, lines: ls.map(l => ({ sku: l.product.sku, qty: l.qty })) });
    return info.lastInsertRowid;
  })();
}

/**
 * Kargo çıkışı: emirdeki ürünleri depodan düşer. Okutulan barkodlar öncelikli kullanılır,
 * kalan adetler FIFO (en eski depo girişi) seçilir. Stok yetersizse çıkış engellenir.
 */
function confirmShipment(db, user, shipmentId, { barcodes = [], tracking_no, waybill_no, vehicle_plate, driver_name } = {}) {
  return db.transaction(() => {
    const s = db.prepare('SELECT * FROM shipments WHERE id=?').get(shipmentId);
    if (!s) throw new AppError('Sevkiyat bulunamadı.', 404);
    if (s.status !== 'EMIR') throw new AppError(`${s.ship_no} durumu "${s.status}"; çıkış yapılamaz.`);
    const lines = db.prepare('SELECT l.*, p.sku, p.name FROM shipment_lines l JOIN products p ON p.id=l.product_id WHERE shipment_id=?').all(s.id);
    const scanned = [...new Set(barcodes.map(b => String(b).trim().toUpperCase()).filter(Boolean))];
    // Sipariş sevkiyatı: yalnız o siparişe ayrılmış ürünler; diğerleri: depodaki serbest ürünler
    const okStatus = s.order_id ? 'SIPARISE_AYRILDI' : 'DEPODA';
    const orderFilter = s.order_id ? `AND order_line_id IN (SELECT id FROM order_lines WHERE order_id=${Number(s.order_id)})` : '';
    const picked = new Map(lines.map(l => [l.product_id, []]));
    const errs = [];
    for (const bc of scanned) {
      const u = db.prepare('SELECT * FROM fg_units WHERE barcode=?').get(bc);
      if (!u) { errs.push(`${bc}: barkod bulunamadı`); continue; }
      if (u.status !== okStatus || (s.order_id && !db.prepare(`SELECT 1 FROM fg_units WHERE id=? ${orderFilter}`).get(u.id))) {
        errs.push(`${bc}: ${s.order_id ? 'bu siparişe ayrılmış değil' : 'depoda değil'} (${u.status})`); continue;
      }
      const arr = picked.get(u.product_id);
      const line = lines.find(l => l.product_id === u.product_id);
      if (!arr) { errs.push(`${bc}: bu sevkiyatta olmayan bir ürün`); continue; }
      if (arr.length >= line.qty) { errs.push(`${bc}: ${line.sku} için emir adedi (${line.qty}) aşıldı`); continue; }
      arr.push(u.id);
    }
    for (const l of lines) {
      const arr = picked.get(l.product_id);
      const need = l.qty - arr.length;
      if (need > 0) {
        const ids = db.prepare(`SELECT id FROM fg_units WHERE product_id=? AND status='${okStatus}' ${orderFilter} ${arr.length ? `AND id NOT IN (${arr.join(',')})` : ''}
                                ORDER BY stocked_at, id LIMIT ?`).all(l.product_id, need).map(r => r.id);
        if (ids.length < need) errs.push(`${l.sku} ${l.name}: emir ${l.qty} adet, depoda yalnızca ${arr.length + ids.length} adet var`);
        arr.push(...ids);
      }
    }
    if (errs.length) throw new AppError('Kargo çıkışı yapılamadı:\n' + errs.join('\n'), 409);
    const ts = now();
    const upd = db.prepare("UPDATE fg_units SET status='SEVK_EDILDI', shipment_id=?, shipped_at=? WHERE id=?");
    for (const arr of picked.values()) for (const id of arr) upd.run(s.id, ts, id);
    db.prepare(`UPDATE shipments SET status='CIKIS_YAPILDI', shipped_at=?, shipped_by=?,
                tracking_no=COALESCE(?,tracking_no), waybill_no=COALESCE(?,waybill_no),
                vehicle_plate=COALESCE(?,vehicle_plate), driver_name=COALESCE(?,driver_name) WHERE id=?`)
      .run(ts, user.id, tracking_no || null, waybill_no || null, vehicle_plate || null, driver_name || null, s.id);
    audit(db, user, 'KARGO_CIKIS', 'shipment', s.ship_no, {
      customer: s.customer_name, carrier: s.carrier, order_no: s.order_no, waybill_no: waybill_no || s.waybill_no,
      lines: lines.map(l => ({ sku: l.sku, qty: l.qty })), scanned: scanned.length,
    });
    return { units: [...picked.values()].flat().length };
  })();
}

function cancelShipment(db, user, id, reason) {
  const s = db.prepare('SELECT * FROM shipments WHERE id=?').get(id);
  if (!s) throw new AppError('Sevkiyat bulunamadı.', 404);
  if (s.status !== 'EMIR') throw new AppError('Yalnız çıkışı yapılmamış sevk emirleri iptal edilebilir.');
  reason = req(reason, 'İptal nedeni');
  db.transaction(() => {
    db.prepare("UPDATE shipments SET status='IPTAL', notes=COALESCE(notes||' | ','')||? WHERE id=?").run('İPTAL: ' + reason, id);
    audit(db, user, 'SEVK_EMRI_IPTAL', 'shipment', s.ship_no, { reason });
  })();
}

function shipmentDetail(db, id) {
  const s = db.prepare(`SELECT s.*, u1.full_name AS created_by_name, u2.full_name AS shipped_by_name FROM shipments s
                        LEFT JOIN users u1 ON u1.id=s.created_by LEFT JOIN users u2 ON u2.id=s.shipped_by WHERE s.id=?`).get(id);
  if (!s) throw new AppError('Sevkiyat bulunamadı.', 404);
  s.lines = db.prepare(`SELECT l.*, p.sku, p.name, p.package_count,
      (SELECT COUNT(*) FROM fg_units u WHERE u.product_id=l.product_id AND u.status='DEPODA') AS on_hand
      FROM shipment_lines l JOIN products p ON p.id=l.product_id WHERE shipment_id=?`).all(id);
  s.units = db.prepare(`SELECT u.barcode, u.location_code, p.sku FROM fg_units u JOIN products p ON p.id=u.product_id WHERE shipment_id=? ORDER BY p.sku, u.barcode`).all(id);
  return s;
}

module.exports = { receiveMaterial, adjustMaterial, stockIn, moveLocation, stockSummary, freeStock,
  createShipment, confirmShipment, cancelShipment, shipmentDetail };
