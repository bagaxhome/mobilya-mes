'use strict';
/**
 * Veri yükleyici.
 *   npm run seed   → veritabanını SIFIRLAR ve parça bazlı örnek verileri yükler (deneme/eğitim için)
 *   npm run bos    → veritabanını SIFIRLAR, yalnızca yönetici hesabı (admin / admin123) ile boş başlatır
 *   npm run recete -- dosya.xlsx → fabrika reçete Excel'ini mevcut veritabanına aktarır
 */
const fs = require('fs');
const path = require('path');
const { openDb, now } = require('./db');
const prod = require('./services/production');
const wh = require('./services/warehouse');
const cat = require('./services/catalog');
const ord = require('./services/orders');
const per = require('./services/personnel');
const { hashPassword } = require('./auth');

const USERS = [
  ['admin', 'Sistem Yöneticisi', 'YONETICI', null, 'admin123'],
  ['planlama', 'Ayşe Demir (Planlama)', 'PLANLAMA', null, 'planlama123'],
  ['ebatlama', 'Mehmet Yılmaz', 'OPERATOR', 'EBATLAMA', 'ebat123'],
  ['bantlama', 'Hasan Kaya', 'OPERATOR', 'BANTLAMA', 'bant123'],
  ['cnc', 'Emre Şahin', 'OPERATOR', 'CNC', 'cnc123'],
  ['paketleme', 'Fatma Çelik', 'OPERATOR', 'PAKETLEME', 'paket123'],
  ['depo', 'Murat Öztürk (Depo)', 'DEPO', null, 'depo123'],
];

// code, name, type, unit, color, thickness, min, açılış stoğu
const MATERIALS = [
  ['LV-SNT18-BYZ', 'Suntalam 18 mm Beyaz (183x366)', 'LEVHA', 'm2', 'Beyaz', '18 mm', 250, 1400],
  ['LV-SNT18-CVZ', 'Suntalam 18 mm Ceviz (183x366)', 'LEVHA', 'm2', 'Ceviz', '18 mm', 200, 700],
  ['LV-SNT18-ANT', 'Suntalam 18 mm Antrasit (183x366)', 'LEVHA', 'm2', 'Antrasit', '18 mm', 200, 700],
  ['LV-SNT18-SNM', 'Suntalam 18 mm Sonoma Meşe (183x366)', 'LEVHA', 'm2', 'Sonoma', '18 mm', 150, 500],
  ['LV-HDF03-BYZ', 'Arkalık HDF 3 mm Beyaz', 'LEVHA', 'm2', 'Beyaz', '3 mm', 150, 600],
  ['BT-PVC04-BYZ', 'PVC Kenar Bandı 22x0,40 mm Beyaz', 'BANT', 'mt', 'Beyaz', '0,40 mm', 1500, 9000],
  ['BT-PVC04-CVZ', 'PVC Kenar Bandı 22x0,40 mm Ceviz', 'BANT', 'mt', 'Ceviz', '0,40 mm', 1000, 4000],
  ['BT-PVC04-ANT', 'PVC Kenar Bandı 22x0,40 mm Antrasit', 'BANT', 'mt', 'Antrasit', '0,40 mm', 1000, 4000],
  ['BT-PVC04-SNM', 'PVC Kenar Bandı 22x0,40 mm Sonoma', 'BANT', 'mt', 'Sonoma', '0,40 mm', 800, 3000],
  ['HR-KAVELA', 'Kavela 8x30', 'AKSESUAR', 'adet', null, null, 3000, 20000],
  ['HR-MINIFIX-GOVDE', 'Minifix Gövde', 'AKSESUAR', 'adet', null, null, 2000, 9000],
  ['HR-MINIFIX-MIL', 'Minifix Mil', 'AKSESUAR', 'adet', null, null, 2000, 9000],
  ['HR-SUPER-DEVE-MENTESE', 'Süper Deve Menteşe', 'AKSESUAR', 'adet', null, null, 500, 2400],
  ['HR-BILYELI-RAY-40', 'Bilyeli Ray (40 cm)', 'AKSESUAR', 'takım', null, null, 200, 700],
  ['HR-DUGME-KULP', 'Düğme Kulp', 'AKSESUAR', 'adet', null, null, 400, 1500],
  ['HR-ARKALIK-CIVISI', 'Arkalık Çivisi', 'AKSESUAR', 'adet', null, null, 3000, 15000],
  ['HR-METAL-AYAK-72', 'Metal Masa Ayağı 72 cm', 'AKSESUAR', 'adet', 'Siyah', null, 150, 120],
  ['AM-KOLI-1240X290X75', 'Koli 1240x290x75', 'AMBALAJ', 'adet', null, null, 200, 900],
  ['AM-KOLI-640X240X75', 'Koli 640x240x75', 'AMBALAJ', 'adet', null, null, 200, 900],
  ['AM-PETEK-640X72', 'Petek Karton 640x72', 'AMBALAJ', 'adet', null, null, 500, 4000],
  ['AM-PETEK-200X72', 'Petek Karton 200x72', 'AMBALAJ', 'adet', null, null, 500, 4000],
];
const SUPPLIERS = { LEVHA: 'Kastamonu Entegre (Bayi: Ege Levha)', BANT: 'Rehau Kenar Bandı Bayi', AKSESUAR: 'Samet Hırdavat Bayi', AMBALAJ: 'Marmara Ambalaj San.' };

