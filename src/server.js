'use strict';
/**
 * Mobilya MES — HTTP sunucusu ve REST API.
 * Çalıştırma: npm start  (PORT, DB_FILE, FABRIKA_ADI ortam değişkenleri)
 */
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { openDb, now } = require('./db');
const { audit, verifyChain } = require('./audit');
const { hashPassword, checkPassword } = require('./auth');
const { AppError, toInt, toNum, req: must } = require('./errors');
const prod = require('./services/production');
const wh = require('./services/warehouse');
const rc = require('./services/reconcile');
const rp = require('./services/reports');
const rq = require('./services/requests');
const cat = require('./services/catalog');
const ord = require('./services/orders');
const per = require('./services/personnel');

const ROLES = { YONETICI: 'Yönetici', PLANLAMA: 'Üretim Planlama', OPERATOR: 'İstasyon Operatörü', DEPO: 'Depo & Sevkiyat' };

function createApp(db, { factory = process.env.FABRIKA_ADI || '[FABRİKA ADI]' } = {}) {
  const app = express();
  app.disable('x-powered-by');
  // nginx / cPanel (Passenger) gibi aynı makinedeki ters vekilin ilettiği gerçek IP'yi kullan
  // Render gibi bulut barındırmada TRUST_PROXY=1 verilir: önündeki yük dengeleyicinin ilettiği IP kullanılır
  const tp = process.env.TRUST_PROXY;
  app.set('trust proxy', tp ? (/^\d+$/.test(tp) ? Number(tp) : tp) : 'loopback');
  app.use(express.json({ limit: '2mb' }));
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
    next();
  });
  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.get('/vendor/JsBarcode.all.min.js', (req, res) => res.sendFile(require.resolve('jsbarcode/dist/JsBarcode.all.min.js')));

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
  const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // ---------------- KİMLİK DOĞRULAMA ----------------
  const attempts = new Map();
  app.post('/api/auth/login', (req, res) => {
    const username = String(req.body.username || '').trim();
    const key = `${req.ip}|${username.toLowerCase()}`;
    const a = attempts.get(key) || { n: 0, until: 0 };
    if (a.until > Date.now()) throw new AppError('Çok fazla hatalı deneme. 5 dakika sonra tekrar deneyin.', 429);
    const u = db.prepare('SELECT * FROM users WHERE username=? AND active=1').get(username);
    if (!u || !checkPassword(String(req.body.password || ''), u.password_hash)) {
      a.n++; if (a.n >= 5) { a.until = Date.now() + 5 * 60e3; a.n = 0; }
      attempts.set(key, a);
      throw new AppError('Kullanıcı adı veya şifre hatalı.', 401);
    }
    attempts.delete(key);
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
    db.prepare('INSERT INTO sessions(token,user_id,expires_at) VALUES (?,?,?)').run(token, u.id, new Date(Date.now() + 12 * 3600e3).toISOString());
    audit(db, u, 'GIRIS', 'user', u.username, { ip: req.ip });
    res.json({ token, user: publicUser(u) });
  });

  app.use('/api', (req, res, next) => {
    const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const s = token && db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>? AND u.active=1`).get(token, now());
    if (!s) return next(new AppError('Oturum süresi doldu, lütfen tekrar giriş yapın.', 401));
    req.user = s; req.token = token;
    next();
  });
  const allow = (...roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : next(new AppError('Bu işlem için yetkiniz yok.', 403)));
  const MGMT = ['YONETICI', 'PLANLAMA'];

  app.post('/api/auth/logout', (req, res) => { db.prepare('DELETE FROM sessions WHERE token=?').run(req.token); res.json({ ok: true }); });
  app.get('/api/me', (req, res) => res.json(publicUser(req.user)));
  app.post('/api/me/password', (req, res) => {
    if (!checkPassword(String(req.body.old_password || ''), req.user.password_hash)) throw new AppError('Mevcut şifre hatalı.');
    const pw = String(req.body.new_password || '');
    if (pw.length < 6) throw new AppError('Yeni şifre en az 6 karakter olmalıdır.');
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(pw), req.user.id);
    audit(db, req.user, 'SIFRE_DEGISTIR', 'user', req.user.username, {});
    res.json({ ok: true });
  });

  app.get('/api/meta', (req, res) => res.json({
    factory, roles: ROLES, scrap_reasons: prod.SCRAP_REASONS, attendance_statuses: per.ATT_STATUSES,
    departments: db.prepare('SELECT * FROM departments WHERE active=1 ORDER BY seq, name').all(), stage_labels: rc.STAGE_LABELS,
    stations: db.prepare('SELECT * FROM stations ORDER BY seq').all(),
    locations: db.prepare('SELECT * FROM locations WHERE active=1 ORDER BY code').all(),
    carriers: db.prepare("SELECT DISTINCT carrier FROM shipments WHERE carrier<>'' ORDER BY carrier").all().map(r => r.carrier)
      .concat(['Yurtiçi Kargo', 'Aras Kargo', 'MNG Kargo', 'Sürat Kargo', 'PTT Kargo', 'Horoz Lojistik', 'Kendi Aracımız'])
      .filter((v, i, a) => a.indexOf(v) === i),
    customers: db.prepare('SELECT DISTINCT customer_name FROM shipments ORDER BY customer_name LIMIT 500').all().map(r => r.customer_name),
  }));

  // ---------------- KULLANICILAR ----------------
  app.get('/api/users', allow('YONETICI'), (req, res) => res.json(db.prepare('SELECT * FROM users ORDER BY role, username').all().map(publicUser)));
  app.post('/api/users', allow('YONETICI'), (req, res) => {
    const b = req.body;
    const username = must(b.username, 'Kullanıcı adı'); const full_name = must(b.full_name, 'Ad soyad');
    if (!ROLES[b.role]) throw new AppError('Geçersiz rol.');
    if (b.role === 'OPERATOR' && !b.station_code) throw new AppError('Operatör için istasyon seçilmelidir.');
    if (String(b.password || '').length < 6) throw new AppError('Şifre en az 6 karakter olmalıdır.');
    if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) throw new AppError('Bu kullanıcı adı zaten kayıtlı.');
    const r = db.prepare('INSERT INTO users(username,full_name,role,station_code,password_hash,created_at) VALUES (?,?,?,?,?,?)')
      .run(username, full_name, b.role, b.role === 'OPERATOR' ? b.station_code : null, hashPassword(b.password), now());
    audit(db, req.user, 'KULLANICI_OLUSTUR', 'user', username, { role: b.role, station: b.station_code });
    res.json({ id: r.lastInsertRowid });
  });
  app.put('/api/users/:id', allow('YONETICI'), (req, res) => {
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
    if (!u) throw new AppError('Kullanıcı bulunamadı.', 404);
    const b = req.body;
    if (u.id === req.user.id && b.active === false) throw new AppError('Kendi hesabınızı pasif yapamazsınız.');
    if (b.password) {
      if (String(b.password).length < 6) throw new AppError('Şifre en az 6 karakter olmalıdır.');
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(b.password), u.id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
    }
    if (typeof b.active === 'boolean') {
      db.prepare('UPDATE users SET active=? WHERE id=?').run(b.active ? 1 : 0, u.id);
      if (!b.active) db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
    }
    audit(db, req.user, 'KULLANICI_GUNCELLE', 'user', u.username, { active: b.active, password_reset: !!b.password });
    res.json({ ok: true });
  });

  // ---------------- PERSONEL / MAKİNE / DEVAMSIZLIK ----------------
  app.get('/api/departments', (req, res) => res.json(per.listDepartments(db)));
  app.post('/api/departments', allow('YONETICI'), (req, res) => res.json({ code: per.createDepartment(db, req.user, req.body) }));
  // Makine listesi herkese açık: istasyon ekranında "makine başında kim var" gösterilir
  app.get('/api/machines', (req, res) => res.json(per.listMachines(db, { ...req.query, all: req.query.all === '1' && MGMT.includes(req.user.role) })));
  app.post('/api/machines', allow(...MGMT), (req, res) => res.json({ id: per.saveMachine(db, req.user, req.body) }));
  app.put('/api/machines/:id', allow(...MGMT), (req, res) => res.json({ id: per.saveMachine(db, req.user, req.body, +req.params.id) }));
  app.get('/api/personnel', allow(...MGMT), (req, res) => res.json(per.listPersonnel(db, req.query)));
  app.get('/api/personnel/:id/attendance', allow(...MGMT), (req, res) => res.json(per.personnelHistory(db, +req.params.id, req.query)));
  app.post('/api/personnel', allow(...MGMT), (req, res) => res.json({ id: per.savePersonnel(db, req.user, req.body) }));
  app.put('/api/personnel/:id', allow(...MGMT), (req, res) => res.json({ id: per.savePersonnel(db, req.user, req.body, +req.params.id) }));
  app.get('/api/attendance', allow(...MGMT), (req, res) => res.json(per.dailyAttendance(db, req.query)));
  app.post('/api/attendance', allow(...MGMT), (req, res) => res.json({ count: per.saveAttendance(db, req.user, req.body) }));
  app.get('/api/attendance/summary', allow(...MGMT), (req, res) => res.json(per.attendanceSummary(db, req.query)));

  // ---------------- PANEL ----------------
  app.get('/api/dashboard', allow(...MGMT, 'DEPO'), (req, res) => res.json({ ...rp.dashboard(db), pending_requests: rq.pendingCount(db) }));

  // ---------------- İŞ EMRİ TALEPLERİ ----------------
  app.get('/api/requests', (req, res) => res.json(rq.listRequests(db, req.user, req.query)));
  app.get('/api/requests/pending-count', (req, res) => res.json({ count: ['YONETICI', 'PLANLAMA'].includes(req.user.role) ? rq.pendingCount(db) : 0 }));
  app.post('/api/requests', allow('OPERATOR', 'DEPO', 'PLANLAMA'), (req, res) => res.json({ id: rq.createRequest(db, req.user, req.body) }));
  app.post('/api/requests/:id/approve', allow('YONETICI'), (req, res) => res.json(rq.approveRequest(db, req.user, +req.params.id, req.body)));
  app.post('/api/requests/:id/reject', allow('YONETICI'), (req, res) => { rq.rejectRequest(db, req.user, +req.params.id, req.body.reason); res.json({ ok: true }); });
  app.post('/api/requests/:id/cancel', (req, res) => { rq.cancelRequest(db, req.user, +req.params.id); res.json({ ok: true }); });

  // ---------------- HAMMADDE ----------------
  app.get('/api/materials', (req, res) => res.json(db.prepare(`SELECT m.*, (SELECT COUNT(*) FROM material_lots l WHERE l.material_id=m.id AND l.qty_remaining>0) AS open_lots
                                                              FROM materials m ORDER BY type, code`).all()));
  app.post('/api/materials', allow(...MGMT), (req, res) => {
    const b = req.body;
    const code = must(b.code, 'Malzeme kodu').toUpperCase();
    if (!['LEVHA', 'BANT', 'AKSESUAR', 'AMBALAJ'].includes(b.type)) throw new AppError('Geçersiz malzeme tipi.');
    if (db.prepare('SELECT 1 FROM materials WHERE code=?').get(code)) throw new AppError('Bu malzeme kodu zaten kayıtlı.');
    const r = db.prepare('INSERT INTO materials(code,name,type,unit,color,thickness,min_stock,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(code, must(b.name, 'Malzeme adı'), b.type, must(b.unit, 'Birim'), b.color || null, b.thickness || null, toNum(b.min_stock || 0, 'Minimum stok'), now());
    audit(db, req.user, 'HAMMADDE_TANIM', 'material', code, b);
    res.json({ id: r.lastInsertRowid });
  });
  app.post('/api/materials/:id/receive', allow(...MGMT, 'DEPO'), (req, res) => res.json({ id: wh.receiveMaterial(db, req.user, { ...req.body, material_id: +req.params.id }) }));
  app.post('/api/materials/:id/adjust', allow(...MGMT, 'DEPO'), (req, res) => { wh.adjustMaterial(db, req.user, { ...req.body, material_id: +req.params.id }); res.json({ ok: true }); });
  app.get('/api/materials/:id/history', (req, res) => res.json({
    lots: db.prepare('SELECT l.*, u.full_name FROM material_lots l LEFT JOIN users u ON u.id=l.received_by WHERE material_id=? ORDER BY received_at DESC').all(req.params.id),
    movements: db.prepare(`SELECT mv.*, l.lot_no, w.wo_no, u.full_name FROM material_movements mv LEFT JOIN material_lots l ON l.id=mv.lot_id
      LEFT JOIN work_orders w ON w.id=mv.work_order_id LEFT JOIN users u ON u.id=mv.user_id WHERE mv.material_id=? ORDER BY mv.id DESC LIMIT 300`).all(req.params.id),
  }));

  // ---------------- PARÇA KARTLARI ----------------
  app.get('/api/parts', (req, res) => res.json(cat.listParts(db, req.query)));
  app.get('/api/parts/:id', (req, res) => res.json(cat.partDetail(db, req.params.id)));
  app.post('/api/parts', allow(...MGMT), (req, res) => res.json({ id: db.transaction(() => cat.savePart(db, req.user, { ...req.body, id: undefined }))() }));
  app.put('/api/parts/:id', allow(...MGMT), (req, res) => res.json({ id: db.transaction(() => cat.savePart(db, req.user, { ...req.body, id: +req.params.id }))() }));

  // ---------------- ÜRÜN KARTLARI / REÇETE ----------------
  /** Ürünün istasyon rotası: parçaların rotalarının birleşimi + Paketleme (eski tip ürünlerde ürün rotası). */
  const routeSql = `COALESCE(
      (SELECT GROUP_CONCAT(code, ' → ') FROM (SELECT DISTINCT st.code, st.seq FROM product_parts pp JOIN part_routes r ON r.part_id=pp.part_id
         JOIN stations st ON st.code=r.station_code WHERE pp.product_id=p.id ORDER BY st.seq)) || ' → PAKETLEME',
      (SELECT GROUP_CONCAT(station_code, ' → ') FROM (SELECT station_code FROM product_routes WHERE product_id=p.id ORDER BY seq)), '')`;
  const productFull = id => {
    const p = db.prepare(`SELECT p.*, ${routeSql} AS route FROM products p WHERE p.id=?`).get(id);
    if (!p) throw new AppError('Ürün bulunamadı.', 404);
    Object.assign(p, cat.productBom(db, id));
    p.legacy_bom = db.prepare(`SELECT b.*, m.code, m.name, m.unit FROM bom_items b JOIN materials m ON m.id=b.material_id
                               WHERE product_id=? AND b.station_code<>'PAKETLEME' ORDER BY b.station_code`).all(id);
    p.stock = wh.freeStock(db, id);
    p.pipeline = prod.pipelineByProduct(db, id);
    p.order_need = ord.openNeedByProduct(db, id);
    return p;
  };
  app.get('/api/products', (req, res) => res.json(db.prepare(`SELECT p.*, ${routeSql} AS route,
      (SELECT COUNT(*) FROM product_parts WHERE product_id=p.id) AS part_count,
      (SELECT COALESCE(SUM(qty),0) FROM product_parts WHERE product_id=p.id) AS part_total
    FROM products p ORDER BY p.active DESC, p.category, p.sku`).all()));
  app.get('/api/products/:id', (req, res) => res.json(productFull(req.params.id)));
  const productFields = (b, p = {}) => ({
    name: must(b.name ?? p.name, 'Ürün adı'), model: (b.model ?? p.model) || b.sku || p.sku, category: must(b.category ?? p.category, 'Kategori'),
    color: (b.color ?? p.color) || null, variant: (b.variant ?? p.variant) || null, dimensions: (b.dimensions ?? p.dimensions) || null,
    package_count: toInt((b.package_count ?? p.package_count) || 1, 'Koli sayısı'), barcode: (b.barcode ?? p.barcode) || null, notes: (b.notes ?? p.notes) || null,
  });
  app.post('/api/products', allow(...MGMT), (req, res) => {
    const b = req.body;
    const sku = must(b.sku, 'Ürün kodu').toUpperCase();
    if (db.prepare('SELECT 1 FROM products WHERE sku=?').get(sku)) throw new AppError('Bu ürün kodu zaten kayıtlı.');
    if (b.barcode && db.prepare('SELECT 1 FROM products WHERE barcode=?').get(b.barcode)) throw new AppError('Bu barkod başka bir üründe kayıtlı.');
    const f = productFields({ ...b, sku });
    const id = db.transaction(() => {
      const pid = db.prepare(`INSERT INTO products(sku,name,model,category,color,variant,dimensions,package_count,barcode,notes,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(sku, f.name, f.model, f.category, f.color, f.variant, f.dimensions, f.package_count, f.barcode, f.notes, now()).lastInsertRowid;
      cat.setProductBom(db, req.user, pid, { parts: b.parts || [], packaging: b.packaging || [] }, { silent: true });
      audit(db, req.user, 'URUN_TANIM', 'product', sku, { name: f.name, parts: (b.parts || []).length, packaging: (b.packaging || []).length });
      return pid;
    })();
    res.json({ id });
  });
  app.put('/api/products/:id', allow(...MGMT), (req, res) => {
    const p = db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id);
    if (!p) throw new AppError('Ürün bulunamadı.', 404);
    const b = req.body;
    if (b.barcode && db.prepare('SELECT 1 FROM products WHERE barcode=? AND id<>?').get(b.barcode, p.id)) throw new AppError('Bu barkod başka bir üründe kayıtlı.');
    db.transaction(() => {
      const f = productFields(b, p);
      db.prepare('UPDATE products SET name=?, model=?, category=?, color=?, variant=?, dimensions=?, package_count=?, barcode=?, notes=?, active=? WHERE id=?')
        .run(f.name, f.model, f.category, f.color, f.variant, f.dimensions, f.package_count, f.barcode, f.notes, typeof b.active === 'boolean' ? (b.active ? 1 : 0) : p.active, p.id);
      if (b.parts || b.packaging) cat.setProductBom(db, req.user, p.id, { parts: b.parts || [], packaging: b.packaging || [] });
      audit(db, req.user, 'URUN_GUNCELLE', 'product', p.sku, { ...b, parts: b.parts?.length, packaging: b.packaging?.length });
    })();
    res.json({ ok: true });
  });
  app.post('/api/products/import-recipes', allow(...MGMT), (req, res, next) => upload.single('file')(req, res, err => {
    if (err) return next(new AppError(err.code === 'LIMIT_FILE_SIZE' ? 'Dosya 10 MB sınırını aşıyor.' : 'Dosya yüklenemedi: ' + err.message));
    if (!req.file) return next(new AppError('Lütfen reçete Excel dosyasını seçin.'));
    if (!/\.xlsx$/i.test(Buffer.from(req.file.originalname, 'latin1').toString('utf8'))) return next(new AppError('Reçete dosyası .xlsx biçiminde olmalıdır.'));
    cat.importRecipes(db, req.user, req.file.buffer, req.body).then(r => res.json(r)).catch(next);
  }));

  // ---------------- İŞ EMİRLERİ ----------------
  const STAGE_NAMES = { PLANLANDI: 'Planlandı', EBATLAMA: 'Ebatlama', BANTLAMA: 'Bantlama', CNC: 'CNC', PAKETLEME: 'Paketleme' };
  app.get('/api/work-orders', (req, res) => {
    const { status, q } = req.query;
    const rows = db.prepare(`SELECT w.*, p.sku, p.name AS product_name, p.color FROM work_orders w JOIN products p ON p.id=w.product_id
      WHERE (? IS NULL OR w.status=?) AND (? IS NULL OR w.wo_no LIKE ? OR p.sku LIKE ? OR p.name LIKE ?)
      ORDER BY CASE w.status WHEN 'URETIMDE' THEN 0 WHEN 'PLANLANDI' THEN 1 WHEN 'TAMAMLANDI' THEN 2 ELSE 3 END, w.priority, COALESCE(w.due_date,'9999'), w.id DESC LIMIT 500`)
      .all(status || null, status || null, q || null, `%${q}%`, `%${q}%`, `%${q}%`);
    res.json(rows.map(w => {
      const flow = prod.withFlow(w, prod.stepsOf(db, w.id));
      const pack = flow.find(s => s.is_pack) || flow[flow.length - 1];
      const stages = ['IPTAL', 'TAMAMLANDI'].includes(w.status) ? {} : prod.unitStages(db, w, flow);
      const at = Object.entries(stages).filter(([, v]) => v > 0).map(([k, v]) => `${STAGE_NAMES[k] || k}: ${v}`).join(', ');
      return { ...w, stages, part_count: new Set(flow.filter(s => !s.is_pack).map(s => s.part_id ?? 0)).size,
        location_text: at || (w.status === 'TAMAMLANDI' ? 'Tamamlandı' : '-'), good: pack?.qty_done || 0,
        scrap: flow.filter(s => s.is_pack).reduce((a, s) => a + s.qty_scrap, 0), part_scrap: flow.filter(s => !s.is_pack).reduce((a, s) => a + s.qty_scrap, 0) };
    }));
  });
  app.get('/api/work-orders/:id', (req, res) => {
    const wo = prod.getWo(db, req.params.id);
    wo.steps = prod.withFlow(wo, prod.stepsOf(db, wo.id));
    wo.kit = prod.kitStatus(wo.steps);
    wo.stages = prod.unitStages(db, wo, wo.steps);
    wo.logs = prod.groupLogs(db.prepare(`SELECT l.*, u.full_name FROM station_logs l LEFT JOIN users u ON u.id=l.user_id WHERE work_order_id=? ORDER BY l.id DESC`).all(wo.id));
    wo.units = db.prepare(`SELECT u.barcode, u.status, u.location_code, u.packed_at, u.shipped_at, o.order_no, o.customer_name FROM fg_units u
      LEFT JOIN order_lines l ON l.id=u.order_line_id LEFT JOIN orders o ON o.id=l.order_id WHERE u.work_order_id=? ORDER BY u.id`).all(wo.id);
    wo.materials = db.prepare(`SELECT m.code, m.name, m.unit, mv.station_code, -SUM(mv.qty) qty FROM material_movements mv JOIN materials m ON m.id=mv.material_id
      WHERE work_order_id=? GROUP BY m.id, mv.station_code ORDER BY mv.station_code`).all(wo.id);
    res.json(wo);
  });
  app.post('/api/work-orders', allow(...MGMT), (req, res) => res.json({ id: prod.createWorkOrder(db, req.user, req.body) }));
  app.post('/api/work-orders/:id/cancel', allow(...MGMT), (req, res) => { prod.cancelWorkOrder(db, req.user, +req.params.id, req.body.reason); res.json({ ok: true }); });
  app.post('/api/work-orders/:id/extra-parts', allow(...MGMT), (req, res) => {
    prod.addExtraParts(db, req.user, +req.params.id, req.body.part_id ? +req.body.part_id : null, req.body.qty, req.body.reason); res.json({ ok: true });
  });

  // ---------------- SİPARİŞLER ----------------
  const ORD = ['YONETICI', 'PLANLAMA', 'DEPO'];
  app.get('/api/orders', allow(...ORD), (req, res) => res.json(ord.listOrders(db, req.query)));
  app.get('/api/orders/:id', allow(...ORD), (req, res) => res.json(ord.orderDetail(db, req.params.id)));
  app.post('/api/orders', allow(...ORD), (req, res) => res.json({ id: ord.createOrder(db, req.user, req.body.header || {}, req.body.lines) }));
  app.post('/api/orders/:id/allocate', allow(...ORD), (req, res) => res.json({ count: db.transaction(() => ord.allocateFromStock(db, req.user, +req.params.id))() }));
  app.post('/api/orders/:id/ship', allow('YONETICI', 'DEPO'), (req, res) => res.json({ shipment_id: ord.shipOrder(db, req.user, +req.params.id, req.body) }));
  app.post('/api/orders/:id/cancel', allow(...ORD), (req, res) => { ord.cancelOrder(db, req.user, +req.params.id, req.body.reason); res.json({ ok: true }); });

  // ---------------- İSTASYONLAR ----------------
  const stationGuard = (req, res, next) => {
    if (req.user.role === 'OPERATOR' && req.user.station_code !== req.params.code) return next(new AppError('Yalnızca kendi istasyonunuzu görüntüleyebilirsiniz.', 403));
    next();
  };
  app.get('/api/stations/:code/queue', stationGuard, (req, res) => {
    const st = db.prepare('SELECT * FROM stations WHERE code=?').get(req.params.code);
    if (!st) throw new AppError('İstasyon bulunamadı.', 404);
    const t0 = rp.todayStartIso();
    const today = db.prepare(`SELECT action, SUM(qty) q FROM station_logs WHERE station_code=? AND created_at>=? GROUP BY action`).all(st.code, t0);
    const logs = db.prepare(`SELECT l.*, w.wo_no, p.sku, u.full_name FROM station_logs l LEFT JOIN work_orders w ON w.id=l.work_order_id
      LEFT JOIN products p ON p.id=w.product_id LEFT JOIN users u ON u.id=l.user_id WHERE l.station_code=? ORDER BY l.id DESC LIMIT 400`).all(st.code);
    res.json({ station: st, ...prod.stationQueue(db, st.code), ...prod.stationJobs(db, st.code), logs: prod.groupLogs(logs, 25),
      today: { done: today.find(t => t.action === 'TAMAMLA')?.q || 0, scrap: today.find(t => t.action === 'FIRE')?.q || 0 } });
  });
  app.post('/api/stations/:code/status', stationGuard, (req, res) => { prod.setStationStatus(db, req.user, req.params.code, req.body.status, req.body.note); res.json({ ok: true }); });
  app.post('/api/work-orders/:id/station/:code/start', stationGuard, (req, res) => res.json(prod.startStationJob(db, req.user, +req.params.id, req.params.code)));
  app.post('/api/work-orders/:id/station/:code/complete', stationGuard, (req, res) => res.json(prod.completeStationJob(db, req.user, +req.params.id, req.params.code, req.body)));
  app.post('/api/steps/:id/start', (req, res) => res.json(prod.startStep(db, req.user, +req.params.id)));
  app.post('/api/steps/:id/complete', (req, res) => res.json(prod.completeStep(db, req.user, +req.params.id, req.body)));

  // ---------------- MAMUL DEPO ----------------
  app.get('/api/stock', (req, res) => res.json(wh.stockSummary(db, req.query)));
  app.get('/api/units', (req, res) => {
    const { status, q, product_id } = req.query;
    res.json(db.prepare(`SELECT u.*, p.sku, p.name, p.package_count, w.wo_no, s.ship_no, s.customer_name FROM fg_units u
      JOIN products p ON p.id=u.product_id LEFT JOIN work_orders w ON w.id=u.work_order_id LEFT JOIN shipments s ON s.id=u.shipment_id
      WHERE (? IS NULL OR u.status=?) AND (? IS NULL OR u.product_id=?) AND (? IS NULL OR u.barcode LIKE ? OR p.sku LIKE ? OR u.location_code LIKE ?)
      ORDER BY u.id DESC LIMIT 1000`).all(status || null, status || null, product_id || null, product_id || null, q || null, `%${q}%`, `%${q}%`, `%${q}%`));
  });
  app.post('/api/stock-in', allow('YONETICI', 'DEPO', 'PLANLAMA'), (req, res) => res.json({ count: wh.stockIn(db, req.user, req.body) }));
  app.post('/api/units/move', allow('YONETICI', 'DEPO'), (req, res) => { wh.moveLocation(db, req.user, req.body); res.json({ ok: true }); });
  app.post('/api/locations', allow('YONETICI', 'DEPO'), (req, res) => {
    const code = must(req.body.code, 'Adres kodu').toUpperCase();
    if (db.prepare('SELECT 1 FROM locations WHERE code=?').get(code)) throw new AppError('Bu adres zaten tanımlı.');
    db.prepare('INSERT INTO locations(code,zone,description) VALUES (?,?,?)').run(code, must(req.body.zone, 'Bölge'), req.body.description || null);
    audit(db, req.user, 'DEPO_ADRES_TANIM', 'location', code, req.body);
    res.json({ ok: true });
  });
  app.get('/api/labels', (req, res) => {
    const list = String(req.query.barcodes || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 500);
    const woId = req.query.wo;
    const rows = woId
      ? db.prepare('SELECT u.barcode, u.packed_at, p.sku, p.name, p.color, p.dimensions, p.package_count, w.wo_no FROM fg_units u JOIN products p ON p.id=u.product_id LEFT JOIN work_orders w ON w.id=u.work_order_id WHERE u.work_order_id=? ORDER BY u.id').all(woId)
      : list.map(b => db.prepare('SELECT u.barcode, u.packed_at, p.sku, p.name, p.color, p.dimensions, p.package_count, w.wo_no FROM fg_units u JOIN products p ON p.id=u.product_id LEFT JOIN work_orders w ON w.id=u.work_order_id WHERE u.barcode=?').get(b)).filter(Boolean);
    res.json({ factory, units: rows });
  });

  // ---------------- SEVKİYAT ----------------
  app.get('/api/shipments', (req, res) => {
    const { status, from, to, q } = req.query;
    res.json(db.prepare(`SELECT s.*, (SELECT SUM(qty) FROM shipment_lines WHERE shipment_id=s.id) total_qty,
      (SELECT GROUP_CONCAT(p.sku||' x'||l.qty, ', ') FROM shipment_lines l JOIN products p ON p.id=l.product_id WHERE l.shipment_id=s.id) items,
      u.full_name AS shipped_by_name FROM shipments s LEFT JOIN users u ON u.id=s.shipped_by
      WHERE (? IS NULL OR s.status=?) AND (? IS NULL OR COALESCE(s.shipped_at,s.created_at)>=?) AND (? IS NULL OR COALESCE(s.shipped_at,s.created_at)<?)
        AND (? IS NULL OR s.ship_no LIKE ? OR s.customer_name LIKE ? OR s.order_no LIKE ? OR s.waybill_no LIKE ? OR s.carrier LIKE ? OR s.tracking_no LIKE ?
             OR EXISTS (SELECT 1 FROM shipment_lines l JOIN products p ON p.id=l.product_id WHERE l.shipment_id=s.id AND p.sku LIKE ?)
             OR EXISTS (SELECT 1 FROM fg_units u WHERE u.shipment_id=s.id AND u.barcode=?))
      ORDER BY s.id DESC LIMIT 500`).all(status || null, status || null, from || null, from || null, to || null, to || null,
      q || null, ...Array(7).fill(`%${q}%`), q || ''));
  });
  app.get('/api/shipments/:id', (req, res) => res.json(wh.shipmentDetail(db, req.params.id)));
  app.post('/api/shipments', allow('YONETICI', 'DEPO', 'PLANLAMA'), (req, res) => {
    const { header, lines, confirm_now, barcodes } = req.body;
    const id = db.transaction(() => {
      const sid = wh.createShipment(db, req.user, header || {}, lines);
      if (confirm_now) wh.confirmShipment(db, req.user, sid, { barcodes: barcodes || [] });
      return sid;
    })();
    res.json({ id });
  });
  app.post('/api/shipments/:id/confirm', allow('YONETICI', 'DEPO'), (req, res) => res.json(wh.confirmShipment(db, req.user, +req.params.id, req.body)));
  app.post('/api/shipments/:id/cancel', allow('YONETICI', 'DEPO', 'PLANLAMA'), (req, res) => { wh.cancelShipment(db, req.user, +req.params.id, req.body.reason); res.json({ ok: true }); });

  // ---------------- MUTABAKAT ----------------
  const REC = ['YONETICI', 'PLANLAMA', 'DEPO'];
  app.post('/api/reconciliations', allow(...REC), (req, res, next) => upload.single('file')(req, res, err => {
    if (err) return next(new AppError(err.code === 'LIMIT_FILE_SIZE' ? 'Dosya 10 MB sınırını aşıyor.' : 'Dosya yüklenemedi: ' + err.message));
    if (!req.file) return next(new AppError('Lütfen bir Excel/CSV dosyası seçin.'));
    const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    rc.runReconciliation(db, req.user, { buffer: req.file.buffer, fileName: name, targetDate: req.body.target_date })
      .then(id => res.json({ id })).catch(next);
  }));
  app.get('/api/reconciliations', allow(...REC), (req, res) => res.json(db.prepare(`SELECT r.*, u.full_name AS uploaded_by_name FROM reconciliations r
    LEFT JOIN users u ON u.id=r.uploaded_by ORDER BY r.id DESC LIMIT 200`).all()));
  app.get('/api/reconciliations/:id', allow(...REC), (req, res) => res.json(rc.getReconciliation(db, req.params.id)));
  app.post('/api/reconciliations/:id/shipments', allow(...REC), (req, res) => res.json({ ids: rc.createShipmentsFromRec(db, req.user, +req.params.id, req.body) }));
  app.post('/api/reconciliations/:id/orders', allow(...REC), (req, res) => res.json({ ids: rc.createOrdersFromRec(db, req.user, +req.params.id) }));
  app.post('/api/reconciliations/:id/work-orders', allow(...MGMT), (req, res) => res.json({ ids: rc.createWorkOrdersFromRec(db, req.user, +req.params.id, req.body) }));

  const sendXlsx = (res, buf, name) => {
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` });
    res.send(Buffer.from(buf));
  };
  app.get('/api/reconciliations/:id/export.xlsx', allow(...REC), wrap(async (req, res) => {
    const rec = rc.getReconciliation(db, req.params.id);
    sendXlsx(res, await rp.reconciliationXlsx(rec, factory), `Mutabakat_${rec.rec_no}.xlsx`);
  }));
  app.get('/api/reconciliations/:id/priority.xlsx', allow(...REC), wrap(async (req, res) => {
    const rec = rc.getReconciliation(db, req.params.id);
    sendXlsx(res, await rp.priorityXlsx(rec, factory), `Uretim_Oncelik_${rec.rec_no}.xlsx`);
  }));
  app.get('/api/reconciliations/:id/export.pdf', allow(...REC), (req, res) => {
    const rec = rc.getReconciliation(db, req.params.id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`Mutabakat_${rec.rec_no}.pdf`)}` });
    rp.reconciliationPdf(rec, factory).pipe(res);
  });
  app.get('/api/templates/sevk-listesi.xlsx', wrap(async (req, res) => sendXlsx(res, await rp.templateXlsx(db), 'Gunluk_Sevk_Listesi_Sablon.xlsx')));
  app.get('/api/export/shipments.xlsx', wrap(async (req, res) => sendXlsx(res, await rp.shipmentsXlsx(db, req.query, factory), 'Sevkiyat_Gecmisi.xlsx')));
  app.get('/api/export/stock.xlsx', wrap(async (req, res) => sendXlsx(res, await rp.stockXlsx(db, factory), 'Mamul_Stok.xlsx')));

  // ---------------- DENETİM İZİ ----------------
  app.get('/api/audit', allow('YONETICI', 'PLANLAMA'), (req, res) => {
    const { q, action, from, to } = req.query;
    const limit = Math.min(+req.query.limit || 200, 1000);
    res.json(db.prepare(`SELECT * FROM audit_log WHERE (? IS NULL OR action=?) AND (? IS NULL OR ts>=?) AND (? IS NULL OR ts<?)
      AND (? IS NULL OR username LIKE ? OR entity_id LIKE ? OR details LIKE ?) ORDER BY id DESC LIMIT ?`)
      .all(action || null, action || null, from || null, from || null, to || null, to || null, q || null, `%${q}%`, `%${q}%`, `%${q}%`, limit));
  });
  app.get('/api/audit/verify', allow('YONETICI'), (req, res) => res.json(verifyChain(db)));
  app.get('/api/audit/actions', allow('YONETICI', 'PLANLAMA'), (req, res) => res.json(db.prepare('SELECT DISTINCT action FROM audit_log ORDER BY action').all().map(r => r.action)));

  // ---------------- HATA YÖNETİMİ ----------------
  app.use('/api', (req, res) => res.status(404).json({ error: 'İstenen kaynak bulunamadı.' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof AppError) return res.status(err.status).json({ error: err.message, details: err.details });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Geçersiz istek gövdesi (JSON).' });
    if (String(err?.message).includes('UNIQUE constraint')) return res.status(409).json({ error: 'Kayıt zaten mevcut (benzersizlik ihlali).' });
    console.error(err);
    res.status(500).json({ error: 'Beklenmeyen bir sunucu hatası oluştu. Lütfen sistem yöneticisine bildirin.' });
  });
  return app;
}

function publicUser(u) {
  return { id: u.id, username: u.username, full_name: u.full_name, role: u.role, role_name: ROLES[u.role], station_code: u.station_code, active: !!u.active, created_at: u.created_at };
}

/** Sunucuyu başlatır. PORT ortam değişkeni (cPanel/Passenger, pm2 vb.) desteklenir. */
function start() {
  const db = openDb();
  if (!db.prepare('SELECT COUNT(*) c FROM users').get().c) {
    require('./seed').seedEmpty(db);
    console.log(process.env.ADMIN_PASSWORD
      ? 'Yeni (boş) veritabanı oluşturuldu. Giriş: admin / (ADMIN_PASSWORD ortam değişkenindeki şifre).'
      : 'Yeni (boş) veritabanı oluşturuldu. Giriş: admin / admin123 — ilk girişte şifreyi değiştirin. Örnek veri için: npm run seed');
  }
  const port = process.env.PORT || 3000;
  return createApp(db).listen(port, () => console.log(`Mobilya MES çalışıyor: port ${port}`));
}

if (require.main === module) start();

module.exports = { createApp, hashPassword, start };
