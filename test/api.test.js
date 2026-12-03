'use strict';
/* Uçtan uca API testleri: node --test test/ */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { openDb } = require('../src/db');
const { seed, writeSamples } = require('../src/seed');
const { createApp } = require('../src/server');

const os = require('os');
const SAMPLES = fs.mkdtempSync(path.join(os.tmpdir(), 'mes-ornek-'));  // örnek dosyalar depoyu kirletmesin
let server, base, db;
const tokens = {};

async function call(user, method, url, body, raw = false) {
  const opt = { method, headers: { Authorization: `Bearer ${tokens[user]}` } };
  if (body instanceof FormData) opt.body = body;
  else if (body) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const res = await fetch(base + url, opt);
  if (raw) return res;
  const json = await res.json();
  return { status: res.status, body: json };
}
async function upload(user, file, name = path.basename(file)) {
  const fd = new FormData();
  fd.append('file', new Blob([fs.readFileSync(file)]), name);
  return call(user, 'POST', '/api/reconciliations', fd);
}

test.before(async () => {
  db = openDb(':memory:');
  seed(db);
  await writeSamples(SAMPLES);
  server = createApp(db, { factory: 'Test Mobilya' }).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [u, p] of [['admin', 'admin123'], ['depo', 'depo123'], ['ebatlama', 'ebat123'], ['bantlama', 'bant123'], ['cnc', 'cnc123'], ['paketleme', 'paket123'], ['planlama', 'planlama123']]) {
    const r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) });
    tokens[u] = (await r.json()).token;
  }
});
test.after(() => server.close());

test('hatalı giriş reddedilir, yetkisiz erişim 401', async () => {
  const r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'x' }) });
  assert.equal(r.status, 401);
  assert.equal((await fetch(base + '/api/stock')).status, 401);
});

test('rol yetkileri: operatör başka istasyonu ve kullanıcıları göremez', async () => {
  assert.equal((await call('ebatlama', 'GET', '/api/stations/BANTLAMA/queue')).status, 403);
  assert.equal((await call('ebatlama', 'GET', '/api/users')).status, 403);
  assert.equal((await call('ebatlama', 'GET', '/api/stations/EBATLAMA/queue')).status, 200);
});