const ALL3 = ['EBATLAMA', 'BANTLAMA', 'CNC'];
const E4 = ['U1', 'U2', 'K1', 'K2'];
// Parça kartları: code, name, boy, en, bant kenarları, delik, rota, levha, bant
const PARTS = [
  // Lara gardırop ailesi (ortak parçalar 2K ve 2K Aynalı'da tekrar kullanılır)
  ['LARA-YAN-BYZ', 'Gardırop Yan', 1960, 520, ['U1', 'K1', 'K2'], 'VAR', ALL3, 'BYZ'],
  ['LARA-UST-ALT-BYZ', 'Üst / Alt Tabla', 864, 520, ['U1'], 'VAR', ALL3, 'BYZ'],
  ['LARA-RAF-BYZ', 'Sabit Raf', 864, 500, ['U1'], 'VAR', ALL3, 'BYZ'],
  ['LARA-KAPAK-BYZ', 'Kapak', 1950, 447, E4, 'CNC', ALL3, 'BYZ'],
  ['LARA-AYNA-KAPAK-BYZ', 'Aynalı Kapak Gövdesi', 1950, 447, E4, 'CNC', ALL3, 'BYZ'],
  ['LARA-ARKALIK', 'Arkalık (HDF)', 1950, 890, [], null, ['EBATLAMA'], 'HDF'],
  // Nova masa
  ['NOVA-TABLA-120-SNM', 'Masa Tablası 120', 1200, 600, E4, 'VAR', ALL3, 'SNM'],
  ['NOVA-ETEK-120-SNM', 'Masa Eteği', 1100, 300, ['U1'], 'VAR', ALL3, 'SNM'],
  // Elit konsol
  ['ELIT-UST-BYZ', 'Konsol Üst', 1000, 400, E4, 'VAR', ALL3, 'BYZ'],
  ['ELIT-YAN-BYZ', 'Konsol Yan', 780, 400, ['U1', 'K1'], 'VAR', ALL3, 'BYZ'],
  ['ELIT-ALT-BYZ', 'Konsol Alt', 964, 400, ['U1'], 'VAR', ALL3, 'BYZ'],
  ['ELIT-CEKMECE-ON-BYZ', 'Çekmece Klapa', 480, 160, E4, 'CNC', ALL3, 'BYZ'],
  ['ELIT-ARKALIK', 'Arkalık (HDF)', 960, 760, [], null, ['EBATLAMA'], 'HDF'],
  // Moda TV ünitesi
  ['MODA-UST-180-ANT', 'TV Üst Tabla 180', 1800, 400, E4, 'VAR', ALL3, 'ANT'],
  ['MODA-ALT-180-ANT', 'TV Alt Tabla 180', 1764, 400, ['U1'], 'VAR', ALL3, 'ANT'],
  ['MODA-YAN-ANT', 'TV Yan', 450, 400, ['U1', 'K1'], 'VAR', ALL3, 'ANT'],
  ['MODA-KAPAK-ANT', 'TV Kapak', 590, 430, E4, 'CNC', ALL3, 'ANT'],
  // Kare raf (CNC'ye uğramaz)
  ['KARE-PANEL-60-CVZ', 'Raf Paneli 60', 600, 200, ['U1'], 'YOK', ['EBATLAMA', 'BANTLAMA'], 'CVZ'],
];
const BOARD = { BYZ: 'LV-SNT18-BYZ', CVZ: 'LV-SNT18-CVZ', ANT: 'LV-SNT18-ANT', SNM: 'LV-SNT18-SNM', HDF: 'LV-HDF03-BYZ' };
const BAND = { BYZ: 'BT-PVC04-BYZ', CVZ: 'BT-PVC04-CVZ', ANT: 'BT-PVC04-ANT', SNM: 'BT-PVC04-SNM', HDF: 'BT-PVC04-BYZ' };

