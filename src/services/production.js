'use strict';
/**
 * ÜRETİM SERVİSİ — PARÇA BAZLI TAKİP
 *
 * İş emri açılırken ürün kartındaki her parça için, parçanın kendi rotasına göre
 * (ör. EBATLAMA → BANTLAMA → CNC) ayrı istasyon adımları oluşturulur; en sonda ürün
 * bazında tek bir PAKETLEME adımı bulunur.
 *
 * AKIŞ KURALLARI
 *   Parça zinciri:
 *     - İlk adım girdisi = iş emri adedi × ürün başına parça adedi (+ fire telafisi ek adet)
 *     - Sonraki adım girdisi = önceki adımın SAĞLAM çıktısı
 *     - Bekleyen = girdi − (sağlam + fire); önceki istasyondan parça gelmeden başlanamaz
 *   Paketleme:
 *     - Hazır set sayısı = min( her parçanın son adım sağlam çıktısı ÷ ürün başına adedi )
 *     - Paketleme yalnız hazır set kadar yapılabilir (tüm parçalar + paket malzemesi bir araya gelir)
 *     - Paketlemede karton/hırdavat/aparat (ürün kartı paket malzemeleri) stoktan düşülür
 *     - Paketlenen her set benzersiz barkodla mamul kaydı olur ve SİPARİŞ/DEPO yönlendirmesi yapılır
 *   Eski tip (parça tanımı olmayan) ürünler: ürün rotası tek bir "parça zinciri" gibi işlenir.
 */
const { nextNo, now } = require('../db');
const { audit } = require('../audit');
const { AppError, toInt, req: must } = require('../errors');
const orders = require('./orders');

const SCRAP_REASONS = ['Ölçü hatası', 'Yüzey çiziği/darbe', 'Bant kalkması', 'Delik kayması', 'Malzeme hatası', 'Makine arızası', 'Diğer'];

function getWo(db, id) {
  const wo = db.prepare(`SELECT w.*, p.sku, p.name AS product_name, p.package_count
                         FROM work_orders w JOIN products p ON p.id=w.product_id WHERE w.id=?`).get(id);
  if (!wo) throw new AppError('İş emri bulunamadı.', 404);
  return wo;
}

function stepsOf(db, woId) {
  return db.prepare(`SELECT s.*, st.name AS station_name, st.seq AS station_seq, pt.code AS part_code, pt.name AS part_name,
      pt.length_mm, pt.width_mm, pt.edges, pt.hole
    FROM work_order_steps s JOIN stations st ON st.code=s.station_code LEFT JOIN parts pt ON pt.id=s.part_id
    WHERE work_order_id=? ORDER BY s.seq`).all(woId);
}

const chainKey = s => s.part_id ?? 0;
const isPack = s => s.station_code === 'PAKETLEME';

/** Adımlara girdi/bekleyen hesaplar; paketleme için hazır set sayısını bulur. */
function withFlow(wo, steps) {
  const chains = new Map();
  let pack = null;
  for (const s of steps) {
    if (isPack(s)) { pack = s; continue; }
    if (!chains.has(chainKey(s))) chains.set(chainKey(s), []);
    chains.get(chainKey(s)).push(s);
  }
  const out = [];
  let kits = Infinity;
  for (const chain of chains.values()) {
    let input = wo.qty * chain[0].part_qty + (chain[0].extra_qty || 0);
    chain.forEach((s, i) => {
      if (i > 0) input = chain[i - 1].qty_done;
      out.push({ ...s, input, pending: Math.max(0, input - s.qty_done - s.qty_scrap), chain_pos: i, chain_len: chain.length,
        prev_station: i > 0 ? chain[i - 1].station_name : null, next_station: chain[i + 1]?.station_name || 'Paketleme' });
    });
    const last = chain[chain.length - 1];
    kits = Math.min(kits, Math.floor(last.qty_done / last.part_qty));
  }
  if (pack) {
    const input = chains.size ? Math.min(kits, wo.qty) : wo.qty;
    out.push({ ...pack, input, pending: Math.max(0, input - pack.qty_done - pack.qty_scrap), is_pack: true, next_station: 'Sipariş / Mamul Depo' });
  }
  return out.sort((a, b) => a.seq - b.seq);
}