test('parça bazlı üretim: parça kartı → ürün kartı → iş emri → parça istasyonları → paketleme → sipariş/depo', async () => {
  const mats = (await call('admin', 'GET', '/api/materials')).body;
  const m = c => mats.find(x => x.code === c).id;
  // Parça kartları (A ürün başına 2 adet, B 1 adet; B CNC'ye uğramaz)
  const pa = await call('planlama', 'POST', '/api/parts', { code: 'TST-YAN', name: 'Test Yan', length_mm: 1000, width_mm: 400, edges: ['U1', 'K1'],
    route: ['EBATLAMA', 'BANTLAMA', 'CNC'], board_material_id: m('LV-SNT18-BYZ'), band_material_id: m('BT-PVC04-BYZ') });
  assert.equal(pa.status, 200, JSON.stringify(pa.body));
  const pb = await call('planlama', 'POST', '/api/parts', { code: 'TST-ARKALIK', name: 'Test Arkalık', length_mm: 900, width_mm: 500, route: ['EBATLAMA'], board_material_id: m('LV-HDF03-BYZ') });
  const part = (await call('admin', 'GET', `/api/parts/${pa.body.id}`)).body;
  assert.equal(part.materials.find(x => x.station_code === 'EBATLAMA').qty_per_part, 0.4, 'sunta 1000x400 = 0,4 m2');
  assert.equal(part.materials.find(x => x.station_code === 'BANTLAMA').qty_per_part, 1.4, 'bant 1 uzun + 1 kısa = 1,4 mt');
  // Ürün kartı: parçalar + paket malzemesi
  const pr = await call('planlama', 'POST', '/api/products', { sku: '176_B_D2', name: 'Test Ürün 176', category: 'Test',
    parts: [{ part_id: pa.body.id, qty: 2 }, { part_id: pb.body.id, qty: 1 }], packaging: [{ material_id: m('AM-KOLI-640X240X75'), qty_per_unit: 1 }, { material_id: m('HR-KAVELA'), qty_per_unit: 8 }] });
  assert.equal(pr.status, 200, JSON.stringify(pr.body));
  const pd = (await call('admin', 'GET', `/api/products/${pr.body.id}`)).body;
  assert.equal(pd.parts.length, 2);
  assert.equal(pd.route, 'EBATLAMA → BANTLAMA → CNC → PAKETLEME');
  // Sipariş önce (depoda yok) → üretim siparişe gidecek (senaryo 1 ve 3)
  const o = await call('depo', 'POST', '/api/orders', { header: { customer_name: 'Test Bayi', carrier: 'Aras Kargo' }, lines: [{ product_id: pr.body.id, qty: 2 }] });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  assert.equal((await call('depo', 'GET', `/api/orders/${o.body.id}`)).body.lines[0].outstanding, 2);

  const { body: { id } } = await call('planlama', 'POST', '/api/work-orders', { product_id: pr.body.id, qty: 3, priority: 1 });
  let wo = (await call('admin', 'GET', `/api/work-orders/${id}`)).body;
  assert.equal(wo.steps.length, 5, 'Yan: 3 adım + Arkalık: 1 adım + Paketleme');
  const yan = st => wo.steps.find(s => s.part_code === 'TST-YAN' && s.station_code === st);
  const ark = wo.steps.find(s => s.part_code === 'TST-ARKALIK');
  const pack = wo.steps.find(s => s.station_code === 'PAKETLEME');
  assert.equal(yan('EBATLAMA').input, 6, '3 ürün x 2 yan');
  // Bantlama, yan parçası kesilmeden başlayamaz; paketleme parçalar bitmeden başlayamaz
  assert.match((await call('bantlama', 'POST', `/api/steps/${yan('BANTLAMA').id}/start`)).body.error, /önceki istasyondan/i);
  assert.match((await call('paketleme', 'POST', `/api/steps/${pack.id}/start`)).body.error, /hazır set yok/i);
  // Ebatlama: 6 yan (1 fire), 3 arkalık
  await call('ebatlama', 'POST', `/api/steps/${yan('EBATLAMA').id}/start`);
  assert.equal((await call('ebatlama', 'POST', `/api/steps/${yan('EBATLAMA').id}/complete`, { qty_done: 5, qty_scrap: 1, scrap_reason: 'Ölçü hatası' })).status, 200);
  await call('ebatlama', 'POST', `/api/steps/${ark.id}/start`);
  await call('ebatlama', 'POST', `/api/steps/${ark.id}/complete`, { qty_done: 3 });
  for (const [u, st] of [['bantlama', 'BANTLAMA'], ['cnc', 'CNC']]) {
    await call(u, 'POST', `/api/steps/${yan(st).id}/start`);
    assert.equal((await call(u, 'POST', `/api/steps/${yan(st).id}/complete`, { qty_done: 5 })).status, 200);
  }
  wo = (await call('admin', 'GET', `/api/work-orders/${id}`)).body;
  assert.equal(wo.steps.find(s => s.is_pack).pending, 2, '5 yan / 2 = 2 tam set');
  // Fire telafisi: 1 yan ek üretim → 3. set tamamlanabilir
  assert.equal((await call('planlama', 'POST', `/api/work-orders/${id}/extra-parts`, { part_id: pa.body.id, qty: 1, reason: 'Fire telafisi' })).status, 200);
  for (const [u, st] of [['ebatlama', 'EBATLAMA'], ['bantlama', 'BANTLAMA'], ['cnc', 'CNC']]) {
    assert.equal((await call(u, 'POST', `/api/steps/${yan(st).id}/complete`, { qty_done: 1 })).status, 200, st);
  }
  // Paketleme: 3 set → 2 siparişe, 1 depoya (senaryo 3)
  await call('paketleme', 'POST', `/api/steps/${pack.id}/start`);
  const pk = await call('paketleme', 'POST', `/api/steps/${pack.id}/complete`, { qty_done: 3 });
  assert.equal(pk.status, 200, JSON.stringify(pk.body));
  assert.equal(pk.body.units.length, 3);
  assert.deepEqual(pk.body.routing.orders.map(x => x.qty), [2]);
  assert.equal(pk.body.routing.stock, 1);
  wo = (await call('admin', 'GET', `/api/work-orders/${id}`)).body;
  assert.equal(wo.status, 'TAMAMLANDI');
  const st = (await call('admin', 'GET', '/api/stock')).body.find(x => x.sku === '176_B_D2');
  assert.equal(st.on_hand, 1); assert.equal(st.reserved_orders, 2);
  // Siparişi sevk et → sipariş tamamlanır, depo stoğu değişmez
  const sh = await call('depo', 'POST', `/api/orders/${o.body.id}/ship`, { tracking_no: 'AR-1' });
  assert.equal(sh.status, 200, JSON.stringify(sh.body));
  const od = (await call('depo', 'GET', `/api/orders/${o.body.id}`)).body;
  assert.equal(od.status, 'TAMAMLANDI'); assert.equal(od.lines[0].shipped, 2);
  assert.equal((await call('admin', 'GET', '/api/stock')).body.find(x => x.sku === '176_B_D2').on_hand, 1);
  // Yeni sipariş: depodaki 1 adet anında siparişe ayrılır (senaryo: sipariş var, depoda var)
  const o2 = await call('depo', 'POST', '/api/orders', { header: { customer_name: 'Online Müşteri' }, lines: [{ product_id: pr.body.id, qty: 3 }] });
  const od2 = (await call('depo', 'GET', `/api/orders/${o2.body.id}`)).body;
  assert.equal(od2.lines[0].reserved, 1); assert.equal(od2.lines[0].outstanding, 2);
  // yetersiz stokla serbest sevkiyat engellenir
  const tooMuch = await call('depo', 'POST', '/api/shipments', { header: { customer_name: 'Test', carrier: 'Aras Kargo' }, lines: [{ product_id: pr.body.id, qty: 1 }], confirm_now: true });
  assert.equal(tooMuch.status, 409);
});