// Ürün kartları: sku, name, category, color, dims, koli, barkod, [parça, adet], [paket malzemesi, adet]
const PRODUCTS = [
  ['DL-LARA-2K-BYZ', 'Lara 2 Kapaklı Gardırop Beyaz', 'Dolap', 'Beyaz', '90x52x200', 3, '8690001000011',
    [['LARA-YAN-BYZ', 2], ['LARA-UST-ALT-BYZ', 2], ['LARA-RAF-BYZ', 2], ['LARA-KAPAK-BYZ', 2], ['LARA-ARKALIK', 1]],
    [['AM-KOLI-1240X290X75', 3], ['AM-PETEK-640X72', 4], ['HR-SUPER-DEVE-MENTESE', 6], ['HR-MINIFIX-GOVDE', 16], ['HR-MINIFIX-MIL', 16], ['HR-KAVELA', 24], ['HR-DUGME-KULP', 2], ['HR-ARKALIK-CIVISI', 40]]],
  ['DL-LARA-2KA-BYZ', 'Lara 2 Kapaklı Aynalı Gardırop Beyaz', 'Dolap', 'Beyaz', '90x52x200', 3, '8690001000028',
    [['LARA-YAN-BYZ', 2], ['LARA-UST-ALT-BYZ', 2], ['LARA-RAF-BYZ', 2], ['LARA-KAPAK-BYZ', 1], ['LARA-AYNA-KAPAK-BYZ', 1], ['LARA-ARKALIK', 1]],
    [['AM-KOLI-1240X290X75', 3], ['AM-PETEK-640X72', 4], ['HR-SUPER-DEVE-MENTESE', 6], ['HR-MINIFIX-GOVDE', 16], ['HR-MINIFIX-MIL', 16], ['HR-KAVELA', 24], ['HR-DUGME-KULP', 2], ['HR-ARKALIK-CIVISI', 40]]],
  ['MS-NOVA-120-SNM', 'Nova Çalışma Masası 120 cm Sonoma', 'Masa', 'Sonoma', '120x60x75', 1, '8690001000035',
    [['NOVA-TABLA-120-SNM', 1], ['NOVA-ETEK-120-SNM', 1]],
    [['AM-KOLI-1240X290X75', 1], ['AM-PETEK-640X72', 2], ['AM-PETEK-200X72', 2], ['HR-METAL-AYAK-72', 2], ['HR-MINIFIX-GOVDE', 4], ['HR-MINIFIX-MIL', 4]]],
  ['KN-ELIT-100-BYZ', 'Elit Konsol 100 cm Beyaz', 'Konsol', 'Beyaz', '100x40x80', 2, '8690001000059',
    [['ELIT-UST-BYZ', 1], ['ELIT-YAN-BYZ', 2], ['ELIT-ALT-BYZ', 1], ['ELIT-CEKMECE-ON-BYZ', 2], ['ELIT-ARKALIK', 1]],
    [['AM-KOLI-1240X290X75', 2], ['AM-PETEK-640X72', 2], ['HR-BILYELI-RAY-40', 2], ['HR-MINIFIX-GOVDE', 10], ['HR-MINIFIX-MIL', 10], ['HR-KAVELA', 16], ['HR-DUGME-KULP', 2], ['HR-ARKALIK-CIVISI', 20]]],
  ['TV-MODA-180-ANT', 'Moda TV Ünitesi 180 cm Antrasit', 'TV Ünitesi', 'Antrasit', '180x40x50', 2, '8690001000073',
    [['MODA-UST-180-ANT', 1], ['MODA-ALT-180-ANT', 1], ['MODA-YAN-ANT', 2], ['MODA-KAPAK-ANT', 2]],
    [['AM-KOLI-1240X290X75', 2], ['AM-PETEK-640X72', 2], ['AM-PETEK-200X72', 2], ['HR-SUPER-DEVE-MENTESE', 4], ['HR-MINIFIX-GOVDE', 8], ['HR-MINIFIX-MIL', 8], ['HR-KAVELA', 12]]],
  ['RF-KARE-60-CVZ', 'Kare Duvar Rafı 60 cm Ceviz', 'Raf', 'Ceviz', '60x20x60', 1, '8690001000103',
    [['KARE-PANEL-60-CVZ', 4]],
    [['AM-KOLI-640X240X75', 1], ['AM-PETEK-200X72', 2], ['HR-KAVELA', 8]]],
];