/** Paketleme için parça bazında hazırlık durumu (kaç set için hazır). */
function kitStatus(flow) {
  const chains = new Map();
  for (const s of flow) if (!s.is_pack) chains.set(chainKey(s), s);   // son adım kalır
  return [...chains.values()].map(s => ({
    part_id: s.part_id, part_code: s.part_code || 'Ürün', part_name: s.part_name || 'Ürün bazlı üretim', part_qty: s.part_qty,
    ready_parts: s.qty_done, ready_sets: Math.floor(s.qty_done / s.part_qty), last_station: s.station_name,
  }));
}

function createWorkOrder(db, user, { product_id, qty, priority = 3, due_date = null, notes = null, source = 'MANUEL', reconciliation_id = null }) {
  const product = db.prepare('SELECT * FROM products WHERE id=? AND active=1').get(product_id);
  if (!product) throw new AppError('Ürün bulunamadı veya pasif.');
  qty = toInt(qty, 'Adet', { min: 1, max: 100000 });
  priority = toInt(priority, 'Öncelik', { min: 1, max: 4 });
  if (due_date && !/^\d{4}-\d{2}-\d{2}$/.test(due_date)) throw new AppError('Termin tarihi geçersiz.');
  const parts = db.prepare(`SELECT pp.part_id, pp.qty, pt.code FROM product_parts pp JOIN parts pt ON pt.id=pp.part_id
                            WHERE pp.product_id=? ORDER BY pp.id`).all(product_id);
  const plan = [];
  if (parts.length) {
    for (const p of parts) {
      const route = db.prepare('SELECT station_code FROM part_routes WHERE part_id=? ORDER BY seq').all(p.part_id);
      if (!route.length) throw new AppError(`"${p.code}" parçasının istasyon rotası tanımlı değil.`);
      for (const r of route) plan.push({ part_id: p.part_id, part_qty: p.qty, station_code: r.station_code });
    }
    plan.push({ part_id: null, part_qty: 1, station_code: 'PAKETLEME' });
  } else {
    const route = db.prepare('SELECT station_code FROM product_routes WHERE product_id=? ORDER BY seq').all(product_id);
    if (!route.length) throw new AppError(`"${product.sku}" ürün kartına parça tanımlanmamış. Önce Ürünler ekranından parçaları ekleyin.`);
    for (const r of route) plan.push({ part_id: null, part_qty: 1, station_code: r.station_code });
  }
  return db.transaction(() => {
    const wo_no = nextNo(db, 'IE');
    const info = db.prepare(`INSERT INTO work_orders(wo_no,product_id,qty,priority,due_date,status,source,reconciliation_id,notes,created_by,created_at)
                             VALUES (?,?,?,?,?,'PLANLANDI',?,?,?,?,?)`)
      .run(wo_no, product_id, qty, priority, due_date, source, reconciliation_id, notes, user?.id ?? null, now());
    const ins = db.prepare('INSERT INTO work_order_steps(work_order_id,part_id,part_qty,station_code,seq) VALUES (?,?,?,?,?)');
    plan.forEach((s, i) => ins.run(info.lastInsertRowid, s.part_id, s.part_qty, s.station_code, i + 1));
    audit(db, user, 'IS_EMRI_OLUSTUR', 'work_order', wo_no, { sku: product.sku, qty, priority, due_date, source, parts: parts.length });
    return info.lastInsertRowid;
  })();
}

/** İstasyonda tüketilecek malzemeler: parça adımında parça malzemesi, paketlemede ürün kartı paket malzemesi. */
function materialsFor(db, wo, step) {
  if (step.part_id) {
    return db.prepare(`SELECT pm.qty_per_part AS qty_per_unit, m.id AS material_id, m.code, m.name, m.unit, m.stock_qty
      FROM part_materials pm JOIN materials m ON m.id=pm.material_id WHERE pm.part_id=? AND pm.station_code=?`).all(step.part_id, step.station_code);
  }
  return db.prepare(`SELECT b.qty_per_unit, m.id AS material_id, m.code, m.name, m.unit, m.stock_qty
    FROM bom_items b JOIN materials m ON m.id=b.material_id WHERE b.product_id=? AND b.station_code=?`).all(wo.product_id, step.station_code);
}

