'use strict';
/**
 * Denetim izi: Her kayıt bir önceki kaydın özetini (hash) içerir (hash zinciri).
 * Tablo tetikleyicilerle UPDATE/DELETE'e kapalıdır; zincir doğrulaması ile
 * veritabanı dosyası dışarıdan oynanmışsa da tespit edilir.
 */
const crypto = require('crypto');
const { now } = require('./db');

function hashOf(prev, ts, userId, action, entity, entityId, details) {
  return crypto.createHash('sha256')
    .update([prev, ts, userId ?? '', action, entity, entityId ?? '', details].join('|'))
    .digest('hex');
}

function audit(db, user, action, entity, entityId, details = {}) {
  const last = db.prepare('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1').get();
  const prev = last ? last.hash : 'GENESIS';
  const ts = now();
  const d = JSON.stringify(details);
  const eid = entityId == null ? null : String(entityId);
  const h = hashOf(prev, ts, user?.id, action, entity, eid, d);
  db.prepare(`INSERT INTO audit_log(ts,user_id,username,action,entity,entity_id,details,prev_hash,hash)
              VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(ts, user?.id ?? null, user?.username ?? 'sistem', action, entity, eid, d, prev, h);
}

function verifyChain(db) {
  let prev = 'GENESIS';
  let count = 0;
  for (const r of db.prepare('SELECT * FROM audit_log ORDER BY id').iterate()) {
    const h = hashOf(prev, r.ts, r.user_id, r.action, r.entity, r.entity_id, r.details);
    if (r.prev_hash !== prev || r.hash !== h) return { ok: false, count, brokenAt: r.id };
    prev = r.hash;
    count++;
  }
  return { ok: true, count };
}

module.exports = { audit, verifyChain };