const LOCATIONS = [];
for (const z of ['A', 'B']) for (let k = 1; k <= 3; k++) for (let r = 1; r <= 4; r++) LOCATIONS.push([`${z}-${String(k).padStart(2, '0')}-${String(r).padStart(2, '0')}`, `${z} Blok`, `${z} blok ${k}. koridor ${r}. raf`]);

function createUsers(db, list) {
  const u = {};
  const ins = db.prepare('INSERT INTO users(username,full_name,role,station_code,password_hash,created_at) VALUES (?,?,?,?,?,?)');
  for (const [un, fn, role, st, pw] of list) {
    ins.run(un, fn, role, st, hashPassword(pw), now());
    u[un] = db.prepare('SELECT * FROM users WHERE username=?').get(un);
  }
  return u;
}

/**
 * Boş kurulum: yalnızca yönetici hesabı.
 * ADMIN_PASSWORD ortam değişkeni verilmişse (ör. internette yayınlanan sunucu) yönetici şifresi odur,
 * yoksa örnek şifre (admin123) kullanılır.
 */
function seedEmpty(db, adminPassword = process.env.ADMIN_PASSWORD) {
  const admin = [...USERS[0]];
  if (adminPassword) admin[4] = String(adminPassword);
  createUsers(db, [admin]);
}