/** Malzemeyi FIFO lotlardan düşer. Yetersizse işlemi engeller. */
function consumeMaterials(db, user, wo, step, units) {
  if (units <= 0) return [];
  const items = materialsFor(db, wo, step);
  const shortages = [];
  for (const it of items) {
    const need = round(it.qty_per_unit * units);
    if (it.stock_qty + 1e-9 < need) shortages.push(`${it.code} ${it.name}: gerekli ${fmt(need)} ${it.unit}, stokta ${fmt(it.stock_qty)} ${it.unit}`);
  }
  if (shortages.length) throw new AppError('Yetersiz malzeme stoğu — işlem kaydedilmedi:\n' + shortages.join('\n'), 409);
  const lots = db.prepare('SELECT * FROM material_lots WHERE material_id=? AND qty_remaining>0 ORDER BY received_at, id');
  const updLot = db.prepare('UPDATE material_lots SET qty_remaining=? WHERE id=?');
  const mov = db.prepare(`INSERT INTO material_movements(material_id,lot_id,work_order_id,station_code,movement_type,qty,note,user_id,created_at)
                          VALUES (?,?,?,?,'TUKETIM',?,?,?,?)`);
  const ts = now();
  const note = `${wo.wo_no}${step.part_code ? ' / ' + step.part_code : ''} / ${units} adet`;
  return items.map(it => {
    const total = round(it.qty_per_unit * units);
    let need = total;
    for (const lot of lots.all(it.material_id)) {
      if (need <= 1e-9) break;
      const take = round(Math.min(need, lot.qty_remaining));
      updLot.run(round(lot.qty_remaining - take), lot.id);
      mov.run(it.material_id, lot.id, wo.id, step.station_code, -take, note, user?.id ?? null, ts);
      need = round(need - take);
    }
    db.prepare('UPDATE materials SET stock_qty=round(stock_qty-?,4) WHERE id=?').run(total, it.material_id);
    return { code: it.code, qty: total, unit: it.unit };
  });
}

function refreshStatuses(db, woId) {
  const wo = db.prepare('SELECT * FROM work_orders WHERE id=?').get(woId);
  const flow = withFlow(wo, db.prepare('SELECT * FROM work_order_steps WHERE work_order_id=? ORDER BY seq').all(woId));
  const ts = now();
  const chainClosed = new Map();
  const setStatus = (s, closedBefore) => {
    let status;
    if (closedBefore && s.pending === 0) status = 'TAMAMLANDI';
    else if (s.started_at || s.qty_done + s.qty_scrap > 0) status = 'DEVAM';
    else status = 'BEKLIYOR';
    if (status !== s.status) db.prepare('UPDATE work_order_steps SET status=?, finished_at=? WHERE id=?').run(status, status === 'TAMAMLANDI' ? ts : null, s.id);
    return status === 'TAMAMLANDI';
  };
  for (const s of flow.filter(x => !x.is_pack)) {
    const k = chainKey(s);
    const before = s.chain_pos === 0 ? true : chainClosed.get(k);
    chainClosed.set(k, setStatus(s, before));
  }
  const allChains = [...chainClosed.values()].every(Boolean);
  const pack = flow.find(x => x.is_pack);
  const done = pack ? setStatus(pack, allChains) : allChains;
  if (done && wo.status !== 'TAMAMLANDI') db.prepare("UPDATE work_orders SET status='TAMAMLANDI', completed_at=? WHERE id=?").run(ts, woId);
  if (!done && wo.status === 'TAMAMLANDI') db.prepare("UPDATE work_orders SET status='URETIMDE', completed_at=NULL WHERE id=?").run(woId);
}

function assertStationAccess(user, stationCode) {
  if (user.role === 'OPERATOR' && user.station_code !== stationCode) throw new AppError('Bu istasyonda işlem yetkiniz yok.', 403);
  if (user.role === 'DEPO') throw new AppError('Depo rolü istasyon işlemi yapamaz.', 403);
}

function loadStep(db, stepId) {
  const step = db.prepare('SELECT * FROM work_order_steps WHERE id=?').get(stepId);
  if (!step) throw new AppError('İstasyon adımı bulunamadı.', 404);
  const wo = getWo(db, step.work_order_id);
  if (wo.status === 'IPTAL') throw new AppError(`${wo.wo_no} iptal edilmiş, işlem yapılamaz.`);
  if (wo.status === 'TAMAMLANDI') throw new AppError(`${wo.wo_no} zaten tamamlanmış.`);
  const flow = withFlow(wo, stepsOf(db, wo.id));
  return { wo, step: flow.find(x => x.id === step.id), flow };
}

