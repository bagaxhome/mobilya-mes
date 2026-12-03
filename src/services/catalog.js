'use strict';
/**
 * ÜRÜN KATALOĞU: parça kartları, ürün reçetesi (parçalar + paket malzemeleri) ve
 * fabrikanın kendi reçete Excel'inin (her sayfa bir ürün) içe aktarımı.
 */
const ExcelJS = require('exceljs');
const { now } = require('../db');
const { audit } = require('../audit');
const { AppError, toInt, toNum, req: must } = require('../errors');
const { norm } = require('./excel');

const PART_STATIONS = ['EBATLAMA', 'BANTLAMA', 'CNC'];
const EDGE_KEYS = ['U1', 'U2', 'K1', 'K2'];
const DEFAULT_BOARD = ['LV-SUNTA-18', 'Sunta 18 mm (reçete genel)', 'LEVHA', 'm2'];
const DEFAULT_BAND = ['BT-PVC-040', 'PVC Kenar Bandı 0,40 mm (reçete genel)', 'BANT', 'mt'];

const r4 = n => Math.round(n * 10000) / 10000;

function ensureMaterial(db, user, [code, name, type, unit]) {
  let m = db.prepare('SELECT * FROM materials WHERE code=?').get(code);
  if (m) return { id: m.id, created: false };
  const id = db.prepare('INSERT INTO materials(code,name,type,unit,min_stock,created_at) VALUES (?,?,?,?,0,?)').run(code, name, type, unit, now()).lastInsertRowid;
  audit(db, user, 'HAMMADDE_TANIM', 'material', code, { name, type, unit, kaynak: 'reçete içe aktarım' });
  return { id, created: true };
}

/** Parça ölçü ve bantlı kenarlarına göre sunta m² ve bant metresi. */
function calcPart(length, width, edges) {
  const L = Number(length) || 0, W = Number(width) || 0;
  const e = new Set(edges);
  const nU = ['U1', 'U2'].filter(k => e.has(k)).length, nK = ['K1', 'K2'].filter(k => e.has(k)).length;
  return { board_m2: L && W ? r4(L * W / 1e6) : 0, band_mt: r4((nU * L + nK * W) / 1000) };
}

/**
 * Parça kartı oluşturur/günceller.
 * p: { id?, code, name, length_mm, width_mm, edges:[U1..K2], hole, notes, route:[...], board_material_id, band_material_id, extra:[{material_id, station_code, qty_per_part}] }
 */
