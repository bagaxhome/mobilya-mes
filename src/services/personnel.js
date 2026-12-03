'use strict';
/**
 * PERSONEL, MAKİNE VE DEVAMSIZLIK
 *  - Her bölümün (birimin) personel listesi: ad soyad, sicil no, görev, telefon.
 *  - Makineler bir bölüme bağlıdır; personel bir makineye atanır ("makine başında kim var").
 *    Bir makinede birden çok kişi (ör. usta + yardımcı, vardiyalar) çalışabilir.
 *  - Devamsızlık: personel + gün başına tek kayıt. Kayıt yoksa o gün "işaretlenmedi" sayılır.
 *  - Personel ve makineler silinmez, pasif yapılır (geçmiş devamsızlık kayıtları korunur).
 */
const { now } = require('../db');
const { audit } = require('../audit');
const { AppError, req: must } = require('../errors');

const ATT_STATUSES = {
  GELDI: 'Geldi',
  GEC_GELDI: 'Geç geldi',
  YARIM_GUN: 'Yarım gün',
  IZINLI: 'İzinli',
  RAPORLU: 'Raporlu',
  GELMEDI: 'Gelmedi (mazeretsiz)',
};
// İşte olmayan sayılan durumlar (makine başı uyarısı ve devamsızlık özeti için)
const ABSENT = ['IZINLI', 'RAPORLU', 'GELMEDI'];

const isYmd = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
function ymd(v, field) {
  if (!isYmd(v)) throw new AppError(`${field} geçersiz (YYYY-AA-GG bekleniyor).`);
  return v;
}
const opt = v => { const s = (v ?? '').toString().trim(); return s || null; };

function department(db, code) {
  const d = db.prepare('SELECT * FROM departments WHERE code=?').get(String(code || ''));
  if (!d) throw new AppError('Bölüm bulunamadı.');
  return d;
}

// ---------------- BÖLÜMLER ----------------
function listDepartments(db) {
  return db.prepare(`SELECT d.*,
      (SELECT COUNT(*) FROM personnel p WHERE p.department_code=d.code AND p.active=1) AS personnel_count,
      (SELECT COUNT(*) FROM machines m WHERE m.department_code=d.code AND m.active=1) AS machine_count
    FROM departments d ORDER BY d.seq, d.name`).all();
}

function createDepartment(db, user, { code, name }) {
  name = must(name, 'Bölüm adı');
  code = must(code, 'Bölüm kodu').toLocaleUpperCase('tr').replace(/\s+/g, '_');
  if (!/^[A-Z0-9_ÇĞİÖŞÜ-]{2,30}$/.test(code)) throw new AppError('Bölüm kodu 2-30 karakter; harf, rakam, "_" veya "-" olmalıdır.');
  if (db.prepare('SELECT 1 FROM departments WHERE code=?').get(code)) throw new AppError('Bu bölüm kodu zaten kayıtlı.');
  const seq = (db.prepare('SELECT MAX(seq) m FROM departments').get().m || 0) + 1;
  db.prepare('INSERT INTO departments(code,name,seq) VALUES (?,?,?)').run(code, name, seq);
  audit(db, user, 'BOLUM_OLUSTUR', 'department', code, { name });
  return code;
}

// ---------------- MAKİNELER ----------------
/** Makineler + başındaki personel ve seçilen gündeki devam durumları. */
function listMachines(db, { department: dep, date, all } = {}) {
  date = isYmd(date) ? date : null;
  const where = []; const args = [];
  if (!all) where.push('m.active=1');
  if (dep) { where.push('m.department_code=?'); args.push(dep); }
  const machines = db.prepare(`SELECT m.*, d.name AS department_name FROM machines m JOIN departments d ON d.code=m.department_code
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY d.seq, m.code`).all(...args);
  const staff = db.prepare(`SELECT p.id, p.full_name, p.title, p.sicil_no, a.status AS att_status, a.note AS att_note
    FROM personnel p LEFT JOIN attendance a ON a.personnel_id=p.id AND a.work_date=?
    WHERE p.machine_id=? AND p.active=1 ORDER BY p.full_name`);
  return machines.map(m => {
    const operators = staff.all(date, m.id);
    const present = operators.filter(o => o.att_status && !ABSENT.includes(o.att_status)).length;
    return { ...m, operators, present_count: present, unattended: !!date && operators.length > 0 && operators.every(o => ABSENT.includes(o.att_status)) };
  });
}