const stepLabel = s => (s.part_code ? `${s.part_code} ${s.part_name}` : 'ürün');

function startStep(db, user, stepId) {
  return db.transaction(() => {
    const { wo, step, flow } = loadStep(db, stepId);
    assertStationAccess(user, step.station_code);
    const st = db.prepare('SELECT * FROM stations WHERE code=?').get(step.station_code);
    if (st.status !== 'AKTIF') throw new AppError(`${st.name} istasyonu "${st.status}" durumunda; önce istasyonu AKTİF yapın.`);
    if (step.pending <= 0) {
      if (step.is_pack) {
        const missing = kitStatus(flow).filter(k => k.ready_sets <= step.qty_done + step.qty_scrap).map(k => `${k.part_code} ${k.part_name} (${k.last_station})`);
        throw new AppError('Paketlenecek hazır set yok. Tamamlanmayı bekleyen parçalar:\n' + missing.join('\n'));
      }
      throw new AppError(step.prev_station ? `${stepLabel(step)}: önceki istasyondan (${step.prev_station}) gelen parça yok.` : 'Bu adımda işlenecek adet kalmadı.');
    }
    if (step.started_at) return { already: true };
    db.prepare("UPDATE work_order_steps SET status='DEVAM', started_at=? WHERE id=?").run(now(), step.id);
    if (wo.status === 'PLANLANDI') db.prepare("UPDATE work_orders SET status='URETIMDE' WHERE id=?").run(wo.id);
    db.prepare(`INSERT INTO station_logs(work_order_id,step_id,station_code,action,qty,note,user_id,created_at) VALUES (?,?,?,'BASLAT',?,?,?,?)`)
      .run(wo.id, step.id, step.station_code, step.pending, step.part_code ? `Parça ${step.part_code}` : null, user.id, now());
    audit(db, user, 'ISTASYON_BASLAT', 'work_order', wo.wo_no, { station: step.station_code, part: step.part_code, pending: step.pending });
    return { ok: true };
  })();
}

/**
 * Tamamlama / fire bildirimi.
 * Paketlemede: { units: [barkodlar], routing: { orders:[{order_no,qty}], stock } }
 */
function completeStep(db, user, stepId, { qty_done = 0, qty_scrap = 0, scrap_reason = null, note = null }) {
  const done = toInt(qty_done || 0, 'Sağlam adet', { min: 0 });
  const scrap = toInt(qty_scrap || 0, 'Fire adedi', { min: 0 });
  if (done + scrap === 0) throw new AppError('Sağlam veya fire adedinden en az biri 0\'dan büyük olmalı.');
  if (scrap > 0 && !scrap_reason) throw new AppError('Fire bildiriminde fire nedeni seçilmelidir.');

  return db.transaction(() => {
    const { wo, step } = loadStep(db, stepId);
    assertStationAccess(user, step.station_code);
    if (!step.started_at) throw new AppError('Önce işi "Başlat" ile başlatmalısınız.');
    if (done + scrap > step.pending) {
      throw new AppError(`Bildirilen toplam (${done + scrap}) ${step.is_pack ? 'paketlemeye hazır set sayısını' : 'istasyonda bekleyen adedi'} (${step.pending}) aşıyor.`);
    }
    const materials = consumeMaterials(db, user, wo, step, done + scrap);
    db.prepare('UPDATE work_order_steps SET qty_done=qty_done+?, qty_scrap=qty_scrap+? WHERE id=?').run(done, scrap, step.id);
    const ts = now();
    const log = db.prepare(`INSERT INTO station_logs(work_order_id,step_id,station_code,action,qty,reason,note,user_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)`);
    const lnote = [step.part_code ? `Parça ${step.part_code}` : null, note].filter(Boolean).join(' — ') || null;
    if (done) log.run(wo.id, step.id, step.station_code, 'TAMAMLA', done, null, lnote, user.id, ts);
    if (scrap) log.run(wo.id, step.id, step.station_code, 'FIRE', scrap, scrap_reason, lnote, user.id, ts);

    let units = [], routing = null;
    if (step.is_pack && done > 0) {
      const ins = db.prepare(`INSERT INTO fg_units(barcode,product_id,work_order_id,status,location_code,packed_at,packed_by,stocked_at,stocked_by)
                              VALUES (?,?,?,'DEPODA','DEPO-GIRIS',?,?,?,?)`);
      const ids = [];
      for (let i = 0; i < done; i++) {
        const bc = nextNo(db, 'MM', 7).replace(/-/g, '');
        ids.push(ins.run(bc, wo.product_id, wo.id, ts, user.id, ts, user.id).lastInsertRowid);
        units.push(bc);
      }
      // Paketleme sonrası yönlendirme: önce açık siparişler, kalan mamul depoya
      routing = orders.allocateNewUnits(db, user, wo.product_id, ids);
    }
    refreshStatuses(db, wo.id);
    audit(db, user, 'ISTASYON_BILDIRIM', 'work_order', wo.wo_no,
      { station: step.station_code, part: step.part_code, done, scrap, scrap_reason, materials, units: units.length, routing });
    return { units, materials, routing };
  })();
}