function savePart(db, user, p, { silent = false } = {}) {
  const code = must(p.code, 'Parça kodu').toUpperCase();
  const name = must(p.name, 'Parça adı');
  const L = p.length_mm === '' || p.length_mm == null ? null : toNum(p.length_mm, 'Boy');
  const W = p.width_mm === '' || p.width_mm == null ? null : toNum(p.width_mm, 'En');
  const edges = (p.edges || []).filter(e => EDGE_KEYS.includes(e));
  const route = PART_STATIONS.filter(s => (p.route || []).includes(s));
  if (!route.length) throw new AppError(`${code}: parça rotasında en az bir istasyon olmalıdır.`);
  const existing = p.id ? db.prepare('SELECT * FROM parts WHERE id=?').get(p.id) : db.prepare('SELECT * FROM parts WHERE code=?').get(code);
  if (p.id && !existing) throw new AppError('Parça bulunamadı.', 404);
  if (existing && existing.code.toUpperCase() !== code && db.prepare('SELECT 1 FROM parts WHERE code=? AND id<>?').get(code, existing.id)) throw new AppError(`"${code}" parça kodu başka bir parçada kullanılıyor.`);
  let id;
  if (existing) {
    db.prepare('UPDATE parts SET code=?, name=?, length_mm=?, width_mm=?, edges=?, hole=?, notes=? WHERE id=?')
      .run(code, name, L, W, edges.join(','), p.hole || null, p.notes || null, existing.id);
    id = existing.id;
  } else {
    id = db.prepare('INSERT INTO parts(code,name,length_mm,width_mm,edges,hole,notes,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(code, name, L, W, edges.join(','), p.hole || null, p.notes || null, now()).lastInsertRowid;
  }
  db.prepare('DELETE FROM part_routes WHERE part_id=?').run(id);
  route.forEach((s, i) => db.prepare('INSERT INTO part_routes(part_id,station_code,seq) VALUES (?,?,?)').run(id, s, i + 1));
  db.prepare('DELETE FROM part_materials WHERE part_id=?').run(id);
  const { board_m2, band_mt } = calcPart(L, W, edges);
  const addMat = (mid, st, q) => {
    if (!mid || !(q > 0)) return;
    db.prepare(`INSERT INTO part_materials(part_id,material_id,station_code,qty_per_part) VALUES (?,?,?,?)
                ON CONFLICT(part_id,material_id,station_code) DO UPDATE SET qty_per_part=qty_per_part+excluded.qty_per_part`).run(id, mid, st, q);
  };
  if (route.includes('EBATLAMA')) addMat(p.board_material_id, 'EBATLAMA', board_m2);
  if (route.includes('BANTLAMA')) addMat(p.band_material_id, 'BANTLAMA', band_mt);
  for (const x of p.extra || []) if (x.material_id && route.includes(x.station_code)) addMat(+x.material_id, x.station_code, toNum(x.qty_per_part, 'Malzeme miktarı'));
  if (!silent) audit(db, user, existing ? 'PARCA_GUNCELLE' : 'PARCA_TANIM', 'part', code, { name, L, W, edges, route, board_m2, band_mt });
  return id;
}

function partDetail(db, id) {
  const p = db.prepare('SELECT * FROM parts WHERE id=?').get(id);
  if (!p) throw new AppError('Parça bulunamadı.', 404);
  p.edges = p.edges ? p.edges.split(',') : [];
  p.route = db.prepare('SELECT station_code FROM part_routes WHERE part_id=? ORDER BY seq').all(id).map(r => r.station_code);
  p.materials = db.prepare(`SELECT pm.*, m.code, m.name, m.unit, m.type FROM part_materials pm JOIN materials m ON m.id=pm.material_id WHERE part_id=? ORDER BY pm.station_code`).all(id);
  p.used_in = db.prepare(`SELECT pr.id, pr.sku, pr.name, pp.qty FROM product_parts pp JOIN products pr ON pr.id=pp.product_id WHERE pp.part_id=? ORDER BY pr.sku`).all(id);
  return p;
}

function listParts(db, { q } = {}) {
  return db.prepare(`SELECT p.*, (SELECT GROUP_CONCAT(station_code, ' → ') FROM (SELECT station_code FROM part_routes WHERE part_id=p.id ORDER BY seq)) AS route,
      (SELECT COUNT(*) FROM product_parts pp WHERE pp.part_id=p.id) AS used_count
    FROM parts p WHERE (? IS NULL OR p.code LIKE ? OR p.name LIKE ?) ORDER BY p.code LIMIT 2000`).all(q || null, `%${q}%`, `%${q}%`);
}

/** Ürün reçetesini değiştirir: parçalar (ürün başına adet) + paketleme malzemeleri. Yeni iş emirlerinde geçerli olur. */
function setProductBom(db, user, productId, { parts = [], packaging = [] }, { silent = false } = {}) {
  const product = db.prepare('SELECT * FROM products WHERE id=?').get(productId);
  if (!product) throw new AppError('Ürün bulunamadı.', 404);
  const pmap = new Map();
  parts.forEach((x, i) => {
    if (!x.part_id) return;
    if (!db.prepare('SELECT 1 FROM parts WHERE id=?').get(x.part_id)) throw new AppError(`${i + 1}. parça satırı: parça bulunamadı.`);
    pmap.set(+x.part_id, (pmap.get(+x.part_id) || 0) + toInt(x.qty, `${i + 1}. parça satırı adet`));
  });
  const kmap = new Map();
  packaging.forEach((x, i) => {
    if (!x.material_id) return;
    kmap.set(+x.material_id, (kmap.get(+x.material_id) || 0) + toNum(x.qty_per_unit, `${i + 1}. paket malzemesi miktarı`));
  });
  db.prepare('DELETE FROM product_parts WHERE product_id=?').run(productId);
  for (const [pid, q] of pmap) db.prepare('INSERT INTO product_parts(product_id,part_id,qty) VALUES (?,?,?)').run(productId, pid, q);
  db.prepare("DELETE FROM bom_items WHERE product_id=? AND station_code='PAKETLEME'").run(productId);
  for (const [mid, q] of kmap) if (q > 0) db.prepare("INSERT INTO bom_items(product_id,material_id,station_code,qty_per_unit) VALUES (?,?,'PAKETLEME',?)").run(productId, mid, q);
  if (!silent) audit(db, user, 'URUN_RECETE', 'product', product.sku, { parts: pmap.size, packaging: kmap.size });
}

function productBom(db, productId) {
  return {
    parts: db.prepare(`SELECT pp.qty, pt.*, (SELECT GROUP_CONCAT(station_code, ' → ') FROM (SELECT station_code FROM part_routes WHERE part_id=pt.id ORDER BY seq)) AS route
      FROM product_parts pp JOIN parts pt ON pt.id=pp.part_id WHERE pp.product_id=? ORDER BY pp.id`).all(productId),
    packaging: db.prepare(`SELECT b.material_id, b.qty_per_unit, m.code, m.name, m.unit, m.type FROM bom_items b JOIN materials m ON m.id=b.material_id
      WHERE b.product_id=? AND b.station_code='PAKETLEME' ORDER BY m.type, m.code`).all(productId),
  };
}

// ======================= REÇETE EXCEL İÇE AKTARIM =======================
const cellText = v => {
  if (v == null) return '';
  if (typeof v === 'object') {
    if (v.error) return '';
    if (v.richText) return v.richText.map(t => t.text).join('');
    if ('result' in v) return cellText(v.result);
    if (v.text != null) return String(v.text);
    if (v instanceof Date) return '';
    return '';
  }
  return v;
};
const num = v => { if (typeof v === 'number') return v; const n = Number(String(v ?? '').trim().replace(',', '.')); return String(v ?? '').trim() && Number.isFinite(n) ? n : null; };
const slug = s => norm(s).toUpperCase().slice(0, 34);
const dim = v => { const n = num(v); return n && n > 0 ? n : null; };

/**
 * Reçete çalışma kitabını okur (her sayfa = bir ürün).
 * Sayfa yapısı: 2. satır ürün başlığı; "AÇIKLAMA | PARÇA KODU | BOY | EN | ADET | DELİK | UZUN | UZUN | KISA | KISA" başlıklı parça tablosu;
 * "KOLİ ÖLÇÜSÜ", "PETEK KARTON ÖLÇÜSÜ" blokları ve "ADET | MALZEME İSMİ" hırdavat listesi.
 */
async function parseRecipeWorkbook(buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); } catch { throw new AppError('Reçete dosyası açılamadı. Dosyanın .xlsx biçiminde olduğundan emin olun.'); }
  const products = [], warnings = [];
  for (const ws of wb.worksheets) {
    const sku = ws.name.trim();
    if (/İPTAL|IPTAL/i.test(sku)) { warnings.push(`${sku}: "İPTAL" sayfası atlandı.`); continue; }
    const rows = [];
    ws.eachRow({ includeEmpty: false }, (row, r) => { rows[r] = row.values.slice(1).map(cellText); });
    const hi = rows.findIndex(r => r && r.some(c => norm(c) === 'aciklama'));
    if (hi < 0) { warnings.push(`${sku}: parça tablosu başlığı (AÇIKLAMA) bulunamadı — sayfa atlandı.`); continue; }
    const H = rows[hi].map(c => norm(c));
    const col = k => H.indexOf(k);
    const cI = { name: col('aciklama'), code: col('parcakodu'), boy: col('boy'), en: col('en'), adet: col('adet'), delik: col('delik') };
    const uz = H.map((h, i) => (h === 'uzun' ? i : -1)).filter(i => i >= 0);
    const ks = H.map((h, i) => (h === 'kisa' ? i : -1)).filter(i => i >= 0);
    let title = '';
    for (let r = 1; r < hi; r++) if (rows[r]) { const t = rows[r].find(c => String(c).trim()); if (t) { title = String(t).trim(); break; } }
    const name = !title || norm(title) === norm(sku) ? sku : (norm(title).startsWith(norm(sku)) ? title : `${sku} — ${title}`);
    const parts = [], notes = new Set();
    let r = hi + 1;
    for (; r < rows.length; r++) {
      const v = rows[r]; if (!v) continue;
      const first = norm(v[0]);
      if (first.startsWith('koliolcusu') || first === 'geneltoplam') break;
      const g = i => (i >= 0 ? v[i] : '');
      const pname = String(g(cI.name) ?? '').trim(), pcode = String(g(cI.code) ?? '').trim();
      const qty = num(g(cI.adet)), L = dim(g(cI.boy)), W = dim(g(cI.en));
      const isNote = /PLAKA|TAKIM VER/i.test(pname) && !L && !W;
      if (qty && qty > 0 && Number.isInteger(qty) && (pname || pcode) && !isNote) {
        const edges = [...uz.slice(0, 2).map((i, k) => (String(v[i] ?? '').trim() ? `U${k + 1}` : null)), ...ks.slice(0, 2).map((i, k) => (String(v[i] ?? '').trim() ? `K${k + 1}` : null))].filter(Boolean);
        const hole = cI.delik >= 0 ? String(v[cI.delik] ?? '').trim().toUpperCase() || null : null;
        const clean = pname.replace(/^\d+\s*\(\s*(.+?)\s*\)$/, '$1');   // "1 ( SAĞ YAN )" → "SAĞ YAN"
        const label = clean || (num(pcode) != null ? `PARÇA ${pcode}` : pcode);
        parts.push({ name: label, length_mm: L, width_mm: W, qty, edges, hole: hole && hole.length <= 10 ? hole : null });
        if (!L || !W) warnings.push(`${sku}: "${label}" parçasında ölçü eksik — sunta tüketimi hesaplanmadı.`);
      } else {
        const texts = v.filter(c => typeof c === 'string' && c.trim().length > 3).map(c => c.trim());
        for (const t of texts) if (!/^(AÇIKLAMA|PARÇA KODU)$/i.test(t)) notes.add(t);
      }
    }
    const packaging = [];
    const ki = rows.findIndex(x => x && norm(x[0]) === 'koliolcusu');
    if (ki > 0 && rows[ki + 2]) {
      const [b, e, y] = rows[ki + 2].map(dim);
      if (b && e) packaging.push({ code: `AM-KOLI-${b}X${e}${y ? 'X' + y : ''}`, name: `Koli ${b}x${e}${y ? 'x' + y : ''}`, type: 'AMBALAJ', unit: 'adet', qty: 1 });
    }
    const pk = rows.findIndex(x => x && norm(x[0]) === 'petekkartonolcusu');
    if (pk > 0) for (let i = pk + 2; i < pk + 14 && rows[i] && norm(rows[i][0]) !== 'toplam'; i++) {
      const [b, e] = [dim(rows[i][0]), dim(rows[i][1])]; const a = num(rows[i][2]);
      if (b && e && a > 0) packaging.push({ code: `AM-PETEK-${b}X${e}`, name: `Petek Karton ${b}x${e}`, type: 'AMBALAJ', unit: 'adet', qty: a });
    }
    const hh = rows.findIndex(x => x && norm(x[1]) === 'malzemeismi');
    if (hh > 0) for (let i = hh + 1; i < rows.length; i++) {
      const x = rows[i]; if (!x) continue;
      const q = num(x[0]), n = String(x[1] ?? '').trim();
      if (norm(x[0]) === 'toplam') break;
      if (!n || !(q > 0) || /HIRDAVAT YOK/i.test(n)) continue;
      packaging.push({ code: `HR-${slug(n)}`, name: n, type: 'AKSESUAR', unit: 'adet', qty: q });
    }
    if (!parts.length) warnings.push(`${sku}: parça satırı bulunamadı — ürün kartı parçasız oluşturuldu, parçaları elle ekleyin.`);
    products.push({ sku, name, category: sku.split(/[_ ]/)[0], parts, packaging, notes: [...notes].slice(0, 10).join(' | ') || null });
  }
  if (!products.length) throw new AppError('Dosyada içe aktarılabilir ürün sayfası bulunamadı.', 422);
  return { products, warnings };
}