function saveMachine(db, user, b, id) {
  const name = must(b.name, 'Makine adı');
  const code = must(b.code, 'Makine kodu').toLocaleUpperCase('tr');
  const dep = department(db, b.department_code).code;
  const dup = db.prepare('SELECT id FROM machines WHERE code=?').get(code);
  if (dup && dup.id !== id) throw new AppError('Bu makine kodu zaten kayıtlı.');
  const isNew = !id;
  return db.transaction(() => {
    if (id) {
      const m = db.prepare('SELECT * FROM machines WHERE id=?').get(id);
      if (!m) throw new AppError('Makine bulunamadı.', 404);
      const active = typeof b.active === 'boolean' ? (b.active ? 1 : 0) : m.active;
      db.prepare('UPDATE machines SET code=?, name=?, department_code=?, notes=?, active=? WHERE id=?').run(code, name, dep, opt(b.notes), active, id);
      // Pasif yapılan makineden personel boşa çıkar
      if (!active) db.prepare('UPDATE personnel SET machine_id=NULL WHERE machine_id=?').run(id);
    } else {
      id = Number(db.prepare('INSERT INTO machines(code,name,department_code,notes,created_at) VALUES (?,?,?,?,?)').run(code, name, dep, opt(b.notes), now()).lastInsertRowid);
    }
    // İsteğe bağlı: makine başındaki personel listesini topluca ayarla
    if (Array.isArray(b.operator_ids)) {
      const ids = [...new Set(b.operator_ids.map(Number).filter(Boolean))];
      const getP = db.prepare('SELECT id FROM personnel WHERE id=? AND active=1');
      for (const pid of ids) if (!getP.get(pid)) throw new AppError(`Personel bulunamadı veya pasif (#${pid}).`);
      db.prepare(`UPDATE personnel SET machine_id=NULL WHERE machine_id=?${ids.length ? ` AND id NOT IN (${ids.map(() => '?').join(',')})` : ''}`).run(id, ...ids);
      const set = db.prepare('UPDATE personnel SET machine_id=? WHERE id=?');
      for (const pid of ids) set.run(id, pid);
    }
    audit(db, user, isNew ? 'MAKINE_OLUSTUR' : 'MAKINE_GUNCELLE', 'machine', code, { name, department: dep, operators: b.operator_ids });
    return id;
  })();
}