/** Fire telafisi: parçanın zincirine ek üretim adedi ekler (ilk istasyondan tekrar üretilir). */
function addExtraParts(db, user, woId, partId, qty, reason) {
  qty = toInt(qty, 'Ek parça adedi', { min: 1, max: 100000 });
  reason = must(reason, 'Ek üretim gerekçesi');
  return db.transaction(() => {
    const wo = getWo(db, woId);
    if (['IPTAL', 'TAMAMLANDI'].includes(wo.status)) throw new AppError('Tamamlanmış/iptal iş emrine ek parça eklenemez.');
    const first = db.prepare(`SELECT s.*, pt.code FROM work_order_steps s LEFT JOIN parts pt ON pt.id=s.part_id
                              WHERE work_order_id=? AND part_id IS ? AND station_code<>'PAKETLEME' ORDER BY seq LIMIT 1`).get(woId, partId || null);
    if (!first) throw new AppError('Bu iş emrinde parça bulunamadı.');
    db.prepare('UPDATE work_order_steps SET extra_qty=extra_qty+? WHERE id=?').run(qty, first.id);
    refreshStatuses(db, woId);
    audit(db, user, 'PARCA_EK_URETIM', 'work_order', wo.wo_no, { part: first.code, qty, reason });
  })();
}

function cancelWorkOrder(db, user, woId, reason) {
  return db.transaction(() => {
    const wo = getWo(db, woId);
    if (wo.status === 'TAMAMLANDI' || wo.status === 'IPTAL') throw new AppError('Tamamlanmış/iptal iş emri iptal edilemez.');
    if (!reason) throw new AppError('İptal nedeni zorunludur.');
    db.prepare("UPDATE work_orders SET status='IPTAL', notes=COALESCE(notes||' | ','')||? WHERE id=?").run('İPTAL: ' + reason, woId);
    db.prepare(`INSERT INTO station_logs(work_order_id,station_code,action,qty,note,user_id,created_at) VALUES (?,'-','IPTAL',0,?,?,?)`).run(woId, reason, user.id, now());
    audit(db, user, 'IS_EMRI_IPTAL', 'work_order', wo.wo_no, { reason });
  })();
}

function setStationStatus(db, user, code, status, note) {
  const st = db.prepare('SELECT * FROM stations WHERE code=?').get(code);
  if (!st) throw new AppError('İstasyon bulunamadı.', 404);
  assertStationAccess(user, code);
  if (!['AKTIF', 'ARIZA', 'BAKIM', 'DURDU'].includes(status)) throw new AppError('Geçersiz istasyon durumu.');
  if (status !== 'AKTIF' && !note) throw new AppError('Arıza/Bakım/Durdu bildirimi için açıklama zorunludur.');
  db.transaction(() => {
    db.prepare('UPDATE stations SET status=?, status_note=?, status_changed_at=? WHERE code=?').run(status, note || null, now(), code);
    db.prepare(`INSERT INTO station_logs(station_code,action,qty,reason,note,user_id,created_at) VALUES (?,'DURUM',0,?,?,?,?)`).run(code, status, note || null, user.id, now());
    audit(db, user, 'ISTASYON_DURUM', 'station', code, { from: st.status, to: status, note });
  })();
}