test('fabrika reçete Excel formatı içe aktarılır (sayfa = ürün)', async () => {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('TST_1');
  ws.getCell('A2').value = 'TST_1 DENEME RAFI';
  ws.addRow([]); ws.spliceRows(3, 0, ['AÇIKLAMA', 'PARÇA KODU', 'BOY', 'EN', 'ADET', 'DELİK', 'UZUN', 'UZUN', 'KISA', 'KISA', null, 'SUNTA']);
  ws.addRow(['1 ( ÜST )', 1, 800, 160, 1, 'CNC', '0.40', '0.40', '0.40', '0.40']);
  ws.addRow(['2 ( ALTLAR )', 2, 800, 70, 2, 'YOK', '0.40', null, null, null]);
  ws.addRow(['ARKALIK', 3, 780, 300, 1]);
  ws.addRow(['1 PLAKA 25 TAKIM VERİR', null, null, null, 25]);
  ws.addRow(['KOLİ ÖLÇÜSÜ']); ws.addRow(['BOY', 'EN', 'YÜKSEKLİK']); ws.addRow([640, 240, 75]);
  ws.addRow(['PETEK KARTON ÖLÇÜSÜ']); ws.addRow(['BOY', 'EN', 'ADET']); ws.addRow([640, 72, 2]); ws.addRow(['TOPLAM']);
  ws.addRow(['TST_1']); ws.addRow(['ADET', 'MALZEME İSMİ']); ws.addRow([6, 'RAFİX PLASTİK']); ws.addRow([6, 'RAFİX MİL']);
  wb.addWorksheet('ESKI_1-İPTAL');
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const fd = new FormData(); fd.append('file', new Blob([buf]), 'RECETE.xlsx');
  const r = await call('planlama', 'POST', '/api/products/import-recipes', fd);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.products_created, 1); assert.equal(r.body.parts, 3);
  const p = (await call('admin', 'GET', '/api/products')).body.find(x => x.sku === 'TST_1');
  const d = (await call('admin', 'GET', `/api/products/${p.id}`)).body;
  assert.equal(d.name, 'TST_1 DENEME RAFI');
  assert.match(d.notes, /25 TAKIM/);
  const ust = d.parts.find(x => x.name === 'ÜST');
  assert.equal(ust.route, 'EBATLAMA → BANTLAMA → CNC'); assert.equal(ust.edges, 'U1,U2,K1,K2');
  assert.equal(d.parts.find(x => x.name === 'ALTLAR').route, 'EBATLAMA → BANTLAMA');
  assert.equal(d.parts.find(x => x.name === 'ALTLAR').qty, 2);
  assert.equal(d.parts.find(x => x.name === 'ARKALIK').route, 'EBATLAMA');
  assert.deepEqual(d.packaging.map(x => x.code).sort(), ['AM-KOLI-640X240X75', 'AM-PETEK-640X72', 'HR-RAFIXMIL', 'HR-RAFIXPLASTIK']);
  // tekrar yüklemede güncellenir, çoğaltılmaz
  const fd2 = new FormData(); fd2.append('file', new Blob([buf]), 'RECETE.xlsx');
  const r2 = await call('planlama', 'POST', '/api/products/import-recipes', fd2);
  assert.equal(r2.body.products_updated, 1); assert.equal(r2.body.products_created, 0);
  assert.equal((await call('admin', 'GET', `/api/products/${p.id}`)).body.parts.length, 3);
  // içe aktarılan ürün için iş emri açılabilir
  assert.equal((await call('planlama', 'POST', '/api/work-orders', { product_id: p.id, qty: 2 })).status, 200);
});