/** Okunan reçeteyi veritabanına yazar (ürün varsa reçetesi güncellenir). Hepsi tek işlemde. */
async function importRecipes(db, user, buffer, { board_material_id, band_material_id } = {}) {
  const { products, warnings } = await parseRecipeWorkbook(buffer);
  return db.transaction(() => {
    const stats = { products_created: 0, products_updated: 0, parts: 0, materials_created: 0 };
    const board = board_material_id ? { id: +board_material_id } : ensureMaterial(db, user, DEFAULT_BOARD);
    const band = band_material_id ? { id: +band_material_id } : ensureMaterial(db, user, DEFAULT_BAND);
    stats.materials_created += (board.created ? 1 : 0) + (band.created ? 1 : 0);
    for (const pr of products) {
      let prod = db.prepare('SELECT * FROM products WHERE sku=?').get(pr.sku);
      const pkgCount = Math.max(1, pr.packaging.filter(x => x.code.startsWith('AM-KOLI')).length);
      if (prod) {
        db.prepare('UPDATE products SET name=?, category=?, notes=?, package_count=? WHERE id=?').run(pr.name, pr.category, pr.notes, pkgCount, prod.id);
        stats.products_updated++;
      } else {
        const id = db.prepare('INSERT INTO products(sku,name,model,category,package_count,notes,created_at) VALUES (?,?,?,?,?,?,?)')
          .run(pr.sku, pr.name, pr.sku, pr.category, pkgCount, pr.notes, now()).lastInsertRowid;
        prod = { id }; stats.products_created++;
      }
      const partRows = pr.parts.map((p, i) => {
        const route = ['EBATLAMA', ...(p.edges.length ? ['BANTLAMA'] : []), ...(['VAR', 'CNC'].includes(p.hole) ? ['CNC'] : [])];
        const pid = savePart(db, user, { code: `${pr.sku}-${String(i + 1).padStart(2, '0')}`, name: p.name, length_mm: p.length_mm, width_mm: p.width_mm,
          edges: p.edges, hole: p.hole, route, board_material_id: board.id, band_material_id: band.id }, { silent: true });
        stats.parts++;
        return { part_id: pid, qty: p.qty };
      });
      const pack = pr.packaging.map(k => {
        const m = ensureMaterial(db, user, [k.code, k.name, k.type, k.unit]);
        if (m.created) stats.materials_created++;
        return { material_id: m.id, qty_per_unit: k.qty };
      });
      setProductBom(db, user, prod.id, { parts: partRows, packaging: pack }, { silent: true });
    }
    audit(db, user, 'RECETE_ICE_AKTAR', 'product', null, { ...stats, sheets: products.length, warnings: warnings.length });
    return { ...stats, sheets: products.length, warnings };
  })();
}

module.exports = { savePart, partDetail, listParts, setProductBom, productBom, parseRecipeWorkbook, importRecipes, calcPart, ensureMaterial, PART_STATIONS, EDGE_KEYS };