const edgeText = e => (e ? e.split(',').filter(Boolean).map(x => ({ U1: 'Uzun', U2: 'Uzun', K1: 'Kısa', K2: 'Kısa' }[x] || x)).join('+') : '');

/** İstasyon kuyruğu: işlenebilir (bekleyen > 0) ve yaklaşan (önceki istasyonda) parça/paket işleri. */
function stationQueue(db, code) {
  const wos = db.prepare(`SELECT w.*, p.sku, p.name AS product_name, p.color, p.dimensions FROM work_orders w JOIN products p ON p.id=w.product_id
    WHERE w.status IN ('PLANLANDI','URETIMDE') AND EXISTS (SELECT 1 FROM work_order_steps s WHERE s.work_order_id=w.id AND s.station_code=?)
    ORDER BY w.priority, COALESCE(w.due_date,'9999'), w.id`).all(code);
  const ready = [], upcoming = [];
  for (const wo of wos) {
    const flow = withFlow(wo, stepsOf(db, wo.id));
    for (const step of flow.filter(s => s.station_code === code)) {
      const upstream = step.is_pack ? 0 : flow.filter(s => !s.is_pack && chainKey(s) === chainKey(step) && s.chain_pos < step.chain_pos).reduce((a, s) => a + s.pending, 0);
      const item = {
        wo_id: wo.id, wo_no: wo.wo_no, sku: wo.sku, product_name: wo.product_name, color: wo.color, dimensions: wo.dimensions,
        priority: wo.priority, due_date: wo.due_date, wo_qty: wo.qty, step_id: step.id, step_status: step.status, started: !!step.started_at,
        input: step.input, pending: step.pending, done: step.qty_done, scrap: step.qty_scrap, upstream, is_pack: !!step.is_pack,
        part_code: step.part_code, part_name: step.part_name, part_qty: step.part_qty, length_mm: step.length_mm, width_mm: step.width_mm,
        edges: edgeText(step.edges), hole: step.hole, prev_station: step.prev_station, next_station: step.next_station,
        materials: materialsFor(db, wo, step).map(m => ({ code: m.code, name: m.name, unit: m.unit, qty_per_unit: m.qty_per_unit })),
      };
      if (step.is_pack) {
        item.kit = kitStatus(flow);
        item.upstream = wo.qty - step.qty_done - step.qty_scrap - step.pending;
      }
      if (step.pending > 0) ready.push(item);
      else if (item.upstream > 0) upcoming.push(item);
    }
  }
  return { ready, upcoming };
}

/**
 * ÜRÜN BAZLI İSTASYON İŞLERİ (operatör ekranı)
 * Bir iş emrinin bu istasyondaki tüm parça adımları tek kart olarak gösterilir (ör. "KOM_1 × 10").
 * Operatör tamamlanan ÜRÜN (set) adedini girer; sistem her parçaya "set × ürün başına adet" kadar dağıtır.
 * Fire, hangi parçadan kaç adet olduğu seçilerek bildirilir.
 */
function stationJobs(db, code) {
  const { ready, upcoming } = stationQueue(db, code);
  const map = new Map();
  for (const it of [...ready, ...upcoming]) {
    if (it.is_pack) continue;
    if (!map.has(it.wo_id)) {
      map.set(it.wo_id, { wo_id: it.wo_id, wo_no: it.wo_no, sku: it.sku, product_name: it.product_name, color: it.color, dimensions: it.dimensions,
        priority: it.priority, due_date: it.due_date, wo_qty: it.wo_qty, parts: [] });
    }
    map.get(it.wo_id).parts.push({ step_id: it.step_id, part_id: null, part_code: it.part_code, part_name: it.part_name, part_qty: it.part_qty,
      length_mm: it.length_mm, width_mm: it.width_mm, edges: it.edges, hole: it.hole, pending: it.pending, done: it.done, scrap: it.scrap,
      input: it.input, upstream: it.upstream, started: it.started, prev_station: it.prev_station, next_station: it.next_station, materials: it.materials });
  }
  const jobs = [...map.values()].map(j => {
    const active = j.parts.filter(p => p.pending > 0 || p.upstream > 0);
    const sets = active.length ? Math.min(...active.map(p => Math.floor(p.pending / p.part_qty))) : 0;
    const pending = j.parts.reduce((a, p) => a + p.pending, 0);
    const done_sets = Math.min(...j.parts.map(p => Math.floor(p.done / p.part_qty)));
    return { ...j, ready_sets: sets, pending_parts: pending, done_sets, started: j.parts.some(p => p.started),
      upstream_parts: j.parts.reduce((a, p) => a + p.upstream, 0), is_ready: pending > 0 };
  });
  const order = (a, b) => a.priority - b.priority || String(a.due_date || '9999').localeCompare(String(b.due_date || '9999')) || a.wo_id - b.wo_id;
  return { jobs: jobs.filter(j => j.is_ready).sort(order), upcoming_jobs: jobs.filter(j => !j.is_ready).sort(order) };
}