test('Excel mutabakatı: hazır / kısmi / yok / tanımsız ve istasyon dağılımı', async () => {
  const r = await upload('depo', path.join(SAMPLES, 'ornek_gunluk_sevk_listesi.xlsx'));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rec = (await call('depo', 'GET', `/api/reconciliations/${r.body.id}`)).body;
  const by = sku => rec.lines.filter(l => l.sku === sku);
  assert.equal(rec.warnings.length, 1, 'sayısal olmayan adet uyarısı');
  assert.equal(by('YT-ZEN-160-BYZ')[0].status, 'TANIMSIZ');
  const moda = by('TV-MODA-180-ANT')[0];
  assert.equal(moda.status, 'YOK');
  // MODA: üretimde 3 paketleme + 2 CNC var ama açık sipariş SP-24090 2 adet bekliyor → kalan 1 paketleme + 2 CNC
  assert.deepEqual(moda.pipeline.coverage, { PAKETLEME: 1, CNC: 2 });
  const lara = by('DL-LARA-2K-BYZ');
  assert.equal(lara[0].status, 'HAZIR'); assert.equal(lara[1].status, 'KISMI');
  assert.equal(lara[0].allocated_qty + lara[1].allocated_qty, lara[0].stock_free_before);
  assert.ok(rec.priority_list.length > 0);
  for (const u of ['export.xlsx', 'export.pdf', 'priority.xlsx']) {
    const res = await call('depo', 'GET', `/api/reconciliations/${r.body.id}/${u}`, null, true);
    assert.equal(res.status, 200);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.subarray(0, 2).toString(), u.endsWith('pdf') ? '%P' : 'PK');
  }
  // Siparişe dönüştür: depodakiler ayrılır, eksikler üretimden beklenir
  const os = await call('depo', 'POST', `/api/reconciliations/${r.body.id}/orders`);
  assert.equal(os.status, 200, JSON.stringify(os.body));
  assert.ok(os.body.ids.length >= 5);
  assert.equal((await call('depo', 'POST', `/api/reconciliations/${r.body.id}/shipments`, {})).status, 400, 'siparişe dönüşen mutabakattan sevk emri açılamaz');
  const wos = await call('planlama', 'POST', `/api/reconciliations/${r.body.id}/work-orders`, {});
  assert.equal(wos.status, 200, JSON.stringify(wos.body));
});

test('CSV (noktalı virgül) ve hatalı kolon dosyası', async () => {
  const ok = await upload('depo', path.join(SAMPLES, 'ornek_gunluk_sevk_listesi.csv'));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const bad = await upload('depo', path.join(SAMPLES, 'hatali_kolon_ornegi.xlsx'));
  assert.equal(bad.status, 422);
  assert.match(bad.body.error, /Zorunlu kolon/);
  const wrongType = await upload('depo', path.join(__dirname, '..', 'package.json'), 'liste.pdf');
  assert.equal(wrongType.status, 400);
  assert.match(wrongType.body.error, /Desteklenmeyen dosya/);
});

test('denetim izi değiştirilemez ve zincir doğrulanır', async () => {
  assert.throws(() => db.prepare('UPDATE audit_log SET username=? WHERE id=1').run('x'), /değiştirilemez/);
  assert.throws(() => db.prepare('DELETE FROM station_logs').run(), /silinemez/);
  const v = (await call('admin', 'GET', '/api/audit/verify')).body;
  assert.equal(v.ok, true);
  assert.ok(v.count > 50);
});