function seed(db) {
  const u = createUsers(db, USERS);
  const mat = {};
  const insM = db.prepare('INSERT INTO materials(code,name,type,unit,color,thickness,min_stock,created_at) VALUES (?,?,?,?,?,?,?,?)');
  let lotSeq = 1;
  for (const [code, name, type, unit, color, th, min, qty] of MATERIALS) {
    mat[code] = insM.run(code, name, type, unit, color, th, min, now()).lastInsertRowid;
    const a = Math.round(qty * 0.4);
    for (const q of [a, qty - a]) {
      wh.receiveMaterial(db, u.depo, { material_id: mat[code], lot_no: `L26-${String(lotSeq).padStart(4, '0')}`, waybill_no: `IRS-${4810 + lotSeq}`, supplier: SUPPLIERS[type], qty: q });
      lotSeq++;
    }
  }
  const part = {};
  for (const [code, name, L, W, edges, hole, route, color] of PARTS) {
    part[code] = cat.savePart(db, u.planlama, { code, name, length_mm: L, width_mm: W, edges, hole, route, board_material_id: mat[BOARD[color]], band_material_id: mat[BAND[color]] });
  }
  const pid = {};
  for (const [sku, name, category, color, dims, pc, bc, parts, pack] of PRODUCTS) {
    pid[sku] = db.prepare('INSERT INTO products(sku,name,model,category,color,dimensions,package_count,barcode,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(sku, name, sku.split('-')[1], category, color, dims, pc, bc, now()).lastInsertRowid;
    cat.setProductBom(db, u.planlama, pid[sku], { parts: parts.map(([c, q]) => ({ part_id: part[c], qty: q })), packaging: pack.map(([c, q]) => ({ material_id: mat[c], qty_per_unit: q })) });
  }
  const insL = db.prepare('INSERT INTO locations(code,zone,description) VALUES (?,?,?)');
  for (const l of LOCATIONS) insL.run(...l);

  const op = { EBATLAMA: u.ebatlama, BANTLAMA: u.bantlama, CNC: u.cnc, PAKETLEME: u.paketleme };
  /**
   * İş emri açar ve ilerletir. plan: { EBATLAMA: n, BANTLAMA: n, CNC: n, PAKETLEME: n } = kaç ÜRÜN setlik parça işlenecek.
   * parts: { PARÇA_KODU: { ... } } belirli parçalar için farklı ilerleme.
   */
  function run(sku, qty, plan, opts = {}) {
    const woId = prod.createWorkOrder(db, u.planlama, { product_id: pid[sku], qty, priority: opts.priority || 3, due_date: opts.due || null, notes: opts.notes || null });
    for (const s of db.prepare('SELECT s.*, p.code FROM work_order_steps s LEFT JOIN parts p ON p.id=s.part_id WHERE work_order_id=? ORDER BY seq').all(woId)) {
      const pl = (opts.parts && s.code && opts.parts[s.code]) || plan;
      const sets = pl[s.station_code];
      if (sets == null) continue;
      const flow = prod.withFlow(prod.getWo(db, woId), prod.stepsOf(db, woId)).find(x => x.id === s.id);
      const n = Math.min(flow.pending, s.station_code === 'PAKETLEME' ? sets : sets * s.part_qty);
      if (n <= 0) continue;
      prod.startStep(db, op[s.station_code], s.id);
      prod.completeStep(db, op[s.station_code], s.id, { qty_done: n });
    }
    return woId;
  }
  const full = n => ({ EBATLAMA: n, BANTLAMA: n, CNC: n, PAKETLEME: n });
  const dayIso = (d, h) => { const x = new Date(Date.now() - d * 864e5); x.setUTCHours(h, 15, 0, 0); return x.toISOString(); };

  // 1) Tamamlanmış üretimler → depo (geçmiş günlere yayılmış), rafa yerleştirilmiş
  const locs = LOCATIONS.map(l => l[0]);
  [['DL-LARA-2K-BYZ', 20], ['MS-NOVA-120-SNM', 30], ['KN-ELIT-100-BYZ', 14], ['TV-MODA-180-ANT', 12], ['RF-KARE-60-CVZ', 15], ['DL-LARA-2KA-BYZ', 3]].forEach(([sku, n], i) => {
    const wo = run(sku, n, full(n));
    wh.stockIn(db, u.depo, { barcodes: db.prepare('SELECT barcode FROM fg_units WHERE work_order_id=?').all(wo).map(r => r.barcode), location_code: locs[i * 3] });
    const d = 6 - i;
    db.prepare('UPDATE fg_units SET packed_at=?, stocked_at=? WHERE work_order_id=?').run(dayIso(d, 9), dayIso(d, 12), wo);
  });

  // 2) Geçmiş sevkiyatlar
  const ships = [
    [{ customer_name: 'Yıldız Mobilya Bayi - Ankara', recipient_type: 'BAYI', carrier: 'Horoz Lojistik', order_no: 'SP-24051', waybill_no: 'A-000871', vehicle_plate: '06 ABC 123' }, [['DL-LARA-2K-BYZ', 8], ['MS-NOVA-120-SNM', 6]], 5],
    [{ customer_name: 'Online Sipariş - Zeynep A.', carrier: 'Yurtiçi Kargo', order_no: 'SP-24063', waybill_no: 'A-000872', tracking_no: 'YK-99812345' }, [['KN-ELIT-100-BYZ', 1]], 4],
    [{ customer_name: 'Ege Home - İzmir', recipient_type: 'BAYI', carrier: 'Aras Kargo', order_no: 'SP-24070', waybill_no: 'A-000873' }, [['KN-ELIT-100-BYZ', 5]], 2],
    [{ customer_name: 'Ev Dekor Ltd. Şti.', carrier: 'MNG Kargo', order_no: 'SP-24082', waybill_no: 'A-000875', tracking_no: 'MNG-7781200' }, [['MS-NOVA-120-SNM', 4], ['TV-MODA-180-ANT', 2]], 0],
  ];
  for (const [h, lines, d] of ships) {
    const id = wh.createShipment(db, u.depo, h, lines.map(([sku, qty]) => ({ product_id: pid[sku], qty })));
    wh.confirmShipment(db, u.depo, id, {});
    if (d > 0) {
      db.prepare('UPDATE shipments SET shipped_at=?, created_at=? WHERE id=?').run(dayIso(d, 14), dayIso(d, 13), id);
      db.prepare('UPDATE fg_units SET shipped_at=? WHERE shipment_id=?').run(dayIso(d, 14), id);
    }
  }

  // 3) Açık siparişler: depodan ayrılan + üretimden beklenen
  ord.createOrder(db, u.planlama, { order_no: 'SP-24090', customer_name: 'Marmara Bayi - Bursa', recipient_type: 'BAYI', carrier: 'Horoz Lojistik', due_date: dateAdd(1) },
    [{ product_id: pid['DL-LARA-2K-BYZ'], qty: 2 }, { product_id: pid['TV-MODA-180-ANT'], qty: 12 }]);   // MODA: depoda 10 → 10 ayrılır, 2 üretimden
  ord.createOrder(db, u.planlama, { order_no: 'SP-24095', customer_name: 'Kuzey Bayi - Samsun', recipient_type: 'BAYI', carrier: 'Kendi Aracımız', due_date: dateAdd(3) },
    [{ product_id: pid['DL-LARA-2KA-BYZ'], qty: 5 }]);   // depoda 3 → 3 ayrılır, 2 üretimden

  // 4) Üretimde devam eden iş emirleri (parçalar farklı istasyonlarda)
  run('TV-MODA-180-ANT', 5, { EBATLAMA: 5, BANTLAMA: 5, CNC: 3 }, { priority: 1, due: dateAdd(1), notes: 'SP-24090 için' });  // 3 set paketlemeye hazır
  run('DL-LARA-2KA-BYZ', 4, { EBATLAMA: 4, BANTLAMA: 4, CNC: 4 }, { priority: 2, due: dateAdd(3),
    parts: { 'LARA-AYNA-KAPAK-BYZ': { EBATLAMA: 4, BANTLAMA: 2 }, 'LARA-KAPAK-BYZ': { EBATLAMA: 4 } } });
  run('DL-LARA-2K-BYZ', 10, { EBATLAMA: 10, BANTLAMA: 6 }, { priority: 2, due: dateAdd(4),
    parts: { 'LARA-KAPAK-BYZ': { EBATLAMA: 3 }, 'LARA-ARKALIK': { EBATLAMA: 10 } } });
  run('KN-ELIT-100-BYZ', 8, { EBATLAMA: 8, BANTLAMA: 8, CNC: 5 }, { priority: 3, due: dateAdd(5) });
  run('MS-NOVA-120-SNM', 15, {}, { priority: 3, due: dateAdd(6) });   // planlandı, üretime girmedi

  db.prepare("UPDATE materials SET min_stock=150 WHERE code='HR-METAL-AYAK-72'").run();  // kritik stok örneği

  // 5) Personel, makine başındakiler ve bugünkü devam durumu (örnek)
  const mach = Object.fromEntries(db.prepare('SELECT code, id FROM machines').all().map(m => [m.code, m.id]));
  const staff = [
    ['P-001', 'Mehmet Yılmaz', 'EBATLAMA', 'Ebatlama Ustası', 'EBT-01', 'GELDI'],
    ['P-002', 'Ali Koç', 'EBATLAMA', 'Yardımcı', 'EBT-01', 'GEC_GELDI'],
    ['P-003', 'Hasan Kaya', 'BANTLAMA', 'Bantlama Ustası', 'BNT-01', 'GELDI'],
    ['P-004', 'Veli Arslan', 'BANTLAMA', 'Yardımcı', 'BNT-01', 'RAPORLU'],
    ['P-005', 'Emre Şahin', 'CNC', 'CNC Operatörü', 'CNC-01', 'IZINLI'],
    ['P-006', 'Fatma Çelik', 'PAKETLEME', 'Paketleme Sorumlusu', 'PKT-01', 'GELDI'],
    ['P-007', 'Zeynep Aydın', 'PAKETLEME', 'Paketleme Elemanı', 'PKT-01', 'GELDI'],
    ['P-008', 'Murat Öztürk', 'DEPO', 'Depo Sorumlusu', null, 'GELDI'],
    ['P-009', 'Kemal Doğan', 'DEPO', 'Forklift Operatörü', null, 'GELMEDI'],
    ['P-010', 'Ayşe Demir', 'PLANLAMA', 'Üretim Planlama', null, 'GELDI'],
  ];
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date());
  const entries = staff.map(([sicil_no, full_name, department_code, title, m, status]) => ({
    personnel_id: per.savePersonnel(db, u.admin, { sicil_no, full_name, department_code, title, machine_id: m ? mach[m] : null }), status }));
  per.saveAttendance(db, u.admin, { date: today, entries });
}

