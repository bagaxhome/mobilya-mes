'use strict';
/**
 * İŞ EMRİ TALEPLERİ
 *  - Operatör (kendi istasyonu), Depo ve Planlama personeli iş emri TALEBİ açar.
 *  - Operatör yalnızca rotasında kendi istasyonu bulunan ürünler için talep açabilir.
 *  - Talep, Yönetici onaylayana kadar istasyonlarda GÖRÜNMEZ (iş emri değildir).
 *  - Yönetici onaylarken adet / öncelik / termini düzeltebilir; onayda normal iş emri oluşur
 *    ve rotadaki ilk istasyonun kuyruğuna düşer. Red durumunda gerekçe zorunludur.
 *  Durum akışı: ONAY_BEKLIYOR → ONAYLANDI (iş emri bağlanır) | REDDEDILDI | IPTAL (talep eden geri çeker)
 */
const { nextNo, now } = require('../db');
const { audit } = require('../audit');
const { AppError, toInt, req: must } = require('../errors');
const { createWorkOrder } = require('./production');

function departmentOf(user) {
  if (user.role === 'OPERATOR') return user.station_code;
  return user.role; // DEPO, PLANLAMA, YONETICI
}

function createRequest(db, user, { product_id, qty, priority = 3, due_date = null, reason }) {
  const p = db.prepare('SELECT * FROM products WHERE id=? AND active=1').get(product_id);
  if (!p) throw new AppError('Ürün bulunamadı veya pasif.');
  qty = toInt(qty, 'Adet', { min: 1, max: 100000 });
  priority = toInt(priority, 'Öncelik', { min: 1, max: 4 });
  reason = must(reason, 'Talep gerekçesi');
  if (due_date && !/^\d{4}-\d{2}-\d{2}$/.test(due_date)) throw new AppError('Termin tarihi geçersiz.');
  if (user.role === 'OPERATOR') {
    const st = user.station_code;
    const onRoute = db.prepare('SELECT 1 FROM product_routes WHERE product_id=? AND station_code=?').get(p.id, st)
      || db.prepare('SELECT 1 FROM product_parts pp JOIN part_routes r ON r.part_id=pp.part_id WHERE pp.product_id=? AND r.station_code=?').get(p.id, st)
      || (st === 'PAKETLEME' && db.prepare('SELECT 1 FROM product_parts WHERE product_id=?').get(p.id));
    if (!onRoute) throw new AppError(`"${p.sku}" ürünü sizin bölümünüzden (${user.station_code}) geçmiyor; yalnızca kendi bölümünüzle ilgili talep açabilirsiniz.`, 403);
  }
  return db.transaction(() => {
    const req_no = nextNo(db, 'TL');
    const r = db.prepare(`INSERT INTO work_order_requests(req_no,department,product_id,qty,priority,due_date,reason,requested_by,requested_at)
                          VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(req_no, departmentOf(user), p.id, qty, priority, due_date || null, reason, user.id, now());
    audit(db, user, 'TALEP_OLUSTUR', 'work_order_request', req_no, { sku: p.sku, qty, priority, due_date, reason });
    return r.lastInsertRowid;
  })();
}

function loadPending(db, id) {
  const r = db.prepare('SELECT * FROM work_order_requests WHERE id=?').get(id);
  if (!r) throw new AppError('Talep bulunamadı.', 404);
  if (r.status !== 'ONAY_BEKLIYOR') throw new AppError(`${r.req_no} zaten "${r.status}" durumunda.`);
  return r;
}

/** Yönetici onayı: (isteğe bağlı düzeltmelerle) iş emri oluşturur. */
function approveRequest(db, user, id, { qty, priority, due_date, note } = {}) {
  return db.transaction(() => {
    const r = loadPending(db, id);
    const woQty = qty === undefined || qty === '' ? r.qty : qty;
    const woPrio = priority === undefined || priority === '' ? r.priority : priority;
    const woDue = due_date === undefined ? r.due_date : (due_date || null);
    const requester = db.prepare('SELECT full_name FROM users WHERE id=?').get(r.requested_by);
    const woId = createWorkOrder(db, user, {
      product_id: r.product_id, qty: woQty, priority: woPrio, due_date: woDue,
      notes: `Talep ${r.req_no} (${r.department} — ${requester?.full_name || ''}): ${r.reason}${note ? ' | Onay notu: ' + note : ''}`,
    });
    db.prepare(`UPDATE work_order_requests SET status='ONAYLANDI', reviewed_by=?, reviewed_at=?, review_note=?, work_order_id=? WHERE id=?`)
      .run(user.id, now(), note || null, woId, r.id);
    const wo = db.prepare('SELECT wo_no, qty FROM work_orders WHERE id=?').get(woId);
    audit(db, user, 'TALEP_ONAYLA', 'work_order_request', r.req_no, { wo_no: wo.wo_no, requested_qty: r.qty, approved_qty: wo.qty, note });
    return { work_order_id: woId, wo_no: wo.wo_no };
  })();
}

function rejectRequest(db, user, id, reason) {
  reason = must(reason, 'Red gerekçesi');
  db.transaction(() => {
    const r = loadPending(db, id);
    db.prepare(`UPDATE work_order_requests SET status='REDDEDILDI', reviewed_by=?, reviewed_at=?, review_note=? WHERE id=?`).run(user.id, now(), reason, r.id);
    audit(db, user, 'TALEP_REDDET', 'work_order_request', r.req_no, { reason });
  })();
}

function cancelRequest(db, user, id) {
  db.transaction(() => {
    const r = loadPending(db, id);
    if (r.requested_by !== user.id && user.role !== 'YONETICI') throw new AppError('Yalnızca kendi talebinizi geri çekebilirsiniz.', 403);
    db.prepare(`UPDATE work_order_requests SET status='IPTAL', reviewed_at=? WHERE id=?`).run(now(), r.id);
    audit(db, user, 'TALEP_GERI_CEK', 'work_order_request', r.req_no, {});
  })();
}

/** Yönetici/Planlama tüm talepleri, diğer personel yalnızca kendi taleplerini görür. */
function listRequests(db, user, { status } = {}) {
  const seeAll = ['YONETICI', 'PLANLAMA'].includes(user.role);
  return db.prepare(`SELECT r.*, p.sku, p.name AS product_name, u.full_name AS requested_by_name, v.full_name AS reviewed_by_name,
      w.wo_no, w.status AS wo_status
    FROM work_order_requests r JOIN products p ON p.id=r.product_id JOIN users u ON u.id=r.requested_by
    LEFT JOIN users v ON v.id=r.reviewed_by LEFT JOIN work_orders w ON w.id=r.work_order_id
    WHERE (? IS NULL OR r.status=?) AND (? = 1 OR r.requested_by=?)
    ORDER BY CASE r.status WHEN 'ONAY_BEKLIYOR' THEN 0 ELSE 1 END, r.priority, r.id DESC LIMIT 500`)
    .all(status || null, status || null, seeAll ? 1 : 0, user.id);
}

function pendingCount(db) {
  return db.prepare("SELECT COUNT(*) c FROM work_order_requests WHERE status='ONAY_BEKLIYOR'").get().c;
}

module.exports = { createRequest, approveRequest, rejectRequest, cancelRequest, listRequests, pendingCount };
