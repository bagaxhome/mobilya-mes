'use strict';
/**
 * Veritabanı katmanı — SQLite (Node.js yerleşik node:sqlite, WAL modu).
 * Şema idempotent kurulur; denetim izi ve hareket logları tetikleyicilerle
 * değiştirilemez (UPDATE/DELETE engellenir).
 */
const path = require('path');
const fs = require('fs');
const Database = require('./sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS stations (
  code            TEXT PRIMARY KEY,                 -- EBATLAMA, BANTLAMA, CNC, PAKETLEME
  name            TEXT NOT NULL,
  seq             INTEGER NOT NULL,                 -- varsayılan rota sırası
  capacity_per_shift INTEGER NOT NULL DEFAULT 100,  -- vardiya başına adet kapasitesi (darboğaz analizi)
  status          TEXT NOT NULL DEFAULT 'AKTIF' CHECK (status IN ('AKTIF','ARIZA','BAKIM','DURDU')),
  status_note     TEXT,
  status_changed_at TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name     TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('YONETICI','PLANLAMA','OPERATOR','DEPO')),
  station_code  TEXT REFERENCES stations(code),
  password_hash TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  CHECK (role <> 'OPERATOR' OR station_code IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);

-- ===================== HAMMADDE =====================
CREATE TABLE IF NOT EXISTS materials (
  id         INTEGER PRIMARY KEY,
  code       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name       TEXT NOT NULL,
  type       TEXT NOT NULL CHECK (type IN ('LEVHA','BANT','AKSESUAR','AMBALAJ')),
  unit       TEXT NOT NULL,              -- m2, mt, adet, takım
  color      TEXT,
  thickness  TEXT,                       -- levha: 18 mm, bant: 0,8 mm
  min_stock  REAL NOT NULL DEFAULT 0,
  stock_qty  REAL NOT NULL DEFAULT 0,    -- lotların kalan toplamı (denormalize, hareketlerle güncellenir)
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS material_lots (
  id            INTEGER PRIMARY KEY,
  material_id   INTEGER NOT NULL REFERENCES materials(id),
  lot_no        TEXT NOT NULL,
  waybill_no    TEXT NOT NULL,           -- irsaliye no
  supplier      TEXT NOT NULL,
  qty_in        REAL NOT NULL CHECK (qty_in > 0),
  qty_remaining REAL NOT NULL CHECK (qty_remaining >= 0),
  unit_price    REAL,
  received_at   TEXT NOT NULL,
  received_by   INTEGER REFERENCES users(id),
  UNIQUE (material_id, lot_no)
);

CREATE TABLE IF NOT EXISTS material_movements (
  id            INTEGER PRIMARY KEY,
  material_id   INTEGER NOT NULL REFERENCES materials(id),
  lot_id        INTEGER REFERENCES material_lots(id),
  work_order_id INTEGER REFERENCES work_orders(id),
  station_code  TEXT,
  movement_type TEXT NOT NULL CHECK (movement_type IN ('GIRIS','TUKETIM','SAYIM_DUZELTME')),
  qty           REAL NOT NULL,           -- + giriş / - çıkış
  note          TEXT,
  user_id       INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL
);

-- ===================== ÜRÜN / REÇETE =====================
CREATE TABLE IF NOT EXISTS products (
  id            INTEGER PRIMARY KEY,
  sku           TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,           -- tam ürün adı
  model         TEXT NOT NULL,           -- model ailesi (ör. Lara)
  category      TEXT NOT NULL,           -- Dolap, Masa, Konsol, TV Ünitesi...
  color         TEXT,
  variant       TEXT,                    -- ölçü/kapak vb. varyant
  dimensions    TEXT,                    -- G x D x Y cm
  package_count INTEGER NOT NULL DEFAULT 1 CHECK (package_count >= 1),
  barcode       TEXT UNIQUE,             -- EAN-13 vb.
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS product_routes (
  product_id   INTEGER NOT NULL REFERENCES products(id),
  station_code TEXT NOT NULL REFERENCES stations(code),
  seq          INTEGER NOT NULL,
  std_minutes  REAL NOT NULL DEFAULT 0,  -- birim standart süre
  PRIMARY KEY (product_id, station_code)
);

CREATE TABLE IF NOT EXISTS bom_items (
  id           INTEGER PRIMARY KEY,
  product_id   INTEGER NOT NULL REFERENCES products(id),
  material_id  INTEGER NOT NULL REFERENCES materials(id),
  station_code TEXT NOT NULL REFERENCES stations(code),  -- malzemenin tüketildiği istasyon
  qty_per_unit REAL NOT NULL CHECK (qty_per_unit > 0),
  note         TEXT,
  UNIQUE (product_id, material_id, station_code)
);

-- ===================== PARÇA KARTLARI (ürünler arasında ortak kullanılabilir) =====================
CREATE TABLE IF NOT EXISTS parts (
  id          INTEGER PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE COLLATE NOCASE,   -- ör. MASA_1-01
  name        TEXT NOT NULL,                         -- ÜST, SOL YAN, ARA RAF...
  length_mm   REAL,                                  -- BOY
  width_mm    REAL,                                  -- EN
  edges       TEXT NOT NULL DEFAULT '',              -- bantlı kenarlar: U1,U2,K1,K2
  hole        TEXT,                                  -- DELİK: VAR / CNC / YOK / HAZIR
  notes       TEXT,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS part_routes (
  part_id      INTEGER NOT NULL REFERENCES parts(id),
  station_code TEXT NOT NULL REFERENCES stations(code),
  seq          INTEGER NOT NULL,
  PRIMARY KEY (part_id, station_code)
);
-- Parçanın istasyon bazında malzeme tüketimi (sunta m2 → EBATLAMA, bant mt → BANTLAMA)
CREATE TABLE IF NOT EXISTS part_materials (
  id           INTEGER PRIMARY KEY,
  part_id      INTEGER NOT NULL REFERENCES parts(id),
  material_id  INTEGER NOT NULL REFERENCES materials(id),
  station_code TEXT NOT NULL REFERENCES stations(code),
  qty_per_part REAL NOT NULL CHECK (qty_per_part > 0),
  UNIQUE (part_id, material_id, station_code)
);
-- Ürün kartı: hangi parçadan kaç adet
CREATE TABLE IF NOT EXISTS product_parts (
  id         INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  part_id    INTEGER NOT NULL REFERENCES parts(id),
  qty        INTEGER NOT NULL CHECK (qty > 0),
  UNIQUE (product_id, part_id)
);

-- ===================== SİPARİŞLER =====================
CREATE TABLE IF NOT EXISTS orders (
  id                INTEGER PRIMARY KEY,
  order_no          TEXT NOT NULL UNIQUE,
  customer_name     TEXT NOT NULL,
  recipient_type    TEXT NOT NULL DEFAULT 'MUSTERI' CHECK (recipient_type IN ('MUSTERI','BAYI')),
  carrier           TEXT,
  due_date          TEXT,
  address           TEXT,
  notes             TEXT,
  status            TEXT NOT NULL DEFAULT 'ACIK' CHECK (status IN ('ACIK','TAMAMLANDI','IPTAL')),
  reconciliation_id INTEGER REFERENCES reconciliations(id),
  created_by        INTEGER REFERENCES users(id),
  created_at        TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS order_lines (
  id         INTEGER PRIMARY KEY,
  order_id   INTEGER NOT NULL REFERENCES orders(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty        INTEGER NOT NULL CHECK (qty > 0),
  UNIQUE (order_id, product_id)
);

-- ===================== ÜRETİM =====================
CREATE TABLE IF NOT EXISTS work_orders (
  id                INTEGER PRIMARY KEY,
  wo_no             TEXT NOT NULL UNIQUE,
  product_id        INTEGER NOT NULL REFERENCES products(id),
  qty               INTEGER NOT NULL CHECK (qty > 0),
  priority          INTEGER NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 4), -- 1 Acil, 2 Yüksek, 3 Normal, 4 Düşük
  due_date          TEXT,
  status            TEXT NOT NULL DEFAULT 'PLANLANDI' CHECK (status IN ('PLANLANDI','URETIMDE','TAMAMLANDI','IPTAL')),
  source            TEXT NOT NULL DEFAULT 'MANUEL' CHECK (source IN ('MANUEL','MUTABAKAT')),
  reconciliation_id INTEGER REFERENCES reconciliations(id),
  notes             TEXT,
  created_by        INTEGER REFERENCES users(id),
  created_at        TEXT NOT NULL,
  completed_at      TEXT
);

CREATE TABLE IF NOT EXISTS work_order_steps (
  id            INTEGER PRIMARY KEY,
  work_order_id INTEGER NOT NULL REFERENCES work_orders(id),
  part_id       INTEGER REFERENCES parts(id),      -- NULL: paketleme adımı (veya eski tip ürün bazlı adım)
  part_qty      INTEGER NOT NULL DEFAULT 1,        -- ürün başına parça adedi (iş emri açılırken kopyalanır)
  extra_qty     INTEGER NOT NULL DEFAULT 0,        -- fire telafisi için ek parça üretimi (zincirin ilk adımında)
  station_code  TEXT NOT NULL REFERENCES stations(code),
  seq           INTEGER NOT NULL,
  qty_done      INTEGER NOT NULL DEFAULT 0 CHECK (qty_done >= 0),
  qty_scrap     INTEGER NOT NULL DEFAULT 0 CHECK (qty_scrap >= 0),
  status        TEXT NOT NULL DEFAULT 'BEKLIYOR' CHECK (status IN ('BEKLIYOR','DEVAM','TAMAMLANDI')),
  started_at    TEXT,
  finished_at   TEXT
);

CREATE TABLE IF NOT EXISTS station_logs (
  id            INTEGER PRIMARY KEY,
  work_order_id INTEGER REFERENCES work_orders(id),
  step_id       INTEGER REFERENCES work_order_steps(id),
  station_code  TEXT NOT NULL,
  action        TEXT NOT NULL CHECK (action IN ('BASLAT','TAMAMLA','FIRE','DURUM','IPTAL')),
  qty           INTEGER NOT NULL DEFAULT 0,
  reason        TEXT,
  note          TEXT,
  user_id       INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL
);

-- ===================== MAMUL DEPO =====================
CREATE TABLE IF NOT EXISTS locations (
  code        TEXT PRIMARY KEY,          -- A-01-02 (Koridor-Raf-Göz)
  zone        TEXT NOT NULL,
  description TEXT,
  active      INTEGER NOT NULL DEFAULT 1
);

-- Her satır 1 adet bitmiş ürün setidir (package_count kadar koli tek barkodla takip edilir)
CREATE TABLE IF NOT EXISTS fg_units (
  id            INTEGER PRIMARY KEY,
  barcode       TEXT NOT NULL UNIQUE,
  product_id    INTEGER NOT NULL REFERENCES products(id),
  work_order_id INTEGER REFERENCES work_orders(id),
  status        TEXT NOT NULL CHECK (status IN ('PAKETLENDI','DEPODA','SIPARISE_AYRILDI','SEVK_EDILDI')),
  location_code TEXT REFERENCES locations(code),
  order_line_id INTEGER REFERENCES order_lines(id), -- siparişe ayrıldıysa
  packed_at     TEXT NOT NULL,
  packed_by     INTEGER REFERENCES users(id),
  stocked_at    TEXT,
  stocked_by    INTEGER REFERENCES users(id),
  shipment_id   INTEGER REFERENCES shipments(id),
  shipped_at    TEXT
);

-- ===================== SEVKİYAT =====================
CREATE TABLE IF NOT EXISTS shipments (
  id                INTEGER PRIMARY KEY,
  ship_no           TEXT NOT NULL UNIQUE,
  status            TEXT NOT NULL DEFAULT 'EMIR' CHECK (status IN ('EMIR','CIKIS_YAPILDI','IPTAL')),
  recipient_type    TEXT NOT NULL DEFAULT 'MUSTERI' CHECK (recipient_type IN ('MUSTERI','BAYI')),
  customer_name     TEXT NOT NULL,
  carrier           TEXT NOT NULL,       -- kargo/nakliye firması
  tracking_no       TEXT,
  vehicle_plate     TEXT,
  driver_name       TEXT,
  waybill_no        TEXT,                -- irsaliye no
  order_no          TEXT,                -- sipariş no
  address           TEXT,
  planned_date      TEXT,
  shipped_at        TEXT,
  reconciliation_id INTEGER REFERENCES reconciliations(id),
  notes             TEXT,
  created_by        INTEGER REFERENCES users(id),
  shipped_by        INTEGER REFERENCES users(id),
  created_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shipment_lines (
  id          INTEGER PRIMARY KEY,
  shipment_id INTEGER NOT NULL REFERENCES shipments(id),
  product_id  INTEGER NOT NULL REFERENCES products(id),
  qty         INTEGER NOT NULL CHECK (qty > 0),
  UNIQUE (shipment_id, product_id)
);

-- ===================== GÜNLÜK EXCEL MUTABAKATI =====================
CREATE TABLE IF NOT EXISTS reconciliations (
  id            INTEGER PRIMARY KEY,
  rec_no        TEXT NOT NULL UNIQUE,
  file_name     TEXT NOT NULL,
  target_date   TEXT NOT NULL,
  total_rows    INTEGER NOT NULL,
  total_qty     INTEGER NOT NULL,
  ready_count   INTEGER NOT NULL,
  partial_count INTEGER NOT NULL,
  missing_count INTEGER NOT NULL,
  unknown_count INTEGER NOT NULL,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  column_map_json TEXT NOT NULL DEFAULT '{}',
  uploaded_by   INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reconciliation_lines (
  id                INTEGER PRIMARY KEY,
  reconciliation_id INTEGER NOT NULL REFERENCES reconciliations(id),
  row_no            INTEGER NOT NULL,     -- Excel satır numarası
  sku               TEXT NOT NULL,
  name_in_file      TEXT,
  requested_qty     INTEGER NOT NULL,
  customer          TEXT,
  order_no          TEXT,
  carrier           TEXT,
  product_id        INTEGER REFERENCES products(id),
  stock_free_before INTEGER NOT NULL DEFAULT 0, -- satıra gelmeden önceki serbest stok
  allocated_qty     INTEGER NOT NULL DEFAULT 0,
  missing_qty       INTEGER NOT NULL DEFAULT 0,
  pipeline_covered  INTEGER NOT NULL DEFAULT 0, -- eksiğin üretimde karşılanan kısmı
  uncovered_qty     INTEGER NOT NULL DEFAULT 0, -- hiçbir iş emriyle karşılanmayan eksik
  status            TEXT NOT NULL CHECK (status IN ('HAZIR','KISMI','YOK','TANIMSIZ')),
  pipeline_json     TEXT NOT NULL DEFAULT '{}',
  match_note        TEXT
);

-- ===================== İŞ EMRİ TALEPLERİ (personel → yönetici onayı) =====================
CREATE TABLE IF NOT EXISTS work_order_requests (
  id            INTEGER PRIMARY KEY,
  req_no        TEXT NOT NULL UNIQUE,          -- TL-2026-000001
  department    TEXT NOT NULL,                 -- talep eden bölüm: istasyon kodu veya DEPO / PLANLAMA
  product_id    INTEGER NOT NULL REFERENCES products(id),
  qty           INTEGER NOT NULL CHECK (qty > 0),
  priority      INTEGER NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 4),
  due_date      TEXT,
  reason        TEXT NOT NULL,                 -- talep gerekçesi
  status        TEXT NOT NULL DEFAULT 'ONAY_BEKLIYOR' CHECK (status IN ('ONAY_BEKLIYOR','ONAYLANDI','REDDEDILDI','IPTAL')),
  requested_by  INTEGER NOT NULL REFERENCES users(id),
  requested_at  TEXT NOT NULL,
  reviewed_by   INTEGER REFERENCES users(id),
  reviewed_at   TEXT,
  review_note   TEXT,
  work_order_id INTEGER REFERENCES work_orders(id)  -- onaylanınca oluşan iş emri
);
CREATE INDEX IF NOT EXISTS ix_req_status ON work_order_requests(status, requested_at);

-- ===================== PERSONEL / MAKİNE / DEVAMSIZLIK =====================
-- Bölüm (birim): üretim istasyonları ile aynı kodu taşır (EBATLAMA...), ayrıca DEPO, PLANLAMA, IDARI gibi birimler.
CREATE TABLE IF NOT EXISTS departments (
  code        TEXT PRIMARY KEY COLLATE NOCASE,
  name        TEXT NOT NULL,
  seq         INTEGER NOT NULL DEFAULT 100,
  active      INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS machines (
  id              INTEGER PRIMARY KEY,
  code            TEXT NOT NULL UNIQUE COLLATE NOCASE,   -- ör. EBT-01
  name            TEXT NOT NULL,                         -- ör. Panel Ebatlama Makinesi 1
  department_code TEXT NOT NULL REFERENCES departments(code),
  notes           TEXT,
  active          INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS personnel (
  id              INTEGER PRIMARY KEY,
  sicil_no        TEXT UNIQUE COLLATE NOCASE,            -- isteğe bağlı personel/sicil numarası
  full_name       TEXT NOT NULL,
  department_code TEXT NOT NULL REFERENCES departments(code),
  title           TEXT,                                  -- görev: Operatör, Usta, Yardımcı...
  phone           TEXT,
  machine_id      INTEGER REFERENCES machines(id),       -- başında çalıştığı makine (yoksa NULL)
  start_date      TEXT,                                  -- işe giriş (YYYY-MM-DD)
  notes           TEXT,
  active          INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL
);
-- Günlük devamsızlık: personel + gün başına tek kayıt (kayıt yoksa "işaretlenmedi")
CREATE TABLE IF NOT EXISTS attendance (
  personnel_id INTEGER NOT NULL REFERENCES personnel(id),
  work_date    TEXT NOT NULL,                            -- YYYY-MM-DD
  status       TEXT NOT NULL CHECK (status IN ('GELDI','GEC_GELDI','YARIM_GUN','IZINLI','RAPORLU','GELMEDI')),
  note         TEXT,
  recorded_by  INTEGER REFERENCES users(id),
  recorded_at  TEXT NOT NULL,
  PRIMARY KEY (personnel_id, work_date)
);
CREATE INDEX IF NOT EXISTS ix_att_date ON attendance(work_date);
CREATE INDEX IF NOT EXISTS ix_pers_dept ON personnel(department_code, active);
CREATE INDEX IF NOT EXISTS ix_pers_mach ON personnel(machine_id);

-- ===================== DENETİM İZİ =====================
CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY,
  ts         TEXT NOT NULL,
  user_id    INTEGER,
  username   TEXT,
  action     TEXT NOT NULL,
  entity     TEXT NOT NULL,
  entity_id  TEXT,
  details    TEXT NOT NULL,
  prev_hash  TEXT NOT NULL,
  hash       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_wo_status   ON work_orders(status, priority, due_date);
CREATE INDEX IF NOT EXISTS ix_slog_date   ON station_logs(created_at, station_code);
CREATE INDEX IF NOT EXISTS ix_mmov_mat    ON material_movements(material_id, created_at);
CREATE INDEX IF NOT EXISTS ix_ship_date   ON shipments(status, shipped_at);
CREATE INDEX IF NOT EXISTS ix_recl_rec    ON reconciliation_lines(reconciliation_id, row_no);
CREATE INDEX IF NOT EXISTS ix_audit_ts    ON audit_log(ts);

-- Değiştirilemez kayıtlar
CREATE TRIGGER IF NOT EXISTS trg_audit_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'Denetim kaydı değiştirilemez'); END;
CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'Denetim kaydı silinemez'); END;
CREATE TRIGGER IF NOT EXISTS trg_slog_no_update BEFORE UPDATE ON station_logs
BEGIN SELECT RAISE(ABORT, 'İstasyon hareket kaydı değiştirilemez'); END;
CREATE TRIGGER IF NOT EXISTS trg_slog_no_delete BEFORE DELETE ON station_logs
BEGIN SELECT RAISE(ABORT, 'İstasyon hareket kaydı silinemez'); END;
CREATE TRIGGER IF NOT EXISTS trg_mmov_no_update BEFORE UPDATE ON material_movements
BEGIN SELECT RAISE(ABORT, 'Stok hareket kaydı değiştirilemez'); END;
CREATE TRIGGER IF NOT EXISTS trg_mmov_no_delete BEFORE DELETE ON material_movements
BEGIN SELECT RAISE(ABORT, 'Stok hareket kaydı silinemez'); END;
`;

const STATIONS = [
  ['EBATLAMA', 'Ebatlama', 1, 220],
  ['BANTLAMA', 'Kenar Bantlama', 2, 160],
  ['CNC', 'Lazer / CNC Delik', 3, 140],
  ['PAKETLEME', 'Paketleme', 4, 180],
];

// Program içindeki birimler (istasyonlar + diğer bölümler). Kullanıcı yenilerini ekleyebilir.
const DEPARTMENTS = [
  ...STATIONS.map(([code, name, seq]) => [code, name, seq]),
  ['DEPO', 'Depo & Sevkiyat', 10],
  ['PLANLAMA', 'Üretim Planlama', 11],
  ['IDARI', 'İdari / Yönetim', 12],
];
// İlk kurulumda (bir kez) üretim istasyonlarına birer makine açılır; adları sonradan değiştirilebilir.
const DEFAULT_MACHINES = [
  ['EBT-01', 'Panel Ebatlama Makinesi', 'EBATLAMA'],
  ['BNT-01', 'Kenar Bantlama Makinesi', 'BANTLAMA'],
  ['CNC-01', 'Lazer / CNC Delik Makinesi', 'CNC'],
  ['PKT-01', 'Paketleme Hattı', 'PAKETLEME'],
];

const POST_INDEXES = `
CREATE INDEX IF NOT EXISTS ix_step_wo     ON work_order_steps(work_order_id, seq);
CREATE INDEX IF NOT EXISTS ix_step_st     ON work_order_steps(station_code, status);
CREATE INDEX IF NOT EXISTS ix_fg_status   ON fg_units(product_id, status);
CREATE INDEX IF NOT EXISTS ix_fg_ship     ON fg_units(shipment_id);
CREATE INDEX IF NOT EXISTS ix_fg_order    ON fg_units(order_line_id);
CREATE INDEX IF NOT EXISTS ix_pp_part     ON product_parts(part_id);
CREATE INDEX IF NOT EXISTS ix_ol_product  ON order_lines(product_id);
`;

const cols = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);

/** SQLite'ta CHECK/UNIQUE değiştirilemediği için tabloyu yeniden kurar (veriler korunur). */
function rebuild(db, table, createSql, copyCols) {
  const createNew = createSql.replace(`CREATE TABLE IF NOT EXISTS ${table} (`, `CREATE TABLE ${table}__yeni (`);
  db.exec(createNew);
  db.exec(`INSERT INTO ${table}__yeni (${copyCols}) SELECT ${copyCols} FROM ${table}`);
  db.exec(`DROP TABLE ${table}`);
  db.exec(`ALTER TABLE ${table}__yeni RENAME TO ${table}`);
}

/** Eski sürüm veritabanlarını (v1: ürün bazlı takip) v2'ye (parça bazlı takip + sipariş) taşır. */
function migrate(db) {
  const tableSql = name => {
    const start = SCHEMA.indexOf(`CREATE TABLE IF NOT EXISTS ${name} (`);
    return SCHEMA.slice(start, SCHEMA.indexOf(');', start) + 2);
  };
  const needSteps = !cols(db, 'work_order_steps').includes('part_id');
  const needFg = !cols(db, 'fg_units').includes('order_line_id');
  if (needSteps || needFg) {
    db.pragma('foreign_keys = OFF');
    db.transaction(() => {
      if (needSteps) rebuild(db, 'work_order_steps', tableSql('work_order_steps'),
        'id,work_order_id,station_code,seq,qty_done,qty_scrap,status,started_at,finished_at');
      if (needFg) rebuild(db, 'fg_units', tableSql('fg_units'),
        'id,barcode,product_id,work_order_id,status,location_code,packed_at,packed_by,stocked_at,stocked_by,shipment_id,shipped_at');
    })();
    db.pragma('foreign_keys = ON');
  }
  if (!cols(db, 'shipments').includes('order_id')) db.exec('ALTER TABLE shipments ADD COLUMN order_id INTEGER REFERENCES orders(id)');
  if (!cols(db, 'products').includes('notes')) db.exec('ALTER TABLE products ADD COLUMN notes TEXT');
}

function openDb(file) {
  const dbFile = file || process.env.DB_FILE || path.join(__dirname, '..', 'data', 'mes.db');
  if (dbFile !== ':memory:') fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new Database(dbFile);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA);
  migrate(db);
  db.exec(POST_INDEXES);
  const ins = db.prepare('INSERT OR IGNORE INTO stations(code,name,seq,capacity_per_shift) VALUES (?,?,?,?)');
  for (const s of STATIONS) ins.run(...s);
  const insD = db.prepare('INSERT OR IGNORE INTO departments(code,name,seq) VALUES (?,?,?)');
  for (const d of DEPARTMENTS) insD.run(...d);
  // Varsayılan makineler yalnızca bir kez eklenir (kullanıcı silse/pasif yapsa da geri gelmez)
  if (!db.prepare("SELECT 1 FROM counters WHERE name='KURULUM_MAKINE'").get()) {
    const insM = db.prepare('INSERT OR IGNORE INTO machines(code,name,department_code,created_at) VALUES (?,?,?,?)');
    for (const m of DEFAULT_MACHINES) insM.run(...m, now());
    db.prepare("INSERT INTO counters(name,value) VALUES ('KURULUM_MAKINE',1)").run();
  }
  // Paketleme sonrası otomatik yönlendirme adresleri
  const loc = db.prepare('INSERT OR IGNORE INTO locations(code,zone,description) VALUES (?,?,?)');
  loc.run('DEPO-GIRIS', 'Mamul Depo', 'Paketlemeden gelen, rafa yerleştirilmeyi bekleyen ürünler');
  loc.run('SEVK-ALANI', 'Sevk Alanı', 'Siparişe ayrılmış, sevkiyat bekleyen ürünler');
  return db;
}

/** Yıl bazlı sıra numarası üretir: IE-2026-000001 */
function nextNo(db, prefix, pad = 6) {
  const year = new Date().getFullYear();
  const name = `${prefix}-${year}`;
  db.prepare('INSERT INTO counters(name,value) VALUES (?,1) ON CONFLICT(name) DO UPDATE SET value=value+1').run(name);
  const v = db.prepare('SELECT value FROM counters WHERE name=?').get(name).value;
  return `${name}-${String(v).padStart(pad, '0')}`;
}

const now = () => new Date().toISOString();

module.exports = { openDb, nextNo, now, STATIONS, DEPARTMENTS };