function dateAdd(days) { return new Date(Date.now() + days * 864e5).toISOString().slice(0, 10); }

/** ornek/ klasörüne örnek günlük sevk listeleri yazar. */
async function writeSamples(dir = path.join(__dirname, '..', 'ornek')) {
  const ExcelJS = require('exceljs');
  fs.mkdirSync(dir, { recursive: true });
  const rows = [
    ['DL-LARA-2K-BYZ', 'Lara 2 Kapaklı Gardırop Beyaz', 4, 'Yıldız Mobilya Bayi - Ankara', 'SP-24101', 'Horoz Lojistik'],
    ['MS-NOVA-120-SNM', 'Nova Çalışma Masası 120 cm Sonoma', 6, 'Yıldız Mobilya Bayi - Ankara', 'SP-24101', 'Horoz Lojistik'],
    ['KN-ELIT-100-BYZ', 'Elit Konsol 100 cm Beyaz', 2, 'Online Sipariş - Elif D.', 'SP-24102', 'Yurtiçi Kargo'],
    ['DL-LARA-2KA-BYZ', 'Lara 2 Kapaklı Aynalı Gardırop Beyaz', 3, 'Kuzey Bayi - Samsun', 'SP-24103', 'Kendi Aracımız'],
    ['TV-MODA-180-ANT', 'Moda TV Ünitesi 180 cm Antrasit', 3, 'Ege Home - İzmir', 'SP-24105', 'Aras Kargo'],
    ['RF-KARE-60-CVZ', 'Kare Duvar Rafı 60 cm Ceviz', 10, 'Ev Dekor Ltd. Şti.', 'SP-24104', 'MNG Kargo'],
    ['KN-ELIT-100-BYZ', 'Elit Konsol 100 cm Beyaz', 9, 'Marmara Bayi - Bursa', 'SP-24107', 'Horoz Lojistik'],
    ['DL-LARA-2K-BYZ', 'Lara 2 Kapaklı Gardırop Beyaz', 8, 'Marmara Bayi - Bursa', 'SP-24107', 'Horoz Lojistik'],
    ['YT-ZEN-160-BYZ', 'Zen Yatak Başlığı 160 Beyaz', 2, 'Online Sipariş - Elif D.', 'SP-24102', 'Yurtiçi Kargo'],
    ['MS-NOVA-120-SNM', 'Nova Çalışma Masası 120 cm Sonoma', 'iki', 'Ofis Plus', 'SP-24108', 'Aras Kargo'],
  ];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sevk Listesi');
  ws.addRow([`Günlük Sevk Listesi — ${new Date().toLocaleDateString('tr-TR')}`]).font = { bold: true, size: 13 };
  ws.addRow(['Ürün Kodu', 'Model / Varyant', 'Adet', 'Müşteri / Bayi', 'Sipariş No', 'Kargo Firması']).font = { bold: true };
  rows.forEach(r => ws.addRow(r));
  ws.addRow([]);
  ws.addRow(['TOPLAM', '', { formula: `SUM(C3:C${rows.length + 2})` }]);
  [16, 38, 8, 30, 12, 18].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  await wb.xlsx.writeFile(path.join(dir, 'ornek_gunluk_sevk_listesi.xlsx'));
  const csv = ['Stok Kodu;Ürün Adı;Miktar;Bayi;Sipariş No;Kargo', ...rows.slice(0, 6).map(r => r.join(';'))].join('\r\n');
  fs.writeFileSync(path.join(dir, 'ornek_gunluk_sevk_listesi.csv'), '\uFEFF' + csv);
  const wb2 = new ExcelJS.Workbook();
  const w2 = wb2.addWorksheet('Liste');
  w2.addRow(['Ürün', 'Müşteri', 'Tarih']);
  w2.addRow(['Lara Gardırop', 'Ahmet', '01.12.2026']);
  await wb2.xlsx.writeFile(path.join(dir, 'hatali_kolon_ornegi.xlsx'));
}