test('iş emri talebi: personel açar, yönetici onaylar → iş emri istasyonda görünür', async () => {
  const prods = (await call('admin', 'GET', '/api/products')).body;
  const raf = prods.find(p => p.sku === 'RF-KARE-60-CVZ');   // CNC'ye uğramaz
  const masa = prods.find(p => p.sku === 'MS-NOVA-120-SNM');
  // CNC operatörü kendi bölümünden geçmeyen ürüne talep açamaz
  const bad = await call('cnc', 'POST', '/api/requests', { product_id: raf.id, qty: 3, reason: 'Deneme' });
  assert.equal(bad.status, 403);
  // gerekçe zorunlu
  assert.equal((await call('cnc', 'POST', '/api/requests', { product_id: masa.id, qty: 3 })).status, 400);
  const r = await call('cnc', 'POST', '/api/requests', { product_id: masa.id, qty: 3, priority: 2, reason: 'Fire telafisi' });
  assert.equal(r.status, 200);
  // onay öncesi iş emri yok, operatör onaylayamaz
  assert.equal((await call('cnc', 'POST', `/api/requests/${r.body.id}/approve`, {})).status, 403);
  assert.equal((await call('admin', 'GET', '/api/requests/pending-count')).body.count, 1);
  // operatör yalnız kendi talebini görür
  const depoReq = await call('depo', 'POST', '/api/requests', { product_id: raf.id, qty: 5, reason: 'Stok tamamlama' });
  assert.equal((await call('cnc', 'GET', '/api/requests')).body.length, 1);
  assert.equal((await call('admin', 'GET', '/api/requests')).body.length, 2);
  // yönetici adedi düzelterek onaylar
  const ap = await call('admin', 'POST', `/api/requests/${r.body.id}/approve`, { qty: 4, note: 'Tamam' });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  const wo = (await call('admin', 'GET', `/api/work-orders/${ap.body.work_order_id}`)).body;
  assert.equal(wo.qty, 4);
  assert.equal(wo.priority, 2);
  const q = (await call('ebatlama', 'GET', '/api/stations/EBATLAMA/queue')).body;
  assert.ok(q.ready.some(j => j.wo_no === ap.body.wo_no), 'onaylanan iş emri ilk istasyonda görünmeli');
  // ikinci kez onaylanamaz; red gerekçe ister
  assert.equal((await call('admin', 'POST', `/api/requests/${r.body.id}/approve`, {})).status, 400);
  assert.equal((await call('admin', 'POST', `/api/requests/${depoReq.body.id}/reject`, {})).status, 400);
  assert.equal((await call('admin', 'POST', `/api/requests/${depoReq.body.id}/reject`, { reason: 'Stok yeterli' })).status, 200);
  const mine = (await call('depo', 'GET', '/api/requests')).body[0];
  assert.equal(mine.status, 'REDDEDILDI');
  assert.equal(mine.review_note, 'Stok yeterli');
});