function stepsAtStation(db, woId, code) {
  const wo = getWo(db, woId);
  return { wo, steps: withFlow(wo, stepsOf(db, wo.id)).filter(s => s.station_code === code && !s.is_pack) };
}

/** İş emrinin bu istasyondaki tüm parça işlerini başlatır. */
function startStationJob(db, user, woId, code) {
  return db.transaction(() => {
    assertStationAccess(user, code);
    const { steps } = stepsAtStation(db, woId, code);
    const startable = steps.filter(s => s.pending > 0 && !s.started_at);
    if (!steps.some(s => s.pending > 0)) throw new AppError('Bu istasyonda işlenecek parça henüz gelmedi.');
    for (const s of startable) startStep(db, user, s.id);
    return { started: startable.length };
  })();
}

/**
 * Ürün bazlı tamamlama. lines: [{ step_id, qty_done, qty_scrap, scrap_reason }] (parça adedi).
 * Hepsi tek işlemde; biri hatalıysa hiçbiri kaydedilmez.
 */
function completeStationJob(db, user, woId, code, { lines = [], note = null } = {}) {
  return db.transaction(() => {
    assertStationAccess(user, code);
    const { wo, steps } = stepsAtStation(db, woId, code);
    const byId = new Map(steps.map(s => [s.id, s]));
    let total = 0;
    const result = [];
    for (const l of lines) {
      const s = byId.get(+l.step_id);
      if (!s) throw new AppError('Parça satırı bu iş emrine/istasyona ait değil.');
      const done = toInt(l.qty_done || 0, `${s.part_code || 'Parça'} sağlam adet`, { min: 0 });
      const scrap = toInt(l.qty_scrap || 0, `${s.part_code || 'Parça'} fire adedi`, { min: 0 });
      if (!done && !scrap) continue;
      if (scrap && !l.scrap_reason) throw new AppError(`${s.part_code || 'Parça'} ${s.part_name || ''}: fire nedeni seçilmelidir.`);
      if (!s.started_at) startStep(db, user, s.id);
      completeStep(db, user, s.id, { qty_done: done, qty_scrap: scrap, scrap_reason: l.scrap_reason || null, note: [l.note, note].filter(Boolean).join(' — ') || null });
      total += done + scrap;
      result.push({ part: s.part_code, done, scrap });
    }
    if (!total) throw new AppError('Tamamlanan veya fire bildirilen adet girilmedi.');
    return { wo_no: wo.wo_no, lines: result };
  })();
}

/**
 * Ürün adedi bazında "şu an nerede?" dağılımı. Bir ürün, en geride kalan parçasının
 * bulunduğu aşamada sayılır. Döner: { PLANLANDI, EBATLAMA, BANTLAMA, CNC, PAKETLEME }
 */
function unitStages(db, wo, flow) {
  const stations = db.prepare("SELECT code, seq FROM stations WHERE code<>'PAKETLEME' ORDER BY seq").all();
  const T = wo.qty;
  const pack = flow.find(s => s.is_pack);
  const chains = new Map();
  for (const s of flow) if (!s.is_pack) { if (!chains.has(chainKey(s))) chains.set(chainKey(s), []); chains.get(chainKey(s)).push(s); }
  const started = flow.some(s => s.started_at || s.qty_done + s.qty_scrap > 0);
  const out = { PLANLANDI: 0 };
  let prev = T;
  stations.forEach((st, k) => {
    let passed = Infinity;
    for (const chain of chains.values()) {
      const upto = chain.filter(s => s.station_seq <= st.seq);
      if (!upto.length) continue;
      const last = upto[upto.length - 1];
      passed = Math.min(passed, Math.floor(last.qty_done / last.part_qty));
    }
    const P = Math.min(prev, passed === Infinity ? prev : passed);
    const here = prev - P;
    if (k === 0 && !started) out.PLANLANDI += here; else out[st.code] = (out[st.code] || 0) + here;
    prev = P;
  });
  const D = pack ? pack.qty_done + pack.qty_scrap : 0;
  out.PAKETLEME = Math.max(0, prev - D);
  return out;
}