if (require.main === module) {
  const file = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'mes.db');
  const args = process.argv.slice(2);
  const recipe = args.indexOf('--recete');
  if (recipe >= 0) {
    const f = args[recipe + 1];
    if (!f || !fs.existsSync(f)) { console.error('Kullanım: npm run recete -- "C:\\yol\\RECETE.xlsx"'); process.exit(1); }
    const db = openDb(file);
    const admin = db.prepare("SELECT * FROM users WHERE role='YONETICI' AND active=1 ORDER BY id LIMIT 1").get();
    cat.importRecipes(db, admin, fs.readFileSync(f)).then(r => {
      console.log(`Reçete aktarıldı: ${r.sheets} sayfa, ${r.products_created} yeni / ${r.products_updated} güncellenen ürün, ${r.parts} parça, ${r.materials_created} yeni malzeme.`);
      if (r.warnings.length) console.log('Uyarılar:\n - ' + r.warnings.join('\n - '));
    }).catch(e => { console.error('HATA:', e.message); process.exit(1); });
    return;
  }
  if (args.includes('--reset') || args.includes('--bos')) {
    if (fs.existsSync(file)) {
      const backup = file.replace(/\.db$/, '') + `-yedek-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`;
      const tmp = openDb(file); tmp.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`); tmp.close();
      console.log('Mevcut veritabanı yedeklendi:', backup);
    }
    for (const f of [file, file + '-wal', file + '-shm']) if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  const db = openDb(file);
  if (db.prepare('SELECT COUNT(*) c FROM users').get().c) {
    console.log('Veritabanında zaten veri var. Sıfırlamak için: npm run seed (örnek veri) veya npm run bos (boş kurulum)');
  } else if (args.includes('--bos')) {
    seedEmpty(db);
    console.log('Boş kurulum hazır. Giriş: admin / admin123 (ilk girişte şifreyi değiştirin).');
  } else {
    seed(db);
    console.log('Örnek veriler yüklendi:', file);
  }
  if (!args.includes('--bos')) writeSamples().then(() => console.log('Örnek Excel dosyaları: ornek/'));
}

module.exports = { seed, seedEmpty, writeSamples, USERS };