test('istasyonda iş emri ÜRÜN olarak tek kart düşer; ürün adedi parçalara dağıtılır, fire parçaya yazılır', async () => {
  const p = (await call('admin', 'GET', '/api/products')).body.find(x => x.sku === 'KN-ELIT-100-BYZ');
  const { body: { id } } = await call('planlama', 'POST', '/api/work-orders', { product_id: p.id, qty: 4, priority: 1 });
  let q = (await call('ebatlama', 'GET', '/api/stations/EBATLAMA/queue')).body;
  const job = q.jobs.find(j => j.wo_id === id);
  assert.ok(job, 'iş emri ebatlamada tek kart olarak görünmeli');
  assert.equal(q.jobs.filter(j => j.wo_id === id).length, 1);
  assert.equal(job.parts.length, 5, 'Elit konsolun 5 parça çeşidi kartın içinde');
  assert.equal(job.ready_sets, 4);
  // başka istasyonun operatörü bu işi başlatamaz
  assert.equal((await call('bantlama', 'POST', `/api/work-orders/${id}/station/EBATLAMA/start`)).status, 403);
  assert.equal((await call('ebatlama', 'POST', `/api/work-orders/${id}/station/EBATLAMA/start`)).status, 200);
  // 4 ürün tamamlandı; "Konsol Yan" parçasından 1 fire (8 yan parçanın 7'si sağlam)
  const yan = job.parts.find(x => x.part_code === 'ELIT-YAN-BYZ');
  const lines = job.parts.map(x => ({ step_id: x.step_id, qty_done: x === yan ? 7 : 4 * x.part_qty, qty_scrap: x === yan ? 1 : 0, scrap_reason: x === yan ? 'Yüzey çiziği/darbe' : null }));
  // fire nedeni olmadan reddedilir ve hiçbir şey kaydedilmez
  const bad = await call('ebatlama', 'POST', `/api/work-orders/${id}/station/EBATLAMA/complete`, { lines: lines.map(l => ({ ...l, scrap_reason: null })) });
  assert.equal(bad.status, 400);
  assert.equal((await call('admin', 'GET', `/api/work-orders/${id}`)).body.steps.filter(s => s.station_code === 'EBATLAMA').reduce((a, s) => a + s.qty_done, 0), 0);
  const ok = await call('ebatlama', 'POST', `/api/work-orders/${id}/station/EBATLAMA/complete`, { lines, note: 'sol yan çizildi' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const wo = (await call('admin', 'GET', `/api/work-orders/${id}`)).body;
  const yanStep = wo.steps.find(s => s.part_code === 'ELIT-YAN-BYZ' && s.station_code === 'EBATLAMA');
  assert.equal(yanStep.qty_done, 7); assert.equal(yanStep.qty_scrap, 1);
  assert.ok(wo.logs.some(l => l.action === 'FIRE' && l.parts?.some(x => x.part_code === 'ELIT-YAN-BYZ' && x.qty === 1) && /sol yan çizildi/.test(l.note)), 'fire kaydında parça ve açıklama yazmalı');
  // ebatlamada bu iş emri için iş kalmadı; bantlamada tek kart olarak görünür
  q = (await call('ebatlama', 'GET', '/api/stations/EBATLAMA/queue')).body;
  assert.ok(!q.jobs.some(j => j.wo_id === id));
  const bq = (await call('bantlama', 'GET', '/api/stations/BANTLAMA/queue')).body;
  assert.equal(bq.jobs.filter(j => j.wo_id === id).length, 1);
  assert.equal(bq.jobs.find(j => j.wo_id === id).ready_sets, 3, 'yan parçadaki fire yüzünden bantlamada 3 tam set var');
});

test('tek iş emri: ürünün bütün parçaları bir iş emrinde; hareketler parça parça değil iş emri başına tek satır', async () => {
  const p = (await call('admin', 'GET', '/api/products')).body.find(x => x.sku === 'DL-LARA-2K-BYZ');
  const before = (await call('admin', 'GET', '/api/work-orders')).body.length;
  const { body: { id } } = await call('planlama', 'POST', '/api/work-orders', { product_id: p.id, qty: 2, priority: 1 });
  const list = (await call('admin', 'GET', '/api/work-orders')).body;
  assert.equal(list.length, before + 1, 'parça sayısı kadar değil, yalnız 1 iş emri açılmalı');
  const wo0 = list.find(w => w.id === id);
  assert.ok(wo0.part_count > 1, 'parçalar bu iş emrinin altında');
  // panelde "iş emri" sayısı parça adımı değil iş emri sayısıdır
  const before2 = (await call('admin', 'GET', '/api/dashboard')).body.stations.find(s => s.code === 'EBATLAMA').jobs;
  const openAtEbat = (await call('ebatlama', 'GET', '/api/stations/EBATLAMA/queue')).body.jobs.length;
  assert.equal(before2, openAtEbat);
  // ebatlamada iş emrini tek seferde kapat
  const job = (await call('ebatlama', 'GET', '/api/stations/EBATLAMA/queue')).body.jobs.find(j => j.wo_id === id);
  const lines = job.parts.map(x => ({ step_id: x.step_id, qty_done: x.pending }));
  assert.equal((await call('ebatlama', 'POST', `/api/work-orders/${id}/station/EBATLAMA/complete`, { lines })).status, 200);
  const mine = l => l.wo_no === wo0.wo_no && l.station_code === 'EBATLAMA';
  const sq = (await call('ebatlama', 'GET', '/api/stations/EBATLAMA/queue')).body.logs.filter(mine);
  assert.equal(sq.length, 1, 'istasyon hareketlerinde bu iş emri tek satır: ' + JSON.stringify(sq.map(l => l.action)));
  assert.equal(sq[0].action, 'TAMAMLA');
  assert.equal(sq[0].part_count, job.parts.length);
  assert.equal(sq[0].qty, lines.reduce((a, l) => a + l.qty_done, 0));
  const wl = (await call('admin', 'GET', `/api/work-orders/${id}`)).body.logs.filter(l => l.station_code === 'EBATLAMA');
  assert.equal(wl.length, 1);
  const dl = (await call('admin', 'GET', '/api/dashboard')).body.recentLogs.filter(mine);
  assert.equal(dl.length, 1);
});

test('personel: bölüm listesi, makineye atama, makine başında kim var', async () => {
  const deps = (await call('admin', 'GET', '/api/departments')).body;
  for (const c of ['EBATLAMA', 'BANTLAMA', 'CNC', 'PAKETLEME', 'DEPO', 'PLANLAMA', 'IDARI']) assert.ok(deps.find(d => d.code === c), c);
  // Örnek veride her istasyonun makinesi ve başındaki personel var
  const machines = (await call('ebatlama', 'GET', '/api/machines')).body;
  const ebt = machines.find(m => m.code === 'EBT-01');
  assert.deepEqual(ebt.operators.map(o => o.full_name).sort(), ['Ali Koç', 'Mehmet Yılmaz']);
  // Operatör personel listesini ve devamsızlığı göremez/değiştiremez
  assert.equal((await call('ebatlama', 'GET', '/api/personnel')).status, 403);
  assert.equal((await call('ebatlama', 'POST', '/api/attendance', { date: '2026-12-01', entries: [{ personnel_id: 1, status: 'GELDI' }] })).status, 403);
  assert.equal((await call('depo', 'POST', '/api/personnel', { full_name: 'X', department_code: 'DEPO' })).status, 403);

  // Yeni bölüm + makine + personel
  assert.equal((await call('admin', 'POST', '/api/departments', { code: 'Montaj', name: 'Montaj' })).status, 200);
  const m = await call('planlama', 'POST', '/api/machines', { code: 'mnt-01', name: 'Montaj Tezgahı', department_code: 'MONTAJ' });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  const p1 = await call('planlama', 'POST', '/api/personnel', { full_name: '  Deniz   Yurt ', department_code: 'MONTAJ', sicil_no: 'P-100', title: 'Usta', machine_id: m.body.id });
  assert.equal(p1.status, 200, JSON.stringify(p1.body));
  const p2 = await call('planlama', 'POST', '/api/personnel', { full_name: 'Can Er', department_code: 'MONTAJ' });
  assert.equal((await call('planlama', 'POST', '/api/personnel', { full_name: 'Aynı Sicil', department_code: 'MONTAJ', sicil_no: 'p-100' })).status, 400);
  assert.equal((await call('planlama', 'POST', '/api/personnel', { full_name: '', department_code: 'MONTAJ' })).status, 400);
  assert.equal((await call('planlama', 'POST', '/api/personnel', { full_name: 'X', department_code: 'YOK' })).status, 400);
  let list = (await call('planlama', 'GET', '/api/personnel?department=MONTAJ')).body;
  assert.deepEqual(list.map(p => p.full_name), ['Can Er', 'Deniz Yurt']);
  assert.equal(list.find(p => p.id === p1.body.id).machine_code, 'MNT-01');
  // Makine ekranından toplu atama: başında ikisi de çalışsın
  assert.equal((await call('planlama', 'PUT', `/api/machines/${m.body.id}`, { code: 'MNT-01', name: 'Montaj Tezgahı 1', department_code: 'MONTAJ', operator_ids: [p1.body.id, p2.body.id] })).status, 200);
  let mm = (await call('admin', 'GET', '/api/machines?department=MONTAJ')).body[0];
  assert.equal(mm.name, 'Montaj Tezgahı 1');
  assert.equal(mm.operators.length, 2);
  // Personel ayrılınca (pasif) makineden düşer
  assert.equal((await call('planlama', 'PUT', `/api/personnel/${p2.body.id}`, { full_name: 'Can Er', department_code: 'MONTAJ', machine_id: m.body.id, active: false })).status, 200);
  mm = (await call('admin', 'GET', '/api/machines?department=MONTAJ')).body[0];
  assert.deepEqual(mm.operators.map(o => o.full_name), ['Deniz Yurt']);
  assert.equal((await call('admin', 'GET', '/api/personnel?department=MONTAJ&active=1')).body.length, 1);
});

test('devamsızlık: günlük işaretleme, makine başı uyarısı, tarih aralığı özeti', async () => {
  const deps = (await call('admin', 'GET', '/api/personnel?department=CNC&active=1')).body;
  const cnc = deps[0];
  const d1 = '2026-11-02', d2 = '2026-11-03', d3 = '2026-11-04';
  // Geçersiz istekler
  assert.equal((await call('planlama', 'POST', '/api/attendance', { date: '02.11.2026', entries: [{ personnel_id: cnc.id, status: 'GELDI' }] })).status, 400);
  assert.equal((await call('planlama', 'POST', '/api/attendance', { date: d1, entries: [{ personnel_id: cnc.id, status: 'TATIL' }] })).status, 400);
  assert.equal((await call('planlama', 'POST', '/api/attendance', { date: d1, entries: [] })).status, 400);
  // Günlük liste: tüm birimler, işaretlenmemiş olarak gelir
  let day = (await call('planlama', 'GET', `/api/attendance?date=${d1}`)).body;
  assert.ok(day.total >= 10);
  assert.equal(day.unmarked, day.total);
  const all = day.rows.map(r => ({ personnel_id: r.personnel_id, status: 'GELDI' }));
  all.find(r => r.personnel_id === cnc.id).status = 'RAPORLU';
  assert.equal((await call('planlama', 'POST', '/api/attendance', { date: d1, entries: all })).body.count, all.length);
  day = (await call('planlama', 'GET', `/api/attendance?date=${d1}&department=CNC`)).body;
  assert.equal(day.rows.length, 1);
  assert.equal(day.rows[0].status, 'RAPORLU');
  assert.equal(day.rows[0].machine_code, 'CNC-01');
  // Aynı gün tekrar kaydedilince güncellenir (tek kayıt), boş durum kaydı siler
  await call('admin', 'POST', '/api/attendance', { date: d2, entries: [{ personnel_id: cnc.id, status: 'GELMEDI', note: 'Haber vermedi' }] });
  await call('admin', 'POST', '/api/attendance', { date: d3, entries: [{ personnel_id: cnc.id, status: 'GEC_GELDI' }] });
  await call('admin', 'POST', '/api/attendance', { date: d3, entries: [{ personnel_id: cnc.id, status: 'IZINLI' }] });
  // Makine başındaki tek kişi o gün yoksa makine "boş" görünür
  let m = (await call('cnc', 'GET', `/api/machines?date=${d2}`)).body.find(x => x.code === 'CNC-01');
  assert.equal(m.unattended, true);
  assert.equal(m.operators[0].att_status, 'GELMEDI');
  m = (await call('cnc', 'GET', `/api/machines?date=${d1}`)).body.find(x => x.code === 'EBT-01');
  assert.equal(m.unattended, false);
  assert.equal(m.present_count, 2);
  // Özet
  const sum = (await call('planlama', 'GET', `/api/attendance/summary?from=${d1}&to=${d3}&department=CNC`)).body;
  const r = sum.rows.find(x => x.personnel_id === cnc.id);
  assert.deepEqual([r.RAPORLU, r.GELMEDI, r.IZINLI, r.GEC_GELDI, r.marked, r.absent_days], [1, 1, 1, 0, 3, 3]);
  assert.equal((await call('planlama', 'GET', `/api/attendance/summary?from=${d3}&to=${d1}`)).status, 400);
  await call('admin', 'POST', '/api/attendance', { date: d3, entries: [{ personnel_id: cnc.id, status: '' }] });
  const hist = (await call('admin', 'GET', `/api/personnel/${cnc.id}/attendance?from=${d1}&to=${d3}`)).body;
  assert.deepEqual(hist.days.map(x => x.work_date), [d2, d1]);
  assert.equal(hist.days[0].note, 'Haber vermedi');
});

test('mevcut veritabanı: personel tabloları eklenir, varsayılan makineler bir kez kurulur', () => {
  const file = path.join(SAMPLES, 'eski.db');
  let d = openDb(file);
  // Eski sürümü taklit et: yeni tablolar ve kurulum işareti yok
  d.exec("DROP TABLE attendance; DROP TABLE personnel; DROP TABLE machines; DROP TABLE departments; DELETE FROM counters WHERE name='KURULUM_MAKINE'");
  d.prepare("INSERT INTO counters(name,value) VALUES ('IE-2026', 7)").run();
  d.close();
  d = openDb(file);
  assert.equal(d.prepare('SELECT value FROM counters WHERE name=?').get('IE-2026').value, 7, 'mevcut veri korunur');
  assert.equal(d.prepare('SELECT COUNT(*) c FROM machines').get().c, 4);
  assert.equal(d.prepare('SELECT COUNT(*) c FROM departments').get().c, 7);
  d.prepare("DELETE FROM machines WHERE code='PKT-01'").run();
  d.close();
  d = openDb(file);
  assert.equal(d.prepare('SELECT COUNT(*) c FROM machines').get().c, 3, 'silinen varsayılan makine geri gelmez');
  d.close();
});
