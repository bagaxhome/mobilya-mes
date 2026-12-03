'use strict';
/** Kullanıcıya gösterilecek, anlaşılır Türkçe hata. */
class AppError extends Error {
  constructor(message, status = 400, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

/** Pozitif tam sayı doğrulaması (0'a izin verilebilir). */
function toInt(v, field, { min = 1, max = 1e7 } = {}) {
  if (v === '' || v === null || v === undefined) throw new AppError(`${field} boş bırakılamaz.`);
  const n = typeof v === 'number' ? v : Number(String(v).trim().replace(',', '.'));
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new AppError(`${field} tam sayı olmalıdır (girilen: "${v}").`);
  if (n < min) throw new AppError(`${field} en az ${min} olmalıdır.`);
  if (n > max) throw new AppError(`${field} en fazla ${max} olabilir.`);
  return n;
}

function toNum(v, field, { min = 0 } = {}) {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').trim().replace(',', '.'));
  if (!Number.isFinite(n)) throw new AppError(`${field} sayısal olmalıdır (girilen: "${v}").`);
  if (n < min) throw new AppError(`${field} en az ${min} olmalıdır.`);
  return n;
}

function req(v, field) {
  const s = (v ?? '').toString().trim();
  if (!s) throw new AppError(`${field} zorunludur.`);
  return s;
}

module.exports = { AppError, toInt, toNum, req };