/** Ürün bazında üretimdeki (henüz paketlenmemiş) adetlerin aşama dağılımı. */
function pipelineByProduct(db, productId) {
  const out = { PLANLANDI: 0, EBATLAMA: 0, BANTLAMA: 0, CNC: 0, PAKETLEME: 0, DEPO_GIRIS_BEKLIYOR: 0 };
  for (const wo of db.prepare("SELECT * FROM work_orders WHERE product_id=? AND status IN ('PLANLANDI','URETIMDE')").all(productId)) {
    for (const [k, v] of Object.entries(unitStages(db, wo, withFlow(wo, stepsOf(db, wo.id))))) out[k] = (out[k] || 0) + v;
  }
  out.DEPO_GIRIS_BEKLIYOR = db.prepare("SELECT COUNT(*) c FROM fg_units WHERE product_id=? AND status='PAKETLENDI'").get(productId).c;
  out.total = Object.values(out).reduce((a, b) => a + b, 0);
  return out;
}

/**
 * HAREKET LİSTESİ — İŞ EMRİ BAZINDA
 * İstasyonda bir iş emri kapatılınca her parça için ayrı kayıt yazılır (parça takibi için).
 * Ekranda ise bunlar iş emri başına TEK satırda toplanır: aynı iş emri + istasyon + işlem + neden +
 * kullanıcı + dakika olan parça kayıtları birleşir, parçalar satırın içinde liste olarak gösterilir.
 * İş emri kapatılırken otomatik yazılan "Başlatıldı" satırları, aynı dakikada "Tamamlandı" varsa gizlenir.
 * Girdi: id'ye göre azalan sıralı station_logs satırları. Çıktı: aynı sırada gruplanmış satırlar.
 */
function groupLogs(logs, limit = Infinity) {
  const groups = new Map();
  const out = [];
  for (const l of logs) {
    const m = /^Parça (\S+)(?: — ([\s\S]*))?$/.exec(l.note || '');
    if (!m || !l.work_order_id) { out.push({ ...l, parts: null }); continue; }
    const minute = String(l.created_at || '').slice(0, 16);
    const key = [l.work_order_id, l.station_code, l.action, l.reason || '', l.user_id ?? '', minute].join('|');
    let g = groups.get(key);
    if (!g) {
      g = { ...l, qty: 0, note: null, parts: [], notes: [], _minute: minute };
      groups.set(key, g); out.push(g);
    }
    const prev = g.parts.find(p => p.part_code === m[1]);
    if (prev) prev.qty += l.qty || 0; else g.parts.push({ part_code: m[1], qty: l.qty || 0 });
    g.qty += l.qty || 0;
    if (m[2] && !g.notes.includes(m[2])) g.notes.push(m[2]);
  }
  const closed = new Set(out.filter(g => g.parts && g.action === 'TAMAMLA').map(g => `${g.work_order_id}|${g.station_code}|${g._minute}`));
  return out
    .filter(g => !(g.parts && g.action === 'BASLAT' && closed.has(`${g.work_order_id}|${g.station_code}|${g._minute}`)))
    .slice(0, limit)
    .map(({ _minute, notes, ...g }) => (g.parts ? { ...g, part_count: g.parts.length, note: notes.join(' — ') || null } : g));
}

const round = n => Math.round(n * 10000) / 10000;
const fmt = n => n.toLocaleString('tr-TR', { maximumFractionDigits: 2 });

module.exports = { stationJobs, startStationJob, completeStationJob, createWorkOrder, startStep, completeStep, cancelWorkOrder, addExtraParts, setStationStatus, stationQueue, pipelineByProduct,
  withFlow, stepsOf, getWo, groupLogs, kitStatus, unitStages, edgeText, SCRAP_REASONS };