// ---------------- PERSONEL ----------------
function listPersonnel(db, { department: dep, active, q } = {}) {
  const where = []; const args = [];
  if (dep) { where.push('p.department_code=?'); args.push(dep); }
  if (active === '1' || active === true) where.push('p.active=1');
  if (active === '0' || active === false) where.push('p.active=0');
  if (q) { where.push("(p.full_name LIKE ? OR IFNULL(p.sicil_no,'') LIKE ? OR IFNULL(p.title,'') LIKE ?)"); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  return db.prepare(`SELECT p.*, d.name AS department_name, m.code AS machine_code, m.name AS machine_name
    FROM personnel p JOIN departments d ON d.code=p.department_code LEFT JOIN machines m ON m.id=p.machine_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY d.seq, p.active DESC, p.full_name`).all(...args);
}

function savePersonnel(db, user, b, id) {
  const full_name = must(b.full_name, 'Ad soyad').replace(/\s+/g, ' ');
  const dep = department(db, b.department_code).code;
  const sicil = opt(b.sicil_no);
  if (sicil) {
    const dup = db.prepare('SELECT id FROM personnel WHERE sicil_no=?').get(sicil);
    if (dup && dup.id !== id) throw new AppError('Bu sicil numarası başka bir personelde kayıtlı.');
  }
  let machine_id = b.machine_id === '' || b.machine_id == null ? null : Number(b.machine_id);
  if (machine_id && !db.prepare('SELECT 1 FROM machines WHERE id=? AND active=1').get(machine_id)) throw new AppError('Makine bulunamadı veya pasif.');
  const start_date = opt(b.start_date);
  if (start_date) ymd(start_date, 'İşe giriş tarihi');
  return db.transaction(() => {
    if (id) {
      const p = db.prepare('SELECT * FROM personnel WHERE id=?').get(id);
      if (!p) throw new AppError('Personel bulunamadı.', 404);
      const active = typeof b.active === 'boolean' ? (b.active ? 1 : 0) : p.active;
      if (!active) machine_id = null; // ayrılan personel makineden düşer
      db.prepare(`UPDATE personnel SET sicil_no=?, full_name=?, department_code=?, title=?, phone=?, machine_id=?, start_date=?, notes=?, active=? WHERE id=?`)
        .run(sicil, full_name, dep, opt(b.title), opt(b.phone), machine_id, start_date, opt(b.notes), active, id);
      audit(db, user, 'PERSONEL_GUNCELLE', 'personnel', id, { full_name, department: dep, machine_id, active });
      return id;
    }
    const r = db.prepare(`INSERT INTO personnel(sicil_no,full_name,department_code,title,phone,machine_id,start_date,notes,created_at)
                          VALUES (?,?,?,?,?,?,?,?,?)`).run(sicil, full_name, dep, opt(b.title), opt(b.phone), machine_id, start_date, opt(b.notes), now());
    audit(db, user, 'PERSONEL_OLUSTUR', 'personnel', r.lastInsertRowid, { full_name, department: dep, machine_id });
    return Number(r.lastInsertRowid);
  })();
}

// ---------------- DEVAMSIZLIK ----------------
/** Seçilen gün için aktif personel listesi + o günkü durumları (bölüm filtresiyle). */
function dailyAttendance(db, { date, department: dep } = {}) {
  date = ymd(date, 'Tarih');
  const args = [date, date];
  let where = "p.active=1 AND (p.start_date IS NULL OR p.start_date<=?)";
  if (dep) { where += ' AND p.department_code=?'; args.push(dep); }
  // Pasif personelin o güne ait kaydı varsa yine gösterilir (geçmiş günleri görüntülerken)
  const rows = db.prepare(`SELECT p.id AS personnel_id, p.full_name, p.sicil_no, p.title, p.department_code, d.name AS department_name,
      m.code AS machine_code, m.name AS machine_name, a.status, a.note, a.recorded_at, u.full_name AS recorded_by_name
    FROM personnel p JOIN departments d ON d.code=p.department_code
    LEFT JOIN machines m ON m.id=p.machine_id
    LEFT JOIN attendance a ON a.personnel_id=p.id AND a.work_date=?
    LEFT JOIN users u ON u.id=a.recorded_by
    WHERE (${where}) OR (a.status IS NOT NULL ${dep ? 'AND p.department_code=?' : ''})
    ORDER BY d.seq, p.full_name`).all(...args, ...(dep ? [dep] : []));
  const counts = Object.fromEntries(Object.keys(ATT_STATUSES).map(k => [k, 0]));
  let unmarked = 0;
  for (const r of rows) { if (r.status) counts[r.status]++; else unmarked++; }
  return { date, rows, counts, unmarked, total: rows.length };
}

/** Toplu kayıt: entries = [{ personnel_id, status, note }]; status boş → o günün kaydı silinir. */
function saveAttendance(db, user, { date, entries }) {
  date = ymd(date, 'Tarih');
  if (!Array.isArray(entries) || !entries.length) throw new AppError('Kaydedilecek devamsızlık satırı yok.');
  const getP = db.prepare('SELECT id, full_name FROM personnel WHERE id=?');
  const up = db.prepare(`INSERT INTO attendance(personnel_id,work_date,status,note,recorded_by,recorded_at) VALUES (?,?,?,?,?,?)
    ON CONFLICT(personnel_id,work_date) DO UPDATE SET status=excluded.status, note=excluded.note, recorded_by=excluded.recorded_by, recorded_at=excluded.recorded_at`);
  const del = db.prepare('DELETE FROM attendance WHERE personnel_id=? AND work_date=?');
  return db.transaction(() => {
    let n = 0;
    const changes = [];
    for (const e of entries) {
      const p = getP.get(Number(e.personnel_id));
      if (!p) throw new AppError(`Personel bulunamadı (#${e.personnel_id}).`);
      const st = opt(e.status);
      if (!st) { del.run(p.id, date); changes.push([p.id, null]); n++; continue; }
      if (!ATT_STATUSES[st]) throw new AppError(`Geçersiz devam durumu: ${st}`);
      up.run(p.id, date, st, opt(e.note), user.id, now());
      changes.push([p.id, st]); n++;
    }
    audit(db, user, 'DEVAMSIZLIK_KAYDET', 'attendance', date, { count: n, changes });
    return n;
  })();
}

/** Tarih aralığında personel bazında durum sayıları (devamsızlık özeti). */
function attendanceSummary(db, { from, to, department: dep } = {}) {
  from = ymd(from, 'Başlangıç tarihi'); to = ymd(to, 'Bitiş tarihi');
  if (from > to) throw new AppError('Başlangıç tarihi bitiş tarihinden sonra olamaz.');
  const sums = Object.keys(ATT_STATUSES).map(k => `SUM(CASE WHEN a.status='${k}' THEN 1 ELSE 0 END) AS ${k}`).join(', ');
  const args = [from, to];
  if (dep) args.push(dep);
  const rows = db.prepare(`SELECT p.id AS personnel_id, p.full_name, p.sicil_no, p.active, p.department_code, d.name AS department_name,
      m.name AS machine_name, COUNT(a.status) AS marked, ${sums}
    FROM personnel p JOIN departments d ON d.code=p.department_code
    LEFT JOIN machines m ON m.id=p.machine_id
    LEFT JOIN attendance a ON a.personnel_id=p.id AND a.work_date BETWEEN ? AND ?
    WHERE ${dep ? 'p.department_code=?' : '1=1'}
    GROUP BY p.id HAVING p.active=1 OR COUNT(a.status)>0
    ORDER BY d.seq, p.full_name`).all(...args);
  for (const r of rows) r.absent_days = ABSENT.reduce((s, k) => s + r[k], 0);
  return { from, to, statuses: ATT_STATUSES, rows };
}

/** Bir personelin tarih aralığındaki günlük kayıtları. */
function personnelHistory(db, id, { from, to } = {}) {
  const p = db.prepare('SELECT p.*, d.name AS department_name FROM personnel p JOIN departments d ON d.code=p.department_code WHERE p.id=?').get(id);
  if (!p) throw new AppError('Personel bulunamadı.', 404);
  const args = [p.id]; let w = '';
  if (isYmd(from)) { w += ' AND a.work_date>=?'; args.push(from); }
  if (isYmd(to)) { w += ' AND a.work_date<=?'; args.push(to); }
  const days = db.prepare(`SELECT a.*, u.full_name AS recorded_by_name FROM attendance a LEFT JOIN users u ON u.id=a.recorded_by
    WHERE a.personnel_id=?${w} ORDER BY a.work_date DESC LIMIT 400`).all(...args);
  return { personnel: p, days };
}

module.exports = {
  ATT_STATUSES, ABSENT, listDepartments, createDepartment, listMachines, saveMachine,
  listPersonnel, savePersonnel, dailyAttendance, saveAttendance, attendanceSummary, personnelHistory,
};
