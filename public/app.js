'use strict';
/* Mobilya MES — tek sayfa web arayüzü (bağımlılıksız). Tüm metinler Türkçe, tarih DD.MM.YYYY HH:mm. */

// ============ ORTAK ============
const S = { token: localStorage.getItem('mes_token'), user: JSON.parse(localStorage.getItem('mes_user') || 'null'), meta: null, timer: null };
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TZ = 'Europe/Istanbul';
function fmtDT(iso) {
  if (!iso) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('tr-TR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(new Date(iso)).map(x => [x.type, x.value]));
  return `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}`;
}
const fmtD = ymd => (ymd ? ymd.slice(0, 10).split('-').reverse().join('.') : '');
const fmtN = n => Number(n || 0).toLocaleString('tr-TR', { maximumFractionDigits: 2 });
const todayYmd = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const dayStartIso = ymd => new Date(`${ymd}T00:00:00+03:00`).toISOString();
const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

const LBL = {
  wo: { PLANLANDI: ['Planlandı', ''], URETIMDE: ['Üretimde', 'b-pri'], TAMAMLANDI: ['Tamamlandı', 'b-ok'], IPTAL: ['İptal', 'b-bad'] },
  step: { BEKLIYOR: ['Bekliyor', ''], DEVAM: ['Devam', 'b-pri'], TAMAMLANDI: ['Tamamlandı', 'b-ok'] },
  unit: { PAKETLENDI: ['Paketlendi', 'b-warn'], DEPODA: ['Depoda', 'b-ok'], SIPARISE_AYRILDI: ['Siparişe ayrıldı', 'b-warn'], SEVK_EDILDI: ['Sevk edildi', 'b-pri'] },
  ship: { EMIR: ['Sevk Emri', 'b-warn'], CIKIS_YAPILDI: ['Çıkış Yapıldı', 'b-ok'], IPTAL: ['İptal', 'b-bad'] },
  rec: { HAZIR: ['Depoda Hazır', 'b-ok'], KISMI: ['Kısmi Stok', 'b-warn'], YOK: ['Depoda Yok', 'b-bad'], TANIMSIZ: ['Tanımsız Ürün', ''] },
  station: { AKTIF: ['Aktif', 'b-ok'], ARIZA: ['Arıza', 'b-bad'], BAKIM: ['Bakım', 'b-warn'], DURDU: ['Durdu', ''] },
  log: { BASLAT: ['Başlatıldı', 'b-pri'], TAMAMLA: ['Tamamlandı', 'b-ok'], FIRE: ['Fire', 'b-bad'], DURUM: ['Durum', 'b-warn'], IPTAL: ['İptal', 'b-bad'] },
  mov: { GIRIS: ['Giriş', 'b-ok'], TUKETIM: ['Tüketim', 'b-pri'], SAYIM_DUZELTME: ['Sayım', 'b-warn'] },
};
const PRIO = { 1: ['Acil', 'b-bad'], 2: ['Yüksek', 'b-warn'], 3: ['Normal', ''], 4: ['Düşük', ''] };
const badge = (group, v) => { const [t, c] = (LBL[group] || {})[v] || [v, '']; return `<span class="badge ${c}">${esc(t)}</span>`; };
const prio = p => `<span class="badge ${PRIO[p][1]}">${PRIO[p][0]}</span>`;
const stName = code => S.meta?.stations.find(s => s.code === code)?.name || code;

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`; el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), type === 'bad' ? 9000 : 4000);
}

async function api(method, url, body, { raw = false } = {}) {
  const opt = { method, headers: { Authorization: `Bearer ${S.token}` } };
  if (body instanceof FormData) opt.body = body;
  else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let res;
  try { res = await fetch(url, opt); } catch { throw new Error('Sunucuya ulaşılamıyor. Ağ bağlantısını kontrol edin.'); }
  if (res.status === 401 && !url.includes('/auth/login')) { logout(true); throw new Error('Oturum süresi doldu.'); }
  if (!res.ok) {
    let msg = `Hata (${res.status})`;
    try { msg = (await res.json()).error || msg; } catch { /* yoksay */ }
    throw new Error(msg);
  }
  if (raw) return res;
  return res.json();
}
const GET = url => api('GET', url);
const POST = (url, b = {}) => api('POST', url, b);

async function download(url, fallbackName) {
  try {
    const res = await api('GET', url, undefined, { raw: true });
    const cd = res.headers.get('content-disposition') || '';
    const m = cd.match(/filename\*=UTF-8''([^;]+)/);
    const name = m ? decodeURIComponent(m[1]) : fallbackName;
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) { toast(e.message, 'bad'); }
}

/** Buton tıklamalarında çift gönderimi engeller ve hatayı gösterir. */
async function act(btn, fn, okMsg) {
  if (btn) btn.disabled = true;
  try { const r = await fn(); if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg, 'ok'); return r; }
  catch (e) { toast(e.message, 'bad'); throw e; }
  finally { if (btn) btn.disabled = false; }
}

function modal(title, bodyHtml, { wide = false, buttons = [] } = {}) {
  const root = document.createElement('div');
  root.className = 'modal-bg';
  root.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog"><header><h3>${esc(title)}</h3><button class="link" data-x aria-label="Kapat">✕</button></header>
    <div class="body">${bodyHtml}</div>${buttons.length ? `<footer>${buttons.map((b, i) => `<button data-b="${i}" class="${b.cls || ''}">${esc(b.text)}</button>`).join('')}</footer>` : ''}</div>`;
  const close = () => { root.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  root.addEventListener('click', e => { if (e.target === root || e.target.closest('[data-x]')) close(); });
  buttons.forEach((b, i) => root.querySelector(`[data-b="${i}"]`).addEventListener('click', async ev => {
    if (!b.onClick) return close();
    try { const r = await act(ev.currentTarget, () => b.onClick(root)); if (r !== false) close(); } catch { /* mesaj gösterildi */ }
  }));
  $('#modalRoot').appendChild(root);
  setTimeout(() => root.querySelector('input:not([type=hidden]),select,textarea')?.focus(), 30);
  return { root, close };
}
const formData = root => Object.fromEntries($$('[name]', root).map(el => [el.name, el.type === 'checkbox' ? el.checked : el.value]));
const confirmBox = (title, text, okText = 'Onayla', cls = 'pri') => new Promise(resolve => {
  modal(title, `<p class="pre">${esc(text)}</p>`, { buttons: [{ text: 'Vazgeç', onClick: () => resolve(false) }, { text: okText, cls, onClick: () => resolve(true) }] });
});

// ============ YÖNLENDİRME ============
const ROUTES = [
  { sec: 'Yönetim' },
  { path: 'panel', title: 'Üretim Takip Paneli', icon: '📊', roles: ['YONETICI', 'PLANLAMA', 'DEPO'], render: pagePanel },
  { path: 'is-emirleri', title: 'İş Emirleri', icon: '🗂', roles: ['YONETICI', 'PLANLAMA'], render: pageWorkOrders },
  { path: 'talepler', title: 'İş Emri Talepleri', icon: '📝', roles: ['YONETICI', 'PLANLAMA', 'OPERATOR', 'DEPO'], render: pageRequests, badge: true },
  { path: 'urunler', title: 'Ürün Kartları', icon: '🪑', roles: ['YONETICI', 'PLANLAMA'], render: pageProducts },
  { path: 'parcalar', title: 'Parça Kartları', icon: '🧩', roles: ['YONETICI', 'PLANLAMA'], render: pageParts },
  { sec: 'İstasyonlar' },
  ...['EBATLAMA', 'BANTLAMA', 'CNC', 'PAKETLEME'].map(c => ({ path: `istasyon/${c}`, title: { EBATLAMA: 'Ebatlama', BANTLAMA: 'Kenar Bantlama', CNC: 'Lazer / CNC Delik', PAKETLEME: 'Paketleme' }[c],
    icon: { EBATLAMA: '🪚', BANTLAMA: '🎞', CNC: '🔩', PAKETLEME: '📦' }[c], roles: ['YONETICI', 'PLANLAMA', 'OPERATOR'], station: c, render: () => pageStation(c) })),
  { sec: 'Depo & Sevkiyat' },
  { path: 'hammadde', title: 'Hammadde Stoğu', icon: '🧱', roles: ['YONETICI', 'PLANLAMA', 'DEPO'], render: pageMaterials },
  { path: 'depo', title: 'Mamul Depo', icon: '🏬', roles: ['YONETICI', 'PLANLAMA', 'DEPO'], render: pageWarehouse },
  { path: 'siparisler', title: 'Siparişler', icon: '🧾', roles: ['YONETICI', 'PLANLAMA', 'DEPO'], render: pageOrders },
  { path: 'sevkiyat', title: 'Kargo / Sevkiyat', icon: '🚚', roles: ['YONETICI', 'PLANLAMA', 'DEPO'], render: pageShipments },
  { path: 'mutabakat', title: 'Günlük Excel Mutabakatı', icon: '📑', roles: ['YONETICI', 'PLANLAMA', 'DEPO'], render: pageReconcile },
  { sec: 'Personel' },
  { path: 'personel', title: 'Personel Listesi', icon: '🧑‍🔧', roles: ['YONETICI', 'PLANLAMA'], render: pagePersonnel },
  { path: 'makineler', title: 'Makine Başındakiler', icon: '🏭', roles: ['YONETICI', 'PLANLAMA'], render: pageMachines },
  { path: 'devamsizlik', title: 'Devamsızlık Takibi', icon: '📅', roles: ['YONETICI', 'PLANLAMA'], render: pageAttendance },
  { sec: 'Sistem' },
  { path: 'denetim', title: 'Denetim İzi', icon: '🛡', roles: ['YONETICI', 'PLANLAMA'], render: pageAudit },
  { path: 'kullanicilar', title: 'Kullanıcılar', icon: '👥', roles: ['YONETICI'], render: pageUsers },
];
const canSee = r => r.roles.includes(S.user.role) && (!r.station || S.user.role !== 'OPERATOR' || S.user.station_code === r.station);

function homePath() {
  if (S.user.role === 'OPERATOR') return `istasyon/${S.user.station_code}`;
  return 'panel';
}

async function router() {
  clearInterval(S.timer);
  $('#modalRoot').innerHTML = '';
  if (!S.token || !S.user) return pageLogin();
  if (!S.meta) {
    try { S.meta = await GET('/api/meta'); } catch (e) { return; }
  }
  $('#sidebar').hidden = false; $('#topbar').hidden = false;
  $('#factoryName').textContent = S.meta.factory;
  document.title = `${S.meta.factory} — MES`;
  const hash = location.hash.replace(/^#\/?/, '');
  const [path, query] = hash.split('?');
  const visible = ROUTES.filter(r => r.path && canSee(r));
  const route = visible.find(r => r.path === path);
  if (!route) { location.hash = '#/' + homePath(); return; }
  // menü
  let lastSec = null;
  const items = [];
  for (const r of ROUTES) {
    if (r.sec) { lastSec = r.sec; continue; }
    if (!canSee(r)) continue;
    if (lastSec) { items.push(`<div class="sec">${lastSec}</div>`); lastSec = null; }
    items.push(`<a href="#/${r.path}" class="${r === route ? 'active' : ''}"><span>${r.icon}</span>${esc(r.title)}${r.badge ? '<span class="badge b-bad" data-req-badge hidden style="margin-left:auto"></span>' : ''}</a>`);
  }
  $('#nav').innerHTML = items.join('');
  refreshRequestBadge();
  $('#me').innerHTML = `<b>${esc(S.user.full_name)}</b>${esc(S.user.role_name)}${S.user.station_code ? ' — ' + esc(stName(S.user.station_code)) : ''}
    <button id="pwBtn">Şifre Değiştir</button><button id="logoutBtn">Çıkış Yap</button>`;
  $('#logoutBtn').onclick = () => logout();
  $('#pwBtn').onclick = changePassword;
  $('#pageTitle').textContent = route.title;
  $('#sidebar').classList.remove('open');
  const view = $('#view');
  view.innerHTML = '<p class="muted">Yükleniyor…</p>';
  try { await route.render(view, new URLSearchParams(query || '')); }
  catch (e) { view.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; }
}

/** Yönetici/Planlama menüsünde onay bekleyen talep sayısı. */
async function refreshRequestBadge() {
  if (!['YONETICI', 'PLANLAMA'].includes(S.user?.role)) return;
  try {
    const { count } = await GET('/api/requests/pending-count');
    const b = $('[data-req-badge]');
    if (b) { b.textContent = count; b.hidden = !count; }
  } catch { /* yoksay */ }
}
setInterval(refreshRequestBadge, 60000);

function logout(silent) {
  if (!silent && S.token) fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${S.token}` } }).catch(() => {});
  localStorage.removeItem('mes_token'); localStorage.removeItem('mes_user');
  S.token = null; S.user = null; S.meta = null;
  location.hash = '#/giris';
  router();
}

function changePassword() {
  modal('Şifre Değiştir', `<div class="form"><label>Mevcut şifre<input type="password" name="old_password"></label>
    <label>Yeni şifre (en az 6 karakter)<input type="password" name="new_password"></label></div>`,
  { buttons: [{ text: 'Vazgeç' }, { text: 'Kaydet', cls: 'pri', onClick: async r => { await POST('/api/me/password', formData(r)); toast('Şifre değiştirildi.', 'ok'); } }] });
}

// ============ GİRİŞ ============
function pageLogin() {
  $('#sidebar').hidden = true; $('#topbar').hidden = true;
  $('#view').innerHTML = `<div class="login"><div class="card">
    <h2>▦ Üretim Yürütme Sistemi</h2><p class="muted">Ebatlama → Bantlama → CNC → Paketleme → Depo → Sevkiyat</p>
    <form id="lf" class="grid"><label>Kullanıcı adı<input name="username" autocomplete="username" required></label>
    <label>Şifre<input name="password" type="password" autocomplete="current-password" required></label>
    <button class="pri big" type="submit">Giriş Yap</button></form>
    <div class="demo-users muted" ${['localhost', '127.0.0.1'].includes(location.hostname) ? '' : 'hidden'}>Örnek kullanıcılar (ilk kurulum):<br>
      ${[['admin', 'admin123', 'Yönetici'], ['planlama', 'planlama123', 'Planlama'], ['ebatlama', 'ebat123', 'Ebatlama Op.'], ['bantlama', 'bant123', 'Bantlama Op.'],
        ['cnc', 'cnc123', 'CNC Op.'], ['paketleme', 'paket123', 'Paketleme Op.'], ['depo', 'depo123', 'Depo & Sevkiyat']]
        .map(([u, p, t]) => `<button type="button" data-u="${u}" data-p="${p}">${t}</button>`).join('')}
    </div></div></div>`;
  $$('.demo-users button').forEach(b => b.onclick = () => { $('[name=username]').value = b.dataset.u; $('[name=password]').value = b.dataset.p; });
  $('#lf').onsubmit = async e => {
    e.preventDefault();
    const btn = $('#lf button[type=submit]');
    const r = await act(btn, () => POST('/api/auth/login', formData($('#lf'))));
    S.token = r.token; S.user = r.user;
    localStorage.setItem('mes_token', r.token); localStorage.setItem('mes_user', JSON.stringify(r.user));
    location.hash = '#/' + homePath();
    router();
  };
}

// ============ PANEL ============
async function pagePanel(view) {
  const load = async () => {
    const d = await GET('/api/dashboard');
    const k = d.kpi;
    const maxT = Math.max(1, ...d.trend.flatMap(t => [t.packed, t.shipped]));
    view.innerHTML = `
    <div class="kpis">
      ${kpi('Açık iş emri', k.open_wo)}${kpi('Üretimdeki adet (WIP)', k.wip_units)}${kpi('Bugün ebatlanan', k.cut_today)}
      ${kpi('Bugün paketlenen', k.packed_today, 'ok')}${kpi('Bugün depoya giren', k.stocked_today, 'ok')}${kpi('Bugün sevk edilen', `${k.shipped_today}`, 'ok', `${k.shipments_today} sevkiyat`)}
      ${kpi('Bugünkü fire', k.scrap_today, k.scrap_today ? 'bad' : '')}${kpi('Depodaki mamul', k.fg_on_hand)}
      ${kpi('Depo girişi bekleyen', k.awaiting_stock_in, k.awaiting_stock_in ? 'warn' : '')}${kpi('Açık sevk emri', k.open_shipments, k.open_shipments ? 'warn' : '')}
      ${kpi('Termini geçmiş iş emri', k.overdue_wo, k.overdue_wo ? 'bad' : '')}
      <a href="#/siparisler" style="color:inherit">${kpi('Açık sipariş', k.open_orders, k.open_orders ? 'warn' : '', `${k.order_outstanding} adet üretimden bekliyor`)}</a>
      ${kpi('Siparişe ayrılmış (sevke hazır)', k.reserved_units, 'ok')}${kpi('Bugün paketlenip siparişe giden', k.packed_to_orders_today, 'ok')}
      <a href="#/talepler" style="color:inherit">${kpi('Onay bekleyen iş emri talebi', d.pending_requests, d.pending_requests ? 'warn' : '')}</a>
    </div>
    <div class="grid g2">
      <div class="card"><h3>İstasyon Yükü & Darboğaz</h3>
        <table><thead><tr><th>İstasyon</th><th>Durum</th><th class="num">Bekleyen (parça/set)</th><th class="num">İş emri</th><th>Yük / Vardiya kap.</th><th class="num">Bugün</th><th class="num">Fire</th></tr></thead><tbody>
        ${d.stations.map(s => `<tr><td><a href="#/istasyon/${s.code}">${esc(s.name)}</a>${d.bottleneck && d.bottleneck.code === s.code && s.pending ? ' <span class="badge b-bad">DARBOĞAZ</span>' : ''}</td>
          <td>${badge('station', s.status)}${s.status_note ? `<div class="small muted">${esc(s.status_note)}</div>` : ''}</td>
          <td class="num">${s.pending}</td><td class="num">${s.jobs}</td>
          <td style="min-width:130px"><div class="bar ${s.load_ratio > 1 ? 'bad' : s.load_ratio > .7 ? 'warn' : ''}"><i style="width:${Math.min(100, s.load_ratio * 100)}%"></i></div>
          <span class="small muted">%${Math.round(s.load_ratio * 100)} (${s.capacity_per_shift}/vardiya)</span></td>
          <td class="num">${s.done_today}</td><td class="num">${s.scrap_today}</td></tr>`).join('')}
        </tbody></table></div>
      <div class="card"><h3>Son 7 Gün — Paketlenen / Sevk Edilen</h3>
        <div class="legend"><span><i></i>Paketlenen</span><span><i class="s"></i>Sevk edilen</span></div>
        <div class="chart">${d.trend.map(t => `<div class="col"><div class="bars"><i title="Paketlenen ${t.packed}" style="height:${t.packed / maxT * 100}%"></i>
          <i class="s" title="Sevk ${t.shipped}" style="height:${t.shipped / maxT * 100}%"></i></div><span class="small muted">${t.day}</span></div>`).join('')}</div>
      </div>
    </div>
    <div class="grid g2">
      <div class="card"><h3>Kritik Eksikler ${d.lastRec ? `<span class="muted small">— son mutabakat <a href="#/mutabakat?id=${d.lastRec.id}">${esc(d.lastRec.rec_no)}</a> (${fmtD(d.lastRec.target_date)})</span>` : ''}</h3>
        ${d.criticalShortages.length ? `<table><thead><tr><th>Ürün Kodu</th><th>Ürün</th><th class="num">Eksik</th><th class="num">İş emri olmayan</th></tr></thead><tbody>
          ${d.criticalShortages.map(c => `<tr><td class="mono">${esc(c.sku)}</td><td>${esc(c.name || 'Tanımsız ürün')}</td><td class="num">${c.missing}</td>
          <td class="num">${c.uncovered ? `<span class="badge b-bad">${c.uncovered}</span>` : 0}</td></tr>`).join('')}</tbody></table>`
          : '<p class="muted">Son mutabakatta eksik yok veya henüz mutabakat yapılmadı.</p>'}
      </div>
      <div class="card"><h3>Kritik Hammadde (minimum stok altı)</h3>
        ${d.lowMaterials.length ? `<table><thead><tr><th>Kod</th><th>Malzeme</th><th class="num">Stok</th><th class="num">Min.</th></tr></thead><tbody>
          ${d.lowMaterials.map(m => `<tr><td class="mono">${esc(m.code)}</td><td>${esc(m.name)}</td><td class="num"><span class="badge b-bad">${fmtN(m.stock_qty)} ${esc(m.unit)}</span></td><td class="num">${fmtN(m.min_stock)}</td></tr>`).join('')}</tbody></table>`
          : '<p class="muted">Tüm hammaddeler minimum seviyenin üzerinde.</p>'}
      </div>
    </div>
    <div class="card"><h3>Son İstasyon Hareketleri</h3>${logTable(d.recentLogs)}</div>`;
  };
  await load();
  S.timer = setInterval(() => { if (!$('#modalRoot').children.length) load().catch(() => {}); }, 30000);
}
const kpi = (l, v, cls = '', sub = '') => `<div class="kpi ${cls}"><div class="v">${esc(v)}</div><div class="l">${esc(l)}${sub ? ` · ${esc(sub)}` : ''}</div></div>`;
/** Hareket tablosu. Sunucu parça kayıtlarını iş emri başına tek satırda toplar; parçalar satırın içinde açılır liste olarak görünür. */
const logPartsCell = l => {
  const extra = [l.reason, l.note].filter(Boolean).map(esc).join(' — ');
  if (!l.parts) return extra;
  return `<details><summary><b>${l.part_count} parça çeşidi</b>${extra ? ` — ${extra}` : ''}</summary>
    <div class="small">${l.parts.map(p => `${esc(p.part_code)}: <b>${p.qty}</b>`).join('<br>')}</div></details>`;
};
const logTable = logs => `<div class="table-wrap"><table><thead><tr><th>Zaman</th><th>İstasyon</th><th>İş Emri</th><th>İşlem</th><th class="num">Adet</th><th>Parçalar / Neden / Not</th><th>Kullanıcı</th></tr></thead><tbody>
  ${logs.map(l => `<tr><td class="nowrap">${fmtDT(l.created_at)}</td><td>${esc(stName(l.station_code))}</td><td class="mono">${esc(l.wo_no || '-')}${l.sku ? `<div class="small muted">${esc(l.sku)}</div>` : ''}</td><td>${badge('log', l.action)}</td>
  <td class="num">${l.qty || ''}${l.parts ? '<div class="small muted">parça</div>' : ''}</td><td>${logPartsCell(l)}</td><td>${esc(l.full_name || '')}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">Kayıt yok</td></tr>'}</tbody></table></div>`;

// ============ İŞ EMRİ TALEPLERİ ============
const REQ_ST = { ONAY_BEKLIYOR: ['Onay bekliyor', 'b-warn'], ONAYLANDI: ['Onaylandı', 'b-ok'], REDDEDILDI: ['Reddedildi', 'b-bad'], IPTAL: ['Geri çekildi', ''] };
const reqBadge = s => `<span class="badge ${REQ_ST[s][1]}">${REQ_ST[s][0]}</span>`;
const deptName = d => S.meta.stations.find(s => s.code === d)?.name || ({ DEPO: 'Depo & Sevkiyat', PLANLAMA: 'Planlama', YONETICI: 'Yönetim' }[d] || d);

async function pageRequests(view) {
  const isMgr = S.user.role === 'YONETICI';
  const canCreate = ['OPERATOR', 'DEPO', 'PLANLAMA'].includes(S.user.role);
  const seeAll = ['YONETICI', 'PLANLAMA'].includes(S.user.role);
  view.innerHTML = `<div class="card"><div class="row">
    <select id="st"><option value="">Tüm talepler</option>${Object.entries(REQ_ST).map(([k, [t]]) => `<option value="${k}" ${isMgr && k === 'ONAY_BEKLIYOR' ? 'selected' : ''}>${t}</option>`).join('')}</select>
    <span class="muted small">${isMgr ? 'Onayladığınız talepler iş emrine dönüşür ve istasyon ekranlarında görünür.' : seeAll ? 'Talepleri yalnızca Yönetici onaylayabilir.' : 'Talebiniz yönetici onayından sonra iş emri olarak istasyonlara düşer.'}</span>
    <span class="spacer"></span>${canCreate ? '<button class="pri" id="nr">+ Yeni İş Emri Talebi</button>' : ''}</div></div>
    <div class="card"><div class="table-wrap" id="rl"></div></div>`;
  const load = async () => {
    const rows = await GET(`/api/requests?status=${$('#st').value}`);
    $('#rl').innerHTML = `<table><thead><tr><th>Talep No</th><th>Tarih</th>${seeAll ? '<th>Talep Eden</th>' : ''}<th>Bölüm</th><th>Ürün</th><th class="num">Adet</th><th>Öncelik</th><th>Termin</th><th>Gerekçe</th><th>Durum</th><th>Sonuç</th><th></th></tr></thead><tbody>
    ${rows.map(r => `<tr><td class="mono">${esc(r.req_no)}</td><td class="nowrap small">${fmtDT(r.requested_at)}</td>${seeAll ? `<td>${esc(r.requested_by_name)}</td>` : ''}
      <td>${esc(deptName(r.department))}</td><td><b>${esc(r.sku)}</b><div class="small muted">${esc(r.product_name)}</div></td><td class="num">${r.qty}</td><td>${prio(r.priority)}</td>
      <td class="nowrap">${fmtD(r.due_date)}</td><td class="small" style="max-width:260px">${esc(r.reason)}</td><td>${reqBadge(r.status)}</td>
      <td class="small">${r.wo_no ? `İş emri: <b class="mono">${esc(r.wo_no)}</b> ${badge('wo', r.wo_status)}<br>` : ''}${r.reviewed_by_name ? `${esc(r.reviewed_by_name)} · ${fmtDT(r.reviewed_at)}` : ''}${r.review_note ? `<br><i>${esc(r.review_note)}</i>` : ''}</td>
      <td class="nowrap">${r.status === 'ONAY_BEKLIYOR' ? (isMgr ? `<button class="ok" data-ap="${r.id}">✔ Onayla</button> <button class="bad" data-rj="${r.id}">✖ Reddet</button>`
        : r.requested_by === S.user.id ? `<button data-cn="${r.id}">Geri Çek</button>` : '') : ''}</td></tr>`).join('') || '<tr><td colspan="12" class="muted">Talep yok</td></tr>'}</tbody></table>`;
    $$('[data-ap]').forEach(b => b.onclick = () => approveDialog(rows.find(r => r.id == b.dataset.ap), load));
    $$('[data-rj]').forEach(b => b.onclick = () => modal('Talebi Reddet', '<label><span class="req">Red gerekçesi</span><input name="reason"></label>',
      { buttons: [{ text: 'Vazgeç' }, { text: 'Reddet', cls: 'bad', onClick: async r => { await POST(`/api/requests/${b.dataset.rj}/reject`, formData(r)); toast('Talep reddedildi.', 'ok'); load(); refreshRequestBadge(); } }] }));
    $$('[data-cn]').forEach(b => b.onclick = async () => { if (await confirmBox('Talebi Geri Çek', 'Bu talep geri çekilecek. Emin misiniz?')) act(b, () => POST(`/api/requests/${b.dataset.cn}/cancel`), 'Talep geri çekildi.').then(load).catch(() => {}); });
  };
  $('#st').onchange = load;
  if ($('#nr')) $('#nr').onclick = () => newRequestDialog(load);
  await load();
}

async function newRequestDialog(onDone) {
  let products = (await GET('/api/products')).filter(p => p.active);
  if (S.user.role === 'OPERATOR') products = products.filter(p => p.route.split(' → ').includes(S.user.station_code));
  if (!products.length) return toast('Bölümünüzden geçen tanımlı ürün yok.', 'bad');
  modal('Yeni İş Emri Talebi', `<div class="alert info">Talebiniz <b>Yönetici onayına</b> gönderilir. Onaylanınca iş emri oluşur ve istasyon ekranlarında görünür.</div>
    <div class="form">
    <label class="full"><span class="req">Ürün</span><select name="product_id">${products.map(p => `<option value="${p.id}">${esc(p.sku)} — ${esc(p.name)}</option>`).join('')}</select></label>
    <label><span class="req">Adet</span><input name="qty" type="number" min="1" value="1"></label>
    <label>Öncelik<select name="priority"><option value="1">Acil</option><option value="2">Yüksek</option><option value="3" selected>Normal</option><option value="4">Düşük</option></select></label>
    <label>İstenen termin<input name="due_date" type="date"></label>
    <label class="full"><span class="req">Gerekçe</span><input name="reason" placeholder="Ör. fire telafisi, müşteri siparişi SP-24110, stok tamamlama…"></label></div>
    ${S.user.role === 'OPERATOR' ? `<p class="small muted">Yalnızca rotasında ${esc(stName(S.user.station_code))} bulunan ürünler listelenir.</p>` : ''}`,
  { buttons: [{ text: 'Vazgeç' }, { text: 'Onaya Gönder', cls: 'pri', onClick: async r => {
    await POST('/api/requests', formData(r)); toast('Talep yönetici onayına gönderildi.', 'ok'); onDone?.();
  } }] });
}

function approveDialog(r, onDone) {
  modal(`Talebi Onayla — ${r.req_no}`, `<p><b>${esc(r.sku)}</b> ${esc(r.product_name)}<br><span class="muted">${esc(r.requested_by_name)} (${esc(deptName(r.department))}) · ${fmtDT(r.requested_at)}</span></p>
    <p class="small">Gerekçe: ${esc(r.reason)}</p>
    <div class="form"><label>Adet<input name="qty" type="number" min="1" value="${r.qty}"></label>
    <label>Öncelik<select name="priority">${[1, 2, 3, 4].map(p => `<option value="${p}" ${p === r.priority ? 'selected' : ''}>${PRIO[p][0]}</option>`).join('')}</select></label>
    <label>Termin<input name="due_date" type="date" value="${esc(r.due_date || '')}"></label>
    <label class="full">Onay notu (opsiyonel)<input name="note"></label></div>
    <p class="small muted">Gerekirse adet, öncelik ve termini değiştirerek onaylayabilirsiniz.</p>`,
  { buttons: [{ text: 'Vazgeç' }, { text: '✔ Onayla ve İş Emri Oluştur', cls: 'ok', onClick: async m => {
    const res = await POST(`/api/requests/${r.id}/approve`, formData(m)); toast(`Onaylandı: ${res.wo_no} iş emri oluşturuldu.`, 'ok'); onDone?.(); refreshRequestBadge();
  } }] });
}

// ============ İŞ EMİRLERİ ============
const STAGE_TR = { PLANLANDI: 'Planlandı', EBATLAMA: 'Ebatlama', BANTLAMA: 'Bantlama', CNC: 'CNC', PAKETLEME: 'Paketleme' };
const stageBadges = st => Object.entries(st || {}).filter(([, v]) => v > 0).map(([k, v]) => `<span class="badge ${k === 'PAKETLEME' ? 'b-ok' : k === 'PLANLANDI' ? '' : 'b-pri'}">${STAGE_TR[k] || k}: ${v}</span>`).join(' ');
const edgeTr = e => (e || '').split(',').filter(Boolean).map(x => ({ U1: 'U', U2: 'U', K1: 'K', K2: 'K' }[x] || x)).join('') || '-';
const dimTxt = (l, w) => (l || w ? `${l ? fmtN(l) : '?'} x ${w ? fmtN(w) : '?'}` : '-');

async function pageWorkOrders(view) {
  view.innerHTML = `<div class="card"><div class="row">
    <input id="q" placeholder="İş emri no, ürün kodu veya adı ara…" style="width:280px">
    <select id="st"><option value="">Tüm durumlar</option><option value="PLANLANDI">Planlandı</option><option value="URETIMDE">Üretimde</option><option value="TAMAMLANDI">Tamamlandı</option><option value="IPTAL">İptal</option></select>
    <span class="spacer"></span><button class="pri" id="newWo">+ Yeni İş Emri</button></div></div>
    <div class="card"><p class="small muted">"Şu an nerede?": ürün adedi bazında, ürünü oluşturan parçalardan <b>en geride kalanın</b> bulunduğu aşama.</p><div class="table-wrap" id="list"></div></div>`;
  const load = async () => {
    const rows = await GET(`/api/work-orders?status=${$('#st').value}&q=${encodeURIComponent($('#q').value)}`);
    $('#list').innerHTML = `<table><thead><tr><th>İş Emri</th><th>Ürün</th><th>Öncelik</th><th>Termin</th><th class="num">Adet</th><th class="num">Parça çeşidi</th><th>Şu an nerede? (ürün adedi)</th><th class="num">Paketlenen</th><th class="num">Parça fire</th><th>Durum</th></tr></thead><tbody>
    ${rows.map(w => `<tr data-id="${w.id}" style="cursor:pointer"><td class="mono">${esc(w.wo_no)}${w.source === 'MUTABAKAT' ? ' <span class="badge b-pri">Mutabakat</span>' : ''}</td>
      <td><b>${esc(w.sku)}</b><div class="small muted">${esc(w.product_name)}</div></td><td>${prio(w.priority)}</td>
      <td class="nowrap">${w.due_date && w.due_date < todayYmd() && ['PLANLANDI', 'URETIMDE'].includes(w.status) ? `<span class="badge b-bad">${fmtD(w.due_date)}</span>` : fmtD(w.due_date)}</td>
      <td class="num">${w.qty}</td><td class="num">${w.part_count}</td><td>${stageBadges(w.stages) || `<span class="small muted">${esc(w.location_text)}</span>`}</td>
      <td class="num">${w.good}</td><td class="num">${w.part_scrap || ''}</td><td>${badge('wo', w.status)}</td></tr>`).join('') || '<tr><td colspan="10" class="muted">Kayıt bulunamadı</td></tr>'}</tbody></table>`;
    $$('#list tr[data-id]').forEach(tr => tr.onclick = () => woDetail(tr.dataset.id, load));
  };
  $('#q').oninput = debounce(load); $('#st').onchange = load;
  $('#newWo').onclick = () => newWorkOrder(load);
  await load();
}

async function newWorkOrder(onDone, preset = {}) {
  const products = (await GET('/api/products')).filter(p => p.active);
  modal('Yeni İş Emri', `<div class="form">
    <label class="full"><span class="req">Ürün</span><input name="product" list="wo-products" value="${esc(products.find(p => p.id == preset.product_id)?.sku || '')}" placeholder="Ürün kodu yazın / seçin">
      <datalist id="wo-products">${products.map(p => `<option value="${esc(p.sku)}">${esc(p.name)} — ${p.part_count ? p.part_count + ' çeşit parça' : 'parça tanımsız'}</option>`).join('')}</datalist></label>
    <label><span class="req">Adet</span><input name="qty" type="number" min="1" value="${preset.qty || 10}"></label>
    <label>Öncelik<select name="priority"><option value="1">Acil</option><option value="2">Yüksek</option><option value="3" selected>Normal</option><option value="4">Düşük</option></select></label>
    <label>Termin<input name="due_date" type="date" value="${esc(preset.due_date || '')}"></label>
    <label class="full">Not<input name="notes" value="${esc(preset.notes || '')}" placeholder="Opsiyonel"></label></div>
    <p class="small muted">Tek iş emri açılır; ürünün <b>tüm parçaları</b> bu iş emrinin altında liste olarak görünür. İstasyonlarda da ürün olarak tek kart düşer. Paketleme, tüm parçalar tamamlandıkça set set yapılır.</p>`,
  { buttons: [{ text: 'Vazgeç' }, { text: 'İş Emri Oluştur', cls: 'pri', onClick: async r => {
    const f = formData(r); const p = products.find(x => x.sku.toLocaleUpperCase('tr') === f.product.trim().toLocaleUpperCase('tr'));
    if (!p) throw new Error('Ürün bulunamadı. Listeden bir ürün kodu seçin.');
    const res = await POST('/api/work-orders', { product_id: p.id, qty: f.qty, priority: f.priority, due_date: f.due_date, notes: f.notes });
    toast('İş emri oluşturuldu.', 'ok'); onDone?.(res);
  } }] });
}

async function woDetail(id, onChange) {
  const w = await GET(`/api/work-orders/${id}`);
  const canManage = ['YONETICI', 'PLANLAMA'].includes(S.user.role);
  const open = ['PLANLANDI', 'URETIMDE'].includes(w.status);
  const stations = S.meta.stations.filter(s => s.code !== 'PAKETLEME');
  const chains = new Map();
  for (const s of w.steps.filter(x => !x.is_pack)) { const k = s.part_id ?? 0; if (!chains.has(k)) chains.set(k, []); chains.get(k).push(s); }
  const pack = w.steps.find(s => s.is_pack);
  const cell = s => (s ? `<td class="num ${s.status === 'TAMAMLANDI' ? 'ok' : ''}" title="Girdi ${s.input}, sağlam ${s.qty_done}, fire ${s.qty_scrap}, bekleyen ${s.pending}">
      <b>${s.qty_done}</b>/${s.input}${s.qty_scrap ? ` <span class="badge b-bad">fire ${s.qty_scrap}</span>` : ''}${s.pending ? `<div class="small muted">bekleyen ${s.pending}</div>` : ''}</td>` : '<td class="num muted">—</td>');
  const m = modal(`${w.wo_no} — ${w.sku}`, `
    <div class="row"><b>${esc(w.product_name)}</b> ${badge('wo', w.status)} ${prio(w.priority)} <span class="muted">Adet: ${w.qty} · Termin: ${fmtD(w.due_date) || '-'} · Oluşturma: ${fmtDT(w.created_at)}</span></div>
    ${w.notes ? `<p class="small muted">${esc(w.notes)}</p>` : ''}
    <p>Şu an nerede (ürün adedi): ${stageBadges(w.stages) || '-'}</p>
    <h3 style="margin-top:10px">Parça Bazlı Üretim Takibi</h3>
    <div class="table-wrap" style="max-height:340px"><table><thead><tr><th>Parça</th><th>Ölçü (mm)</th><th class="num">Adet/ürün</th><th class="num">Ek</th>${stations.map(s => `<th class="num">${esc(s.name)}<div class="small">sağlam/girdi</div></th>`).join('')}<th class="num">Set hazır</th>${canManage && open ? '<th></th>' : ''}</tr></thead><tbody>
    ${[...chains.values()].map(ch => { const f = ch[0], last = ch[ch.length - 1];
      return `<tr><td><b class="mono">${esc(f.part_code || 'Ürün')}</b><div class="small muted">${esc(f.part_name || 'Ürün bazlı (eski tip)')}</div></td><td class="small nowrap">${dimTxt(f.length_mm, f.width_mm)}<br>Bant: ${edgeTr(f.edges)}</td>
      <td class="num">${f.part_qty}</td><td class="num">${f.extra_qty || ''}</td>${stations.map(st => cell(ch.find(s => s.station_code === st.code))).join('')}
      <td class="num"><b>${Math.floor(last.qty_done / last.part_qty)}</b></td>
      ${canManage && open ? `<td><button class="link" data-extra="${f.part_id ?? ''}" data-name="${esc(f.part_code || 'Ürün')}">+ Ek parça</button></td>` : ''}</tr>`; }).join('')}
    ${pack ? `<tr style="background:#f3f8ff"><td colspan="${4 + stations.length}"><b>📦 Paketleme</b> <span class="small muted">— hazır set: ${pack.input}, paketlenen: ${pack.qty_done}${pack.qty_scrap ? ', fire ' + pack.qty_scrap : ''}, bekleyen: ${pack.pending}</span></td><td class="num"><b>${pack.qty_done}</b>/${w.qty}</td>${canManage && open ? '<td></td>' : ''}</tr>` : ''}
    </tbody></table></div>
    <div class="grid g2" style="margin-top:14px">
      <div><h3>Malzeme Tüketimi</h3>${w.materials.length ? `<div class="table-wrap" style="max-height:220px"><table><tbody>${w.materials.map(x => `<tr><td>${esc(stName(x.station_code))}</td><td class="mono small">${esc(x.code)}</td><td>${esc(x.name)}</td><td class="num">${fmtN(x.qty)} ${esc(x.unit)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted small">Henüz tüketim yok.</p>'}</div>
      <div><h3>Paketlenen Ürünler ve Yönlendirme (${w.units.length})</h3>${w.units.length ? `<div class="table-wrap" style="max-height:220px"><table><tbody>${w.units.map(u => `<tr><td class="mono small">${esc(u.barcode)}</td><td>${badge('unit', u.status)}</td>
          <td class="small">${u.order_no ? `Sipariş <b>${esc(u.order_no)}</b> — ${esc(u.customer_name)}` : esc(u.location_code || '')}</td></tr>`).join('')}</tbody></table></div>
        <button style="margin-top:8px" id="lbl">🏷 Etiketleri Yazdır</button>` : '<p class="muted small">Paketleme yapıldıkça oluşur.</p>'}</div>
    </div>
    <h3 style="margin-top:14px">Hareket Geçmişi</h3>${logTable(w.logs.map(l => ({ ...l, wo_no: w.wo_no })))}`,
  { wide: true, buttons: [
    ...(canManage && open ? [{ text: 'İş Emrini İptal Et', cls: 'bad', onClick: async () => {
      const reason = prompt('İptal nedeni:'); if (!reason) return false;
      await POST(`/api/work-orders/${id}/cancel`, { reason }); toast('İş emri iptal edildi.', 'ok'); onChange?.();
    } }] : []),
    { text: 'Kapat' }] });
  $('#lbl', m.root)?.addEventListener('click', () => printLabels({ wo: id }));
  $$('[data-extra]', m.root).forEach(b => b.onclick = () => modal(`Ek Parça Üretimi — ${b.dataset.name}`, `<p class="small muted">Fire veren parçaların yerine yenisinin üretilmesi için parçanın ilk istasyonuna ek adet eklenir. Böylece eksik set tamamlanabilir.</p>
    <div class="form"><label><span class="req">Ek parça adedi</span><input name="qty" type="number" min="1" value="1"></label><label class="full"><span class="req">Gerekçe</span><input name="reason" value="Fire telafisi"></label></div>`,
  { buttons: [{ text: 'Vazgeç' }, { text: 'Ekle', cls: 'pri', onClick: async r => {
    await POST(`/api/work-orders/${id}/extra-parts`, { part_id: b.dataset.extra || null, ...formData(r) }); toast('Ek parça üretimi eklendi.', 'ok'); m.close(); woDetail(id, onChange); onChange?.();
  } }] }));
}

// ============ İSTASYON EKRANI ============
async function pageStation(code) {
  const view = $('#view');
  let filter = '';
  const load = async () => {
    const [d, machines] = await Promise.all([GET(`/api/stations/${code}/queue`), GET(`/api/machines?department=${code}&date=${todayYmd()}`).catch(() => [])]);
    const st = d.station;
    const isPack = code === 'PAKETLEME';
    const match = j => !filter || j.wo_no.toUpperCase() === filter || j.sku.toUpperCase() === filter || (j.part_code || '').toUpperCase() === filter;
    // Paketleme: iş emri başına zaten tek kart. Diğer istasyonlar: iş emri ÜRÜN olarak tek kart (parçalar kartın içinde).
    const ready = isPack ? d.ready.filter(match) : d.jobs.filter(match), upcoming = isPack ? d.upcoming.filter(match) : d.upcoming_jobs.filter(match);
    const card = (j, r) => (isPack ? jobCard(j, r) : productJobCard(j, r));
    view.innerHTML = `
    <div class="card station-head">
      <div class="name">${esc(st.name)}</div>${badge('station', st.status)}${st.status_note ? `<span class="muted">${esc(st.status_note)}</span>` : ''}
      <span class="spacer"></span>
      <div class="kpi ok" style="min-width:120px"><div class="v">${d.today.done}</div><div class="l">Bugün ${isPack ? 'paketlenen set' : 'tamamlanan parça'}</div></div>
      <div class="kpi bad" style="min-width:120px"><div class="v">${d.today.scrap}</div><div class="l">Bugün fire</div></div>
      <div class="kpi" style="min-width:120px"><div class="v">${isPack ? d.ready.reduce((a, r) => a + r.pending, 0) : d.jobs.length}</div><div class="l">${isPack ? 'Bekleyen set' : 'Bekleyen iş emri'}</div></div>
      <button id="stStatus">⚙ İstasyon Durumu</button>${S.user.role === 'OPERATOR' ? '<button class="pri" id="newReq">📝 İş Emri Talebi</button>' : ''}
    </div>
    ${machines.length ? `<div class="card row small">${machines.map(machineChip).join('')}</div>` : ''}
    ${st.status !== 'AKTIF' ? `<div class="alert bad">İstasyon "${esc(LBL.station[st.status][0])}" durumunda. İş başlatmak için durumu Aktif yapın.</div>` : ''}
    <div class="card row"><input class="scan" id="scan" placeholder="🔍 İş emri no veya ürün kodu okutun / yazın (Enter)" style="flex:1" value="${esc(filter)}">${filter ? '<button id="clr">Filtreyi Temizle</button>' : ''}</div>
    <h2>İşlenebilir İşler (${ready.length})</h2>
    <div class="jobs">${ready.map(j => card(j, true)).join('') || '<p class="muted">Bu istasyonda bekleyen iş yok.</p>'}</div>
    <h2 style="margin-top:22px">Yaklaşan — önceki istasyonlarda (${upcoming.length})</h2>
    <div class="jobs">${upcoming.map(j => card(j, false)).join('') || '<p class="muted">Yaklaşan iş yok.</p>'}</div>
    <div class="card" style="margin-top:22px"><h3>Son Hareketler</h3>${logTable(d.logs)}</div>`;
    $$('[data-start]').forEach(b => b.onclick = () => act(b, () => POST(`/api/steps/${b.dataset.start}/start`), 'İş başlatıldı.').then(load).catch(() => {}));
    $$('[data-done]').forEach(b => b.onclick = () => completeDialog(d.ready.find(j => j.step_id == b.dataset.done), code, load));
    $$('[data-wopen]').forEach(el => el.onclick = e => { e.stopPropagation(); productCompleteDialog(d.jobs.find(j => j.wo_id == el.dataset.wopen), code, load); });
    $('#stStatus').onclick = () => stationStatusDialog(st, load);
    if ($('#newReq')) $('#newReq').onclick = () => newRequestDialog();
    if ($('#clr')) $('#clr').onclick = () => { filter = ''; load(); };
    const scan = $('#scan');
    scan.focus();
    scan.onkeydown = e => {
      if (e.key !== 'Enter') return;
      filter = scan.value.trim().toLocaleUpperCase('tr');
      const n = isPack ? d.ready.filter(match).length + d.upcoming.filter(match).length : d.jobs.filter(match).length + d.upcoming_jobs.filter(match).length;
      if (!n) { toast(`${filter}: bu istasyonda iş bulunamadı.`, 'bad'); filter = ''; scan.select(); return; }
      load();
    };
  };
  await load();
  S.timer = setInterval(() => { if (!$('#modalRoot').children.length && document.activeElement?.id !== 'scan') load().catch(() => {}); }, 20000);
}

/** Ürün bazlı istasyon kartı: ustanın önüne yalnızca ürün düşer (ör. "KOM_1 × 10"). Parçalar iş emri açılınca görünür. */
function productJobCard(j, ready) {
  return `<div class="job p${j.priority}" data-card="w${j.wo_id}" ${ready ? `data-wopen="${j.wo_id}" style="cursor:pointer"` : ''}>
    <div class="row"><span class="t mono">${esc(j.wo_no)}</span>${prio(j.priority)}${j.started ? '<span class="badge b-pri">Devam ediyor</span>' : ''}<span class="spacer"></span>
      <span class="small muted">Termin: ${fmtD(j.due_date) || '-'}</span></div>
    <div style="font-size:22px;margin:4px 0"><b>${esc(j.sku)}</b> × ${j.wo_qty}</div><div class="small muted">${esc(j.product_name)}</div>
    ${ready ? `<button class="pri big" data-wopen="${j.wo_id}" style="width:100%;margin-top:6px">📂 İş Emrini Aç</button>`
    : `<div class="small muted">Önceki istasyonda — buraya gelince açılabilir.</div>`}
  </div>`;
}

/**
 * İstasyonda iş emri penceresi: iş emrine tek tıklanınca ürünün TÜM parçaları tek listede görünür.
 * Hatalı parça varsa usta satırın karşısındaki "Hata" kutusundan hatayı seçer (adet 1 gelir, değiştirilebilir) ve iş emrini kapatır.
 */
function productCompleteDialog(j, code, onDone) {
  if (!j) return;
  const reasons = S.meta.scrap_reasons.map(r => `<option>${esc(r)}</option>`).join('');
  const info = p => [p.part_code ? `${dimTxt(p.length_mm, p.width_mm)} mm` : '', p.edges ? `Bant: ${esc(p.edges)}` : '', p.hole ? `Delik: ${esc(p.hole)}` : ''].filter(Boolean).join(' · ');
  const rows = j.parts.filter(p => p.pending > 0);
  const waiting = j.parts.filter(p => p.pending === 0 && p.upstream > 0);
  const { root } = modal(`${j.wo_no} — ${j.sku} × ${j.wo_qty}`, `
    <div class="row"><b style="font-size:16px">${esc(j.product_name)}</b>${prio(j.priority)}<span class="muted small">${stName(code)} · Termin: ${fmtD(j.due_date) || '-'}</span></div>
    <p class="small muted" style="margin:8px 0">Hatalı parça varsa satırın karşısından hatayı seçin, sonra iş emrini kapatın.</p>
    <div class="table-wrap" style="max-height:60vh"><table><thead><tr><th>Parça</th><th class="num">Adet</th><th>Hata</th><th class="num">Hatalı adet</th><th>Açıklama</th><th class="num">Sağlam</th></tr></thead><tbody>
    ${rows.map(p => `<tr class="prow" data-step="${p.step_id}" data-pend="${p.pending}">
        <td><b>${esc(p.part_name || p.part_code || 'Ürün')}</b><div class="small muted">${info(p)}</div></td>
        <td class="num" style="font-size:16px"><b>${p.pending}</b></td>
        <td><select data-fr><option value="">Hata yok</option>${reasons}</select></td>
        <td class="num"><input type="number" min="1" max="${p.pending}" value="1" data-fq style="width:70px" disabled></td>
        <td><input data-fn placeholder="(isteğe bağlı)" style="width:100%;min-width:140px" disabled></td>
        <td class="num" data-net style="font-size:16px"><b>${p.pending}</b></td></tr>`).join('')}
    </tbody></table></div>
    ${waiting.length ? `<p class="small muted" style="margin-top:8px">Henüz gelmeyen parçalar: ${waiting.map(p => `${esc(p.part_name || p.part_code)} (${p.upstream})`).join(', ')}</p>` : ''}`,
  { wide: true, buttons: [{ text: 'Vazgeç' },
    { text: '✔ İş Emrini Kapat', cls: 'ok', onClick: async r => {
      const lines = $$('tr.prow', r).map(tr => {
        const pend = +tr.dataset.pend, reason = $('[data-fr]', tr).value;
        const fire = reason ? Math.max(0, +$('[data-fq]', tr).value || 0) : 0;
        const name = tr.cells[0].querySelector('b').textContent;
        if (reason && !fire) throw new Error(`${name}: hatalı adet en az 1 olmalı (hata yoksa "Hata yok" seçin).`);
        if (fire > pend) throw new Error(`${name}: hatalı adet (${fire}) parça adedini (${pend}) aşamaz.`);
        return { step_id: tr.dataset.step, qty_done: pend - fire, qty_scrap: fire, scrap_reason: fire ? reason : null, note: fire ? $('[data-fn]', tr).value.trim() || null : null };
      });
      const fireTotal = lines.reduce((a, l) => a + l.qty_scrap, 0);
      await POST(`/api/work-orders/${j.wo_id}/station/${code}/complete`, { lines });
      toast(`${j.wo_no} ${stName(code)} kapatıldı${fireTotal ? ` — ${fireTotal} hatalı parça` : ''}.`, 'ok');
      onDone();
    } }] });
  const update = tr => {
    const reason = $('[data-fr]', tr).value, pend = +tr.dataset.pend;
    $('[data-fq]', tr).disabled = !reason; $('[data-fn]', tr).disabled = !reason;
    const fire = reason ? Math.max(0, Math.min(pend, +$('[data-fq]', tr).value || 0)) : 0;
    $('[data-net]', tr).innerHTML = `<b>${pend - fire}</b>${fire ? ` <span class="badge b-bad">-${fire}</span>` : ''}`;
    tr.style.background = fire ? '#fdecea' : '';
  };
  $$('tr.prow', root).forEach(tr => { tr.addEventListener('input', () => update(tr)); tr.addEventListener('change', () => update(tr)); });
}

function jobCard(j, ready) {
  const mats = (j.materials || []).map(m => `${esc(m.name)} <b>${fmtN(m.qty_per_unit)} ${esc(m.unit)}</b>`).join('<br>');
  const head = `<div class="row"><span class="t mono">${esc(j.wo_no)}</span>${prio(j.priority)}${j.started ? '<span class="badge b-pri">Devam ediyor</span>' : ''}<span class="spacer"></span>
      <span class="small muted">Termin: ${fmtD(j.due_date) || '-'}</span></div>`;
  if (j.is_pack) {
    return `<div class="job p${j.priority}" data-card="${j.step_id}">${head}
      <div><b>${esc(j.sku)}</b> — ${esc(j.product_name)}</div>
      <div class="small" style="background:#f6f8fa;padding:6px 8px;border-radius:6px"><b>Parça hazırlığı</b> (set):<br>${(j.kit || []).map(k => `${k.ready_sets >= j.wo_qty ? '✅' : k.ready_sets > j.done ? '🟡' : '⏳'} ${esc(k.part_code)} ${esc(k.part_name)} — <b>${k.ready_sets}</b>/${j.wo_qty} <span class="muted">(${esc(k.last_station)})</span>`).join('<br>')}</div>
      ${mats ? `<div class="small" style="background:#fffbea;padding:6px 8px;border-radius:6px"><b>Paket malzemeleri (ürün başına)</b><br>${mats}</div>` : ''}
      ${ready ? `<div class="row"><div><div class="big-num">${j.pending}</div><div class="small muted">paketlenebilir set</div></div><span class="spacer"></span>
        <div class="small muted right">İş emri: ${j.wo_qty}<br>Paketlenen: ${j.done}</div></div>
        <div class="row">${j.started ? `<button class="ok big" data-done="${j.step_id}" style="flex:1">📦 Paketlemeyi Tamamla</button>` : `<button class="pri big" data-start="${j.step_id}" style="flex:1">▶ Başlat</button>`}</div>`
      : `<div class="small muted">${j.upstream} set için parçalar henüz tamamlanmadı.</div>`}</div>`;
  }
  return `<div class="job p${j.priority}" data-card="${j.step_id}">${head}
    <div><span class="badge b-pri mono">${esc(j.part_code || j.sku)}</span> <b>${esc(j.part_name || j.product_name)}</b>
      <div class="small muted">${esc(j.sku)} — ${esc(j.product_name)}</div></div>
    ${j.part_code ? `<div class="row small"><span>📐 <b>${dimTxt(j.length_mm, j.width_mm)}</b> mm</span><span>🎞 Bant: <b>${esc(j.edges || 'yok')}</b></span><span>🔩 Delik: <b>${esc(j.hole || '-')}</b></span><span>Ürün başına: <b>${j.part_qty}</b></span></div>` : ''}
    ${mats ? `<div class="small" style="background:#f6f8fa;padding:6px 8px;border-radius:6px">${mats} <span class="muted">/ parça</span></div>` : ''}
    ${ready ? `<div class="row"><div><div class="big-num">${j.pending}</div><div class="small muted">bekleyen parça</div></div><span class="spacer"></span>
      <div class="small muted right">Girdi: ${j.input}<br>Sağlam: ${j.done} · Fire: ${j.scrap}<br>Sonraki: ${esc(j.next_station)}</div></div>
      <div class="row">${j.started ? `<button class="ok big" data-done="${j.step_id}" style="flex:1">✔ Tamamla / Fire Bildir</button>`
        : `<button class="pri big" data-start="${j.step_id}" style="flex:1">▶ Başlat</button>`}</div>`
    : `<div class="small muted">${j.upstream} parça önceki istasyonda (${esc(j.prev_station || '')}) — buraya gelince işlenebilir.</div>`}
  </div>`;
}

function completeDialog(j, code, onDone) {
  if (!j) return;
  const isPack = j.is_pack;
  const reasons = S.meta.scrap_reasons.map(r => `<option>${esc(r)}</option>`).join('');
  const { root } = modal(`${j.wo_no} — ${isPack ? 'Paketleme' : `${j.part_code || j.sku} ${stName(code)}`}`, `
    <p><b>${esc(isPack ? j.sku + ' ' + j.product_name : (j.part_code || j.sku) + ' ' + (j.part_name || j.product_name))}</b><br>
      <span class="muted">${isPack ? 'Paketlenebilir set' : 'İstasyonda bekleyen parça'}: <b>${j.pending}</b></span></p>
    <div class="form"><label><span class="req">${isPack ? 'Paketlenen set' : 'Sağlam tamamlanan parça'}</span><input name="qty_done" type="number" min="0" max="${j.pending}" value="${j.pending}" style="font-size:20px"></label>
    <label>Fire / hatalı adet<input name="qty_scrap" type="number" min="0" max="${j.pending}" value="0" style="font-size:20px"></label>
    <label>Fire nedeni<select name="scrap_reason"><option value="">— seçiniz —</option>${reasons}</select></label>
    <label class="full">Not<input name="note" placeholder="Opsiyonel açıklama"></label></div>
    ${isPack ? '<div class="alert info">Paketlenen her set barkodlanır ve otomatik yönlendirilir: önce bekleyen <b>siparişlere</b> ayrılıp sevk alanına, sipariş yoksa veya fazlaysa <b>mamul depoya</b>. Karton/hırdavat malzemeleri stoktan düşülür.</div>' : ''}
    <div class="row" style="margin-top:8px">${[1, 5, 10].filter(n => n < j.pending).map(n => `<button type="button" data-q="${n}">${n}</button>`).join('')}<button type="button" data-q="${j.pending}">Tümü (${j.pending})</button></div>`,
  { buttons: [{ text: 'Vazgeç' }, { text: 'Kaydet', cls: 'ok', onClick: async r => {
    const f = formData(r);
    const total = (+f.qty_done || 0) + (+f.qty_scrap || 0);
    if (total > j.pending) throw new Error(`Toplam (${total}) bekleyen adedi (${j.pending}) aşamaz.`);
    const res = await POST(`/api/steps/${j.step_id}/complete`, f);
    if (res.routing) {
      const lines = [...res.routing.orders.map(o => `• ${o.qty} adet → Sipariş ${o.order_no} (${o.customer}) — sevk alanına`), ...(res.routing.stock ? [`• ${res.routing.stock} adet → Mamul depo (stok)`] : [])];
      modal('Paketleme Tamamlandı — Yönlendirme', `<div class="alert ok pre">${esc(lines.join('\n'))}</div><p class="small muted">Koli etiketleri yeni pencerede açıldı.</p>`, { buttons: [{ text: 'Tamam' }] });
    } else toast(`Kaydedildi: ${f.qty_done || 0} sağlam${+f.qty_scrap ? `, ${f.qty_scrap} fire` : ''}.`, 'ok');
    if (res.units?.length) printLabels({ barcodes: res.units });
    onDone();
  } }] });
  $$('[data-q]', root).forEach(b => b.onclick = () => { $('[name=qty_done]', root).value = b.dataset.q; });
}

function stationStatusDialog(st, onDone) {
  modal(`${st.name} — İstasyon Durumu`, `<div class="form">
    <label>Durum<select name="status">${Object.entries(LBL.station).map(([k, [t]]) => `<option value="${k}" ${k === st.status ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label class="full">Açıklama (Arıza/Bakım/Durdu için zorunlu)<input name="note" value="${esc(st.status_note || '')}"></label></div>`,
  { buttons: [{ text: 'Vazgeç' }, { text: 'Kaydet', cls: 'pri', onClick: async r => { await POST(`/api/stations/${st.code}/status`, formData(r)); toast('İstasyon durumu güncellendi.', 'ok'); onDone(); } }] });
}

// ============ ETİKET ============
async function printLabels({ barcodes, wo }) {
  const q = wo ? `wo=${wo}` : `barcodes=${encodeURIComponent(barcodes.join(','))}`;
  const d = await GET(`/api/labels?${q}`).catch(e => toast(e.message, 'bad'));
  if (!d?.units.length) return;
  const w = window.open('', '_blank', 'width=900,height=700');
  if (!w) return toast('Açılır pencere engellendi. Etiket için tarayıcıda açılır pencerelere izin verin.', 'bad');
  const labels = d.units.flatMap(u => Array.from({ length: u.package_count }, (_, i) => ({ ...u, k: i + 1 })));
  w.document.write(`<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><title>Koli Etiketleri</title>
    <style>body{font-family:Arial,sans-serif;margin:0}.l{width:100mm;height:60mm;border:1px dashed #999;padding:4mm;box-sizing:border-box;display:inline-flex;flex-direction:column;margin:2mm;page-break-inside:avoid}
    .f{font-size:10px;color:#555}.n{font-weight:bold;font-size:14px}.k{font-size:22px;font-weight:bold;text-align:right}svg{width:100%;height:22mm}
    @media print{.l{border:0;margin:0;page-break-after:always}.np{display:none}}</style></head><body>
    <div class="np" style="padding:10px"><button onclick="print()">Yazdır</button> ${labels.length} etiket</div>
    ${labels.map(u => `<div class="l"><div class="f">${esc(d.factory)} · ${esc(u.wo_no || '')} · ${fmtDT(u.packed_at)}</div>
      <div class="n">${esc(u.sku)}</div><div>${esc(u.name)}</div><div class="f">${esc(u.color || '')} ${esc(u.dimensions || '')}</div>
      <svg class="bc" data-v="${esc(u.barcode)}"></svg><div class="k">KOLİ ${u.k}/${u.package_count}</div></div>`).join('')}
    <script src="/vendor/JsBarcode.all.min.js"><\/script><script>document.querySelectorAll('.bc').forEach(s=>JsBarcode(s,s.dataset.v,{format:'CODE128',height:50,fontSize:14,margin:0}));<\/script></body></html>`);
  w.document.close();
}

// ============ ÜRÜN KARTLARI ============
async function pageProducts(view) {
  const products = await GET('/api/products');
  const canEdit = ['YONETICI', 'PLANLAMA'].includes(S.user.role);
  view.innerHTML = `<div class="card"><div class="row"><input id="q" placeholder="Ürün kodu, ad veya kategori ara…" style="width:280px">
    <select id="cat"><option value="">Tüm kategoriler</option>${[...new Set(products.map(p => p.category))].sort().map(c => `<option>${esc(c)}</option>`).join('')}</select>
    <span class="muted small" id="cnt"></span><span class="spacer"></span>
    ${canEdit ? '<button id="imp">⬆ Reçete Excel\'i İçe Aktar</button><button class="pri" id="newP">+ Yeni Ürün Kartı</button>' : ''}</div></div>
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Ürün Kodu</th><th>Ürün</th><th>Kategori</th><th class="num">Parça çeşidi</th><th class="num">Toplam parça</th><th class="num">Koli</th><th>Rota</th><th>Durum</th></tr></thead>
    <tbody id="pl"></tbody></table></div></div>`;
  const render = () => {
    const t = $('#q').value.toLocaleLowerCase('tr'), c = $('#cat').value;
    const rows = products.filter(p => (!c || p.category === c) && (!t || `${p.sku} ${p.name} ${p.category}`.toLocaleLowerCase('tr').includes(t)));
    $('#cnt').textContent = `${rows.length} ürün`;
    $('#pl').innerHTML = rows.map(p => `<tr data-id="${p.id}" style="cursor:pointer">
      <td class="mono"><b>${esc(p.sku)}</b></td><td>${esc(p.name)}</td><td>${esc(p.category)}</td>
      <td class="num">${p.part_count || '<span class="badge b-warn">yok</span>'}</td><td class="num">${p.part_total || ''}</td><td class="num">${p.package_count}</td>
      <td class="small">${esc(p.route)}</td><td>${p.active ? '<span class="badge b-ok">Aktif</span>' : '<span class="badge">Pasif</span>'}</td></tr>`).join('');
    $$('#pl tr').forEach(tr => tr.onclick = () => productDetail(tr.dataset.id));
  };
  $('#q').oninput = render; $('#cat').onchange = render; render();
  if (canEdit) { $('#newP').onclick = () => productEditor(null); $('#imp').onclick = importRecipesDialog; }
}

async function productDetail(id) {
  const p = await GET(`/api/products/${id}`);
  const canEdit = ['YONETICI', 'PLANLAMA'].includes(S.user.role);
  const pl = p.pipeline;
  modal(`${p.sku} — ${p.name}`, `
    <div class="kpis"><div class="kpi ok"><div class="v">${p.stock.on_hand}</div><div class="l">Depoda (serbest olmayan dahil)</div></div><div class="kpi"><div class="v">${p.stock.free}</div><div class="l">Serbest stok</div></div>
    <div class="kpi warn"><div class="v">${p.order_need}</div><div class="l">Siparişte bekleyen (üretimden)</div></div><div class="kpi"><div class="v">${pl.total}</div><div class="l">Üretim hattında</div></div></div>
    <p class="small muted">Kategori: ${esc(p.category)} · Koli: ${p.package_count} ${p.color ? '· Renk: ' + esc(p.color) : ''} ${p.barcode ? '· Barkod: ' + esc(p.barcode) : ''}<br>Rota: ${esc(p.route || '-')}</p>
    ${p.notes ? `<div class="alert info small">${esc(p.notes)}</div>` : ''}
    <h3>Parçalar (${p.parts.length} çeşit, ürün başına ${p.parts.reduce((a, x) => a + x.qty, 0)} adet)</h3>
    ${p.parts.length ? `<div class="table-wrap" style="max-height:300px"><table><thead><tr><th>Parça Kodu</th><th>Parça</th><th>Boy x En (mm)</th><th>Bant</th><th>Delik</th><th>Rota</th><th class="num">Adet/ürün</th></tr></thead><tbody>
      ${p.parts.map(x => `<tr><td class="mono">${esc(x.code)}</td><td>${esc(x.name)}</td><td class="nowrap">${dimTxt(x.length_mm, x.width_mm)}</td><td>${edgeTr(x.edges)}</td><td>${esc(x.hole || '')}</td><td class="small">${esc(x.route || '')}</td><td class="num"><b>${x.qty}</b></td></tr>`).join('')}</tbody></table></div>`
      : `<div class="alert warn">Bu ürün kartına parça tanımlanmamış. ${p.legacy_bom.length ? 'Ürün eski tip (ürün bazlı rota) ile çalışıyor.' : 'İş emri açabilmek için "Düzenle" ile parça ekleyin.'}</div>`}
    <h3 style="margin-top:12px">Paketleme Malzemeleri (ürün başına)</h3>
    ${p.packaging.length ? `<table><tbody>${p.packaging.map(x => `<tr><td class="mono small">${esc(x.code)}</td><td>${esc(x.name)}</td><td class="num">${fmtN(x.qty_per_unit)} ${esc(x.unit)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted small">Tanımlı değil.</p>'}`,
  { wide: true, buttons: [
    ...(canEdit ? [{ text: p.active ? 'Pasif Yap' : 'Aktif Yap', onClick: async () => { await api('PUT', `/api/products/${id}`, { active: !p.active }); toast('Güncellendi.', 'ok'); router(); } },
      { text: '✏ Düzenle', onClick: () => { productEditor(p); } },
      { text: 'İş Emri Aç', cls: 'pri', onClick: () => { newWorkOrder(null, { product_id: id }); } }] : []),
    { text: 'Kapat' }] });
}

/** Ürün kartı oluşturma / düzenleme: bilgiler + parçalar + paket malzemeleri. */
async function productEditor(p) {
  const [parts, materials, products] = await Promise.all([GET('/api/parts'), GET('/api/materials'), GET('/api/products')]);
  const partRow = (x = {}) => `<tr><td><input name="r_part" list="dl-parts" value="${esc(x.code || '')}" placeholder="Parça kodu" style="width:170px"></td><td class="small" data-pinfo>${esc(x.name || '')}</td>
    <td><input name="r_qty" type="number" min="1" value="${x.qty || 1}" style="width:70px"></td><td><button type="button" class="link" data-del>Sil</button></td></tr>`;
  const packRow = (x = {}) => `<tr><td><input name="k_mat" list="dl-mats" value="${esc(x.code || '')}" placeholder="Malzeme kodu" style="width:200px"></td><td class="small" data-minfo>${esc(x.name || '')}</td>
    <td><input name="k_qty" type="number" step="0.01" min="0" value="${x.qty_per_unit ?? 1}" style="width:80px"></td><td><button type="button" class="link" data-del>Sil</button></td></tr>`;
  const { root, close } = modal(p ? `Ürün Kartını Düzenle — ${p.sku}` : 'Yeni Ürün Kartı', `<div class="form">
    <label><span class="req">Ürün kodu</span><input name="sku" value="${esc(p?.sku || '')}" ${p ? 'disabled' : ''} placeholder="ör. 176_B_D2"></label>
    <label class="full"><span class="req">Ürün adı</span><input name="name" value="${esc(p?.name || '')}"></label>
    <label><span class="req">Kategori</span><input name="category" list="dl-cats" value="${esc(p?.category || '')}"><datalist id="dl-cats">${[...new Set(products.map(x => x.category))].map(c => `<option>${esc(c)}</option>`).join('')}</datalist></label>
    <label>Renk<input name="color" value="${esc(p?.color || '')}"></label><label>Ölçü (GxDxY cm)<input name="dimensions" value="${esc(p?.dimensions || '')}"></label>
    <label>Koli sayısı<input name="package_count" type="number" min="1" value="${p?.package_count || 1}"></label><label>Barkod<input name="barcode" value="${esc(p?.barcode || '')}"></label>
    <label class="full">Not (plaka verimi vb.)<input name="notes" value="${esc(p?.notes || '')}"></label></div>
    <datalist id="dl-parts">${parts.map(x => `<option value="${esc(x.code)}">${esc(x.name)} — ${dimTxt(x.length_mm, x.width_mm)}</option>`).join('')}</datalist>
    <datalist id="dl-mats">${materials.map(m => `<option value="${esc(m.code)}">${esc(m.name)} (${esc(m.unit)})</option>`).join('')}</datalist>
    <h3 style="margin-top:14px">Parçalar</h3>
    <p class="small muted">Daha önce tanımlanmış parçaları kodundan seçebilir, başka bir ürünün tüm parçalarını kopyalayabilir veya yeni parça kartı açabilirsiniz.</p>
    <table><thead><tr><th>Parça</th><th>Ad</th><th>Adet / ürün</th><th></th></tr></thead><tbody id="prt">${(p?.parts || []).map(partRow).join('') || partRow()}</tbody></table>
    <div class="row" style="margin-top:6px"><button type="button" id="addP">+ Satır</button><button type="button" id="newPart">+ Yeni Parça Kartı</button>
      <input id="copyFrom" list="dl-prods" placeholder="Parçalarını kopyalamak için ürün kodu…" style="width:250px"><button type="button" id="copyBtn">Parçaları Kopyala</button>
      <datalist id="dl-prods">${products.filter(x => x.part_count).map(x => `<option value="${esc(x.sku)}">${esc(x.name)}</option>`).join('')}</datalist></div>
    <h3 style="margin-top:14px">Paketleme Malzemeleri (karton, hırdavat, aparat)</h3>
    <table><thead><tr><th>Malzeme</th><th>Ad</th><th>Miktar / ürün</th><th></th></tr></thead><tbody id="pck">${(p?.packaging || []).map(packRow).join('') || packRow()}</tbody></table>
    <button type="button" id="addK" style="margin-top:6px">+ Satır</button>`,
  { wide: true, buttons: [{ text: 'Vazgeç' }, { text: 'Kaydet', cls: 'pri', onClick: async r => {
    const f = formData(r);
    const pByCode = new Map(parts.map(x => [x.code.toLocaleUpperCase('tr'), x]));
    const mByCode = new Map(materials.map(x => [x.code.toLocaleUpperCase('tr'), x]));
    const prow = $$('#prt tr', r).map(tr => [$('[name=r_part]', tr).value.trim(), $('[name=r_qty]', tr).value]).filter(([c]) => c);
    const krow = $$('#pck tr', r).map(tr => [$('[name=k_mat]', tr).value.trim(), $('[name=k_qty]', tr).value]).filter(([c]) => c);
    const bad = [...prow.filter(([c]) => !pByCode.has(c.toLocaleUpperCase('tr'))).map(([c]) => `Parça bulunamadı: ${c}`), ...krow.filter(([c]) => !mByCode.has(c.toLocaleUpperCase('tr'))).map(([c]) => `Malzeme bulunamadı: ${c}`)];
    if (bad.length) throw new Error(bad.join('\n'));
    const body = { ...f, parts: prow.map(([c, q]) => ({ part_id: pByCode.get(c.toLocaleUpperCase('tr')).id, qty: q })), packaging: krow.map(([c, q]) => ({ material_id: mByCode.get(c.toLocaleUpperCase('tr')).id, qty_per_unit: q })) };
    if (p) await api('PUT', `/api/products/${p.id}`, body); else await POST('/api/products', body);
    toast('Ürün kartı kaydedildi.', 'ok'); router();
  } }] });
  const info = () => {
    $$('#prt tr', root).forEach(tr => { const x = parts.find(y => y.code.toLocaleUpperCase('tr') === $('[name=r_part]', tr).value.trim().toLocaleUpperCase('tr')); $('[data-pinfo]', tr).textContent = x ? `${x.name} — ${dimTxt(x.length_mm, x.width_mm)} — ${x.route || ''}` : ''; });
    $$('#pck tr', root).forEach(tr => { const x = materials.find(y => y.code.toLocaleUpperCase('tr') === $('[name=k_mat]', tr).value.trim().toLocaleUpperCase('tr')); $('[data-minfo]', tr).textContent = x ? `${x.name} (${x.unit})` : ''; });
  };
  root.addEventListener('input', debounce(info, 200));
  root.addEventListener('click', e => { if (e.target.dataset.del !== undefined) e.target.closest('tr').remove(); });
  $('#addP', root).onclick = () => $('#prt', root).insertAdjacentHTML('beforeend', partRow());
  $('#addK', root).onclick = () => $('#pck', root).insertAdjacentHTML('beforeend', packRow());
  $('#copyBtn', root).onclick = async () => {
    const src = products.find(x => x.sku.toLocaleUpperCase('tr') === $('#copyFrom', root).value.trim().toLocaleUpperCase('tr'));
    if (!src) return toast('Kopyalanacak ürün bulunamadı.', 'bad');
    const d = await GET(`/api/products/${src.id}`);
    $$('#prt tr', root).forEach(tr => { if (!$('[name=r_part]', tr).value.trim()) tr.remove(); });
    $('#prt', root).insertAdjacentHTML('beforeend', d.parts.map(partRow).join(''));
    if (!$$('#pck tr', root).some(tr => $('[name=k_mat]', tr).value.trim())) { $('#pck', root).innerHTML = d.packaging.map(packRow).join('') || packRow(); }
    toast(`${src.sku} ürününün ${d.parts.length} parçası eklendi.`, 'ok');
  };
  $('#newPart', root).onclick = () => partEditor(null, materials, created => {
    parts.push(created);
    $('#dl-parts', root).insertAdjacentHTML('beforeend', `<option value="${esc(created.code)}">${esc(created.name)}</option>`);
    const empty = $$('#prt tr', root).find(tr => !$('[name=r_part]', tr).value.trim());
    if (empty) $('[name=r_part]', empty).value = created.code; else $('#prt', root).insertAdjacentHTML('beforeend', partRow({ code: created.code, name: created.name }));
    info();
  });
  info();
  return close;
}

async function importRecipesDialog() {
  const mats = await GET('/api/materials');
  const opts = type => `<option value="">Otomatik: genel ${type === 'LEVHA' ? 'sunta' : 'PVC bant'} kartı oluştur</option>` + mats.filter(m => m.type === type).map(m => `<option value="${m.id}">${esc(m.code)} — ${esc(m.name)}</option>`).join('');
  const { root } = modal('Reçete Excel\'ini İçe Aktar', `
    <p>Fabrika reçete dosyanızı yükleyin. <b>Her sayfa bir ürün</b> olarak okunur:</p>
    <ul class="small"><li>Sayfa adı → ürün kodu, 2. satırdaki başlık → ürün adı</li>
      <li><b>AÇIKLAMA / BOY / EN / ADET</b> → parça kartı ve ürün başına adet (sunta m² boy × en'den hesaplanır)</li>
      <li><b>UZUN / KISA</b> kolonlarında işaret varsa → bantlama (bant metresi kenarlardan hesaplanır)</li>
      <li><b>DELİK</b> = VAR veya CNC → parça CNC'ye gider; YOK / HAZIR / boş → gitmez</li>
      <li><b>KOLİ ÖLÇÜSÜ, PETEK KARTON, hırdavat listesi</b> → paketleme malzemeleri</li>
      <li>"1 PLAKA 3 TAKIM" gibi açıklamalar ürün notuna yazılır; adında İPTAL geçen sayfalar atlanır.</li></ul>
    <p class="small muted">Mevcut ürünlerin reçetesi güncellenir (çoğaltılmaz). Değişiklik yalnızca yeni açılacak iş emirlerini etkiler.</p>
    <div class="form"><label class="full"><span class="req">Reçete dosyası (.xlsx)</span><input type="file" name="file" accept=".xlsx"></label>
      <label>Parçaların levhası<select name="board_material_id">${opts('LEVHA')}</select></label>
      <label>Parçaların bandı<select name="band_material_id">${opts('BANT')}</select></label></div><div id="impRes"></div>`,
  { wide: true, buttons: [{ text: 'Kapat' }, { text: 'İçe Aktar', cls: 'pri', onClick: async r => {
    const file = $('[name=file]', r).files[0]; if (!file) throw new Error('Lütfen reçete dosyasını seçin.');
    const fd = new FormData(); fd.append('file', file);
    for (const k of ['board_material_id', 'band_material_id']) if ($(`[name=${k}]`, r).value) fd.append(k, $(`[name=${k}]`, r).value);
    const res = await api('POST', '/api/products/import-recipes', fd);
    $('#impRes', r).innerHTML = `<div class="alert ok">✔ ${res.sheets} sayfa işlendi: <b>${res.products_created}</b> yeni, <b>${res.products_updated}</b> güncellenen ürün · <b>${res.parts}</b> parça · <b>${res.materials_created}</b> yeni malzeme kartı.</div>
      ${res.warnings.length ? `<div class="alert warn">Kontrol edilmesi gerekenler (${res.warnings.length}):\n${esc(res.warnings.join('\n'))}</div>` : ''}`;
    $('[data-b="1"]', r).disabled = true;
    return false;
  } }] });
  root.addEventListener('click', e => { if (e.target.closest('[data-x]') || e.target.dataset.b === '0') router(); });
}

// ============ PARÇA KARTLARI ============
async function pageParts(view) {
  const canEdit = ['YONETICI', 'PLANLAMA'].includes(S.user.role);
  view.innerHTML = `<div class="card"><div class="row"><input id="q" placeholder="Parça kodu veya adı ara…" style="width:280px"><span class="muted small" id="cnt"></span>
    <span class="spacer"></span>${canEdit ? '<button class="pri" id="np">+ Yeni Parça Kartı</button>' : ''}</div>
    <p class="small muted">Parça kartları ürünler arasında ortak kullanılabilir. Her parçanın kendi rotası (Ebatlama → Bantlama → CNC) ve malzeme tüketimi vardır.</p></div>
    <div class="card"><div class="table-wrap" id="pl"></div></div>`;
  const load = async () => {
    const rows = await GET(`/api/parts?q=${encodeURIComponent($('#q').value)}`);
    $('#cnt').textContent = `${rows.length} parça`;
    $('#pl').innerHTML = `<table><thead><tr><th>Parça Kodu</th><th>Parça</th><th>Boy x En (mm)</th><th>Bant</th><th>Delik</th><th>Rota</th><th class="num">Kullanıldığı ürün</th></tr></thead><tbody>
      ${rows.map(x => `<tr data-id="${x.id}" style="cursor:pointer"><td class="mono"><b>${esc(x.code)}</b></td><td>${esc(x.name)}</td><td class="nowrap">${dimTxt(x.length_mm, x.width_mm)}</td>
      <td>${edgeTr(x.edges)}</td><td>${esc(x.hole || '')}</td><td class="small">${esc(x.route || '')}</td><td class="num">${x.used_count > 1 ? `<span class="badge b-pri">${x.used_count} ürün</span>` : x.used_count}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">Parça yok</td></tr>'}</tbody></table>`;
    $$('#pl tr[data-id]').forEach(tr => tr.onclick = async () => partEditor(await GET(`/api/parts/${tr.dataset.id}`), await GET('/api/materials'), load, !canEdit));
  };
  $('#q').oninput = debounce(load);
  if (canEdit) $('#np').onclick = async () => partEditor(null, await GET('/api/materials'), load);
  await load();
}

function partEditor(p, materials, onSaved, readOnly = false) {
  const mat = (st, type) => p?.materials?.find(m => m.station_code === st && m.type === type);
  const board = mat('EBATLAMA', 'LEVHA'), band = mat('BANTLAMA', 'BANT');
  const extra = (p?.materials || []).filter(m => m !== board && m !== band);
  const sel = (type, cur) => `<option value="">— yok —</option>` + materials.filter(m => m.type === type).map(m => `<option value="${m.id}" ${cur?.material_id === m.id ? 'selected' : ''}>${esc(m.code)} — ${esc(m.name)}</option>`).join('');
  const exRow = (x = {}) => `<tr><td><select name="x_mat"><option value="">—</option>${materials.map(m => `<option value="${m.id}" ${x.material_id === m.id ? 'selected' : ''}>${esc(m.code)} — ${esc(m.name)} (${esc(m.unit)})</option>`).join('')}</select></td>
    <td><select name="x_st">${['EBATLAMA', 'BANTLAMA', 'CNC'].map(s => `<option value="${s}" ${x.station_code === s ? 'selected' : ''}>${stName(s)}</option>`).join('')}</select></td>
    <td><input name="x_qty" type="number" step="0.01" min="0" value="${x.qty_per_part ?? ''}" style="width:80px"></td><td><button type="button" class="link" data-del>Sil</button></td></tr>`;
  const edges = new Set(p?.edges || []), route = new Set(p?.route || ['EBATLAMA', 'BANTLAMA', 'CNC']);
  const { root } = modal(p ? `Parça Kartı — ${p.code}` : 'Yeni Parça Kartı', `<div class="form">
    <label><span class="req">Parça kodu</span><input name="code" value="${esc(p?.code || '')}"></label><label class="full"><span class="req">Parça adı</span><input name="name" value="${esc(p?.name || '')}" placeholder="ör. SOL YAN"></label>
    <label>Boy (mm)<input name="length_mm" type="number" value="${p?.length_mm ?? ''}"></label><label>En (mm)<input name="width_mm" type="number" value="${p?.width_mm ?? ''}"></label>
    <label>Delik<select name="hole">${['', 'VAR', 'CNC', 'YOK', 'HAZIR'].map(h => `<option ${p?.hole === h || (!p?.hole && !h) ? 'selected' : ''}>${h}</option>`).join('')}</select></label>
    <label class="full">Not<input name="notes" value="${esc(p?.notes || '')}"></label></div>
    <h3 style="margin-top:12px">Bantlı Kenarlar</h3><div class="row">${[['U1', 'Uzun 1'], ['U2', 'Uzun 2'], ['K1', 'Kısa 1'], ['K2', 'Kısa 2']].map(([k, t]) => `<label style="flex-direction:row;align-items:center;gap:4px"><input type="checkbox" data-edge="${k}" ${edges.has(k) ? 'checked' : ''}> ${t}</label>`).join('')}</div>
    <h3 style="margin-top:12px">Üretim Rotası</h3><div class="row">${['EBATLAMA', 'BANTLAMA', 'CNC'].map(s => `<label style="flex-direction:row;align-items:center;gap:4px"><input type="checkbox" data-route="${s}" ${route.has(s) ? 'checked' : ''}> ${stName(s)}</label>`).join('')}</div>
    <h3 style="margin-top:12px">Malzeme</h3><div class="form">
      <label>Levha (Ebatlama)<select name="board_material_id">${sel('LEVHA', board)}</select></label><label>Kenar bandı (Bantlama)<select name="band_material_id">${sel('BANT', band)}</select></label>
      <div class="full small" id="calc"></div></div>
    <p class="small muted">Diğer malzemeler (ör. CNC'de çakılan kavela):</p>
    <table><tbody id="ex">${extra.map(exRow).join('')}</tbody></table><button type="button" id="addX">+ Malzeme</button>
    ${p?.used_in?.length ? `<h3 style="margin-top:12px">Kullanıldığı Ürünler (${p.used_in.length})</h3><p class="small">${p.used_in.map(u => `<span class="badge b-pri">${esc(u.sku)} ×${u.qty}</span>`).join(' ')}</p>
      <div class="alert warn small">Bu parçada yapılan değişiklik, parçayı kullanan tüm ürünlerin <b>yeni</b> iş emirlerini etkiler.</div>` : ''}`,
  { wide: true, buttons: readOnly ? [{ text: 'Kapat' }] : [{ text: 'Vazgeç' }, { text: 'Kaydet', cls: 'pri', onClick: async r => {
    const f = formData(r);
    const body = { ...f, edges: $$('[data-edge]', r).filter(c => c.checked).map(c => c.dataset.edge), route: $$('[data-route]', r).filter(c => c.checked).map(c => c.dataset.route),
      extra: $$('#ex tr', r).map(tr => ({ material_id: $('[name=x_mat]', tr).value, station_code: $('[name=x_st]', tr).value, qty_per_part: $('[name=x_qty]', tr).value })).filter(x => x.material_id) };
    const res = p ? await api('PUT', `/api/parts/${p.id}`, body) : await POST('/api/parts', body);
    toast('Parça kartı kaydedildi.', 'ok'); onSaved?.({ id: res.id, code: body.code.toUpperCase(), name: body.name, length_mm: body.length_mm, width_mm: body.width_mm, route: body.route.join(' → ') });
  } }] });
  const calc = () => {
    const L = +$('[name=length_mm]', root).value || 0, W = +$('[name=width_mm]', root).value || 0;
    const e = $$('[data-edge]', root).filter(c => c.checked).map(c => c.dataset.edge);
    const nU = e.filter(x => x[0] === 'U').length, nK = e.filter(x => x[0] === 'K').length;
    $('#calc', root).innerHTML = `Parça başına: sunta <b>${fmtN(L * W / 1e6)} m²</b> · bant <b>${fmtN((nU * L + nK * W) / 1000)} mt</b> (otomatik hesaplanır)`;
  };
  root.addEventListener('input', calc); root.addEventListener('change', calc); calc();
  $('#addX', root).onclick = () => $('#ex', root).insertAdjacentHTML('beforeend', exRow());
  $('#ex', root).onclick = e => { if (e.target.dataset.del !== undefined) e.target.closest('tr').remove(); };
}

// ============ HAMMADDE ============
async function pageMaterials(view) {
  const canDefine = ['YONETICI', 'PLANLAMA'].includes(S.user.role);
  const mats = await GET('/api/materials');
  const types = { LEVHA: 'Levha / Plaka', BANT: 'Kenar Bandı', AKSESUAR: 'Aksesuar', AMBALAJ: 'Ambalaj' };
  view.innerHTML = `<div class="card"><div class="row"><input id="q" placeholder="Malzeme ara…" style="width:240px">
    <select id="t"><option value="">Tüm tipler</option>${Object.entries(types).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
    <span class="spacer"></span>${canDefine ? '<button id="newM">+ Yeni Malzeme Tanımı</button>' : ''}</div></div>
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Kod</th><th>Malzeme</th><th>Tip</th><th>Renk / Kalınlık</th><th class="num">Stok</th><th class="num">Min.</th><th class="num">Açık lot</th><th></th></tr></thead><tbody id="ml"></tbody></table></div></div>`;
  const render = () => {
    const q = $('#q').value.toLocaleLowerCase('tr'), t = $('#t').value;
    $('#ml').innerHTML = mats.filter(m => (!t || m.type === t) && (!q || `${m.code} ${m.name}`.toLocaleLowerCase('tr').includes(q))).map(m => `<tr>
      <td class="mono"><b>${esc(m.code)}</b></td><td>${esc(m.name)}</td><td>${types[m.type]}</td><td>${esc([m.color, m.thickness].filter(Boolean).join(' / '))}</td>
      <td class="num">${m.stock_qty < m.min_stock ? `<span class="badge b-bad">${fmtN(m.stock_qty)}</span>` : fmtN(m.stock_qty)} ${esc(m.unit)}</td><td class="num">${fmtN(m.min_stock)}</td><td class="num">${m.open_lots}</td>
      <td class="nowrap"><button data-rcv="${m.id}" class="pri">+ Giriş</button> <button data-hist="${m.id}">Hareketler</button> <button data-adj="${m.id}">Sayım</button></td></tr>`).join('');
    $$('[data-rcv]').forEach(b => b.onclick = () => receiveDialog(mats.find(m => m.id == b.dataset.rcv)));
    $$('[data-hist]').forEach(b => b.onclick = () => materialHistory(mats.find(m => m.id == b.dataset.hist)));
    $$('[data-adj]').forEach(b => b.onclick = () => adjustDialog(mats.find(m => m.id == b.dataset.adj)));
  };
  $('#q').oninput = render; $('#t').onchange = render; render();
  if (canDefine) $('#newM').onclick = () => modal('Yeni Malzeme Tanımı', `<div class="form">
    <label><span class="req">Kod</span><input name="code"></label><label><span class="req">Ad</span><input name="name"></label>
    <label>Tip<select name="type">${Object.entries(types).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
    <label><span class="req">Birim</span><select name="unit"><option>m2</option><option>mt</option><option>adet</option><option>takım</option><option>kg</option></select></label>
    <label>Renk<input name="color"></label><label>Kalınlık<input name="thickness"></label><label>Minimum stok<input name="min_stock" type="number" value="0"></label></div>`,
  { buttons: [{ text: 'Vazgeç' }, { text: 'Kaydet', cls: 'pri', onClick: async r => { await POST('/api/materials', formData(r)); toast('Malzeme tanımlandı.', 'ok'); router(); } }] });
}

function receiveDialog(m) {
  modal(`Hammadde Girişi — ${m.code}`, `<p>${esc(m.name)} <span class="muted">(mevcut: ${fmtN(m.stock_qty)} ${esc(m.unit)})</span></p><div class="form">
    <label><span class="req">İrsaliye no</span><input name="waybill_no"></label><label><span class="req">Lot / parti no</span><input name="lot_no"></label>
    <label><span class="req">Tedarikçi</span><input name="supplier"></label><label><span class="req">Miktar (${esc(m.unit)})</span><input name="qty" type="number" step="0.01" min="0"></label>
    <label>Birim fiyat (₺)<input name="unit_price" type="number" step="0.01"></label></div>`,
  { buttons: [{ text: 'Vazgeç' }, { text: 'Girişi Kaydet', cls: 'pri', onClick: async r => { await POST(`/api/materials/${m.id}/receive`, formData(r)); toast('Hammadde girişi kaydedildi.', 'ok'); router(); } }] });
}
function adjustDialog(m) {
  modal(`Sayım Düzeltmesi — ${m.code}`, `<p>Sistem stoğu: <b>${fmtN(m.stock_qty)} ${esc(m.unit)}</b></p><div class="form">
    <label><span class="req">Sayılan miktar</span><input name="counted_qty" type="number" step="0.01"></label><label class="full"><span class="req">Açıklama</span><input name="note"></label></div>`,
  { buttons: [{ text: 'Vazgeç' }, { text: 'Düzelt', cls: 'warn', onClick: async r => { await POST(`/api/materials/${m.id}/adjust`, formData(r)); toast('Sayım düzeltmesi kaydedildi.', 'ok'); router(); } }] });
}
async function materialHistory(m) {
  const h = await GET(`/api/materials/${m.id}/history`);
  modal(`${m.code} — Lotlar ve Hareketler`, `<h3>Lotlar (FIFO sırası)</h3><div class="table-wrap" style="max-height:220px"><table><thead><tr><th>Giriş</th><th>Lot</th><th>İrsaliye</th><th>Tedarikçi</th><th class="num">Giren</th><th class="num">Kalan</th></tr></thead><tbody>
    ${h.lots.map(l => `<tr><td class="nowrap">${fmtDT(l.received_at)}</td><td class="mono">${esc(l.lot_no)}</td><td>${esc(l.waybill_no)}</td><td>${esc(l.supplier)}</td><td class="num">${fmtN(l.qty_in)}</td><td class="num">${fmtN(l.qty_remaining)}</td></tr>`).join('')}</tbody></table></div>
    <h3 style="margin-top:12px">Hareketler</h3><div class="table-wrap" style="max-height:300px"><table><thead><tr><th>Zaman</th><th>Tür</th><th>Lot</th><th>İş Emri</th><th>İstasyon</th><th class="num">Miktar</th><th>Açıklama</th><th>Kullanıcı</th></tr></thead><tbody>
    ${h.movements.map(x => `<tr><td class="nowrap">${fmtDT(x.created_at)}</td><td>${badge('mov', x.movement_type)}</td><td class="mono small">${esc(x.lot_no || '')}</td><td class="mono small">${esc(x.wo_no || '')}</td>
      <td>${esc(x.station_code ? stName(x.station_code) : '')}</td><td class="num">${fmtN(x.qty)}</td><td class="small">${esc(x.note || '')}</td><td>${esc(x.full_name || '')}</td></tr>`).join('')}</tbody></table></div>`, { wide: true });
}

// ============ MAMUL DEPO ============
async function pageWarehouse(view, params) {
  const tab = params.get('tab') || 'stok';
  view.innerHTML = `<div class="tabs">${[['stok', 'Stok Durumu'], ['kabul', 'Rafa Yerleştirme'], ['urun', 'Ürün / Barkod Sorgu']].map(([k, t]) => `<button data-tab="${k}" class="${k === tab ? 'active' : ''}">${t}</button>`).join('')}</div><div id="tab"></div>`;
  $$('[data-tab]').forEach(b => b.onclick = () => { location.hash = `#/depo?tab=${b.dataset.tab}`; });
  const el = $('#tab');
  if (tab === 'stok') {
    el.innerHTML = `<div class="card"><div class="row"><input id="q" placeholder="Model, renk, kod ara…" style="width:260px"><span class="spacer"></span><button id="xl">⬇ Excel'e Aktar</button></div></div><div class="card"><div class="table-wrap" id="sl"></div></div>`;
    const load = async () => {
      const rows = await GET(`/api/stock?q=${encodeURIComponent($('#q').value)}`);
      const cats = [...new Set(rows.map(r => r.category))];
      $('#sl').innerHTML = `<table><thead><tr><th>Ürün Kodu</th><th>Ürün</th><th>Renk / Varyant</th><th class="num">Depoda</th><th class="num">Sevk emrinde</th><th class="num">Serbest</th><th class="num">Siparişe ayrılan</th><th class="num">Siparişte bekleyen</th><th class="num">Rafa yerleşmeyi bekleyen</th><th>Raf adresleri</th></tr></thead><tbody>
      ${cats.map(c => `<tr><td colspan="10" style="background:#eef3f8"><b>${esc(c)}</b> — ${rows.filter(r => r.category === c).reduce((a, r) => a + r.on_hand, 0)} adet</td></tr>
        ${rows.filter(r => r.category === c).map(r => `<tr><td class="mono"><b>${esc(r.sku)}</b></td><td>${esc(r.name)}</td><td>${esc([r.color, r.variant].filter(Boolean).join(' / '))}</td>
        <td class="num"><b>${r.on_hand}</b></td><td class="num">${r.reserved || ''}</td><td class="num">${r.free === 0 ? '<span class="badge b-bad">0</span>' : r.free}</td>
        <td class="num">${r.reserved_orders ? `<span class="badge b-ok">${r.reserved_orders}</span>` : ''}</td><td class="num">${r.order_waiting > 0 ? `<span class="badge b-warn">${r.order_waiting}</span>` : ''}</td>
        <td class="num">${r.awaiting_stock_in ? `<span class="badge b-warn">${r.awaiting_stock_in}</span>` : ''}</td><td class="small">${esc(r.locations || '')}</td></tr>`).join('')}`).join('')}</tbody></table>`;
    };
    $('#q').oninput = debounce(load); $('#xl').onclick = () => download('/api/export/stock.xlsx', 'Mamul_Stok.xlsx');
    await load();
  } else if (tab === 'kabul') {
    const pending = [...await GET('/api/units?status=PAKETLENDI'), ...(await GET('/api/units?status=DEPODA&q=DEPO-GIRIS')).filter(u => u.location_code === 'DEPO-GIRIS')];
    el.innerHTML = `<div class="grid g2"><div class="card"><h3>Barkod Okutarak Rafa Yerleştir</h3><p class="small muted">Paketlemeden siparişe gitmeyen ürünler otomatik olarak stoğa (DEPO-GIRIS) girer; burada raf adresine yerleştirilir.</p>
      <div class="form"><label><span class="req">Raf / adres</span><select id="loc">${S.meta.locations.map(l => `<option>${esc(l.code)}</option>`).join('')}</select></label></div>
      <input class="scan" id="scan" placeholder="Ürün/koli barkodunu okutun (Enter)" style="width:100%;margin:12px 0">
      <div id="basket" class="small"></div>
      <div class="row end" style="margin-top:10px"><button id="clr">Temizle</button><button class="ok big" id="save">Rafa Yerleştir</button></div></div>
      <div class="card"><h3>Rafa Yerleşmeyi Bekleyenler (${pending.length})</h3>
      <div class="row" style="margin-bottom:8px"><button id="selAll">Tümünü sepete ekle</button></div>
      <div class="table-wrap" style="max-height:420px"><table><thead><tr><th>Barkod</th><th>Ürün</th><th>İş Emri</th><th>Paketleme</th><th></th></tr></thead><tbody>
      ${pending.map(u => `<tr><td class="mono">${esc(u.barcode)}</td><td>${esc(u.sku)}</td><td class="mono small">${esc(u.wo_no || '')}</td><td class="small">${fmtDT(u.packed_at)}</td><td><button class="link" data-add="${esc(u.barcode)}">Ekle</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">Bekleyen ürün yok</td></tr>'}
      </tbody></table></div></div></div>`;
    const basket = new Set();
    const draw = () => { $('#basket').innerHTML = basket.size ? `<b>${basket.size} ürün:</b> ${[...basket].map(b => `<span class="badge b-pri mono">${esc(b)}</span>`).join(' ')}` : '<span class="muted">Sepet boş</span>'; };
    const add = bc => {
      bc = bc.trim().toUpperCase(); if (!bc) return;
      if (!pending.some(u => u.barcode === bc)) return toast(`${bc}: rafa yerleşmeyi bekleyen ürünler arasında yok.`, 'bad');
      basket.add(bc); draw();
    };
    $('#scan').onkeydown = e => { if (e.key === 'Enter') { add(e.target.value); e.target.value = ''; } };
    $$('[data-add]').forEach(b => b.onclick = () => add(b.dataset.add));
    $('#selAll').onclick = () => { pending.forEach(u => basket.add(u.barcode)); draw(); };
    $('#clr').onclick = () => { basket.clear(); draw(); };
    $('#save').onclick = e => act(e.currentTarget, () => POST('/api/stock-in', { barcodes: [...basket], location_code: $('#loc').value }), r => `${r.count} ürün ${$('#loc').value} adresine alındı.`).then(router).catch(() => {});
    draw(); $('#scan').focus();
  } else {
    el.innerHTML = `<div class="card"><input class="scan" id="q" placeholder="Barkod, ürün kodu veya raf adresi ile ara" style="width:100%">
      <div class="row" style="margin-top:8px"><select id="st"><option value="">Tüm durumlar</option><option value="DEPODA">Depoda</option><option value="SIPARISE_AYRILDI">Siparişe ayrıldı</option><option value="SEVK_EDILDI">Sevk edildi</option><option value="PAKETLENDI">Paketlendi (eski)</option></select></div></div>
      <div class="card"><div class="table-wrap" id="ul"></div></div>`;
    const load = async () => {
      const rows = await GET(`/api/units?status=${$('#st').value}&q=${encodeURIComponent($('#q').value.trim())}`);
      $('#ul').innerHTML = `<table><thead><tr><th>Barkod</th><th>Ürün</th><th>Durum</th><th>Adres</th><th>İş Emri</th><th>Paketleme</th><th>Depo Girişi</th><th>Sevkiyat</th><th></th></tr></thead><tbody>
      ${rows.map(u => `<tr><td class="mono">${esc(u.barcode)}</td><td><b>${esc(u.sku)}</b><div class="small muted">${esc(u.name)}</div></td><td>${badge('unit', u.status)}</td><td>${esc(u.location_code || '')}</td>
        <td class="mono small">${esc(u.wo_no || '')}</td><td class="small nowrap">${fmtDT(u.packed_at)}</td><td class="small nowrap">${fmtDT(u.stocked_at)}</td>
        <td class="small">${u.ship_no ? `${esc(u.ship_no)}<br>${esc(u.customer_name)}<br>${fmtDT(u.shipped_at)}` : ''}</td>
        <td class="nowrap">${u.status === 'DEPODA' ? `<button class="link" data-mv="${esc(u.barcode)}">Adres değiştir</button> ` : ''}<button class="link" data-lb="${esc(u.barcode)}">Etiket</button></td></tr>`).join('') || '<tr><td colspan="9" class="muted">Kayıt yok</td></tr>'}</tbody></table>`;
      $$('[data-lb]').forEach(b => b.onclick = () => printLabels({ barcodes: [b.dataset.lb] }));
      $$('[data-mv]').forEach(b => b.onclick = () => modal(`Adres Değiştir — ${b.dataset.mv}`, `<label>Yeni adres<select name="location_code">${S.meta.locations.map(l => `<option>${esc(l.code)}</option>`).join('')}</select></label>`,
        { buttons: [{ text: 'Vazgeç' }, { text: 'Kaydet', cls: 'pri', onClick: async r => { await POST('/api/units/move', { barcode: b.dataset.mv, ...formData(r) }); toast('Adres güncellendi.', 'ok'); load(); } }] }));
    };
    $('#q').oninput = debounce(load); $('#st').onchange = load;
    await load();
  }
}

// ============ SEVKİYAT ============
async function pageShipments(view, params) {
  const tab = params.get('tab') || 'emirler';
  view.innerHTML = `<div class="tabs">${[['emirler', 'Açık Sevk Emirleri'], ['yeni', 'Hızlı Kargo Çıkışı'], ['gecmis', 'Sevkiyat Geçmişi']].map(([k, t]) => `<button data-tab="${k}" class="${k === tab ? 'active' : ''}">${t}</button>`).join('')}</div><div id="tab"></div>`;
  $$('[data-tab]').forEach(b => b.onclick = () => { location.hash = `#/sevkiyat?tab=${b.dataset.tab}`; });
  const el = $('#tab');
  if (tab === 'yeni') return shipmentForm(el);
  const isHist = tab === 'gecmis';
  const today = todayYmd();
  el.innerHTML = `<div class="card"><div class="row"><input id="q" placeholder="Müşteri, sipariş, irsaliye, takip no, ürün kodu, barkod…" style="width:340px">
    ${isHist ? `<label>Başlangıç<input type="date" id="from" value="${new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10)}"></label><label>Bitiş<input type="date" id="to" value="${today}"></label>
    <span class="spacer"></span><button id="xl">⬇ Excel'e Aktar</button>` : ''}</div></div><div class="card"><div class="table-wrap" id="sl"></div></div>`;
  const load = async () => {
    let url = `/api/shipments?status=${isHist ? 'CIKIS_YAPILDI' : 'EMIR'}&q=${encodeURIComponent($('#q').value)}`;
    if (isHist) url += `&from=${dayStartIso($('#from').value)}&to=${new Date(new Date(dayStartIso($('#to').value)).getTime() + 864e5).toISOString()}`;
    const rows = await GET(url);
    $('#sl').innerHTML = `<table><thead><tr><th>Sevk No</th><th>${isHist ? 'Çıkış Zamanı' : 'Plan Tarihi'}</th><th>Müşteri / Bayi</th><th>Kargo / Nakliye</th><th>Sipariş / İrsaliye</th><th>Ürünler</th><th class="num">Adet</th><th>Durum</th>${isHist ? '<th>Çıkışı Yapan</th>' : ''}</tr></thead><tbody>
    ${rows.map(s => `<tr data-id="${s.id}" style="cursor:pointer"><td class="mono">${esc(s.ship_no)}</td><td class="nowrap">${isHist ? fmtDT(s.shipped_at) : fmtD(s.planned_date)}</td>
      <td>${esc(s.customer_name)}<div class="small muted">${s.recipient_type === 'BAYI' ? 'Bayi' : 'Müşteri'}</div></td><td>${esc(s.carrier)}${s.tracking_no ? `<div class="small mono">${esc(s.tracking_no)}</div>` : ''}${s.vehicle_plate ? `<div class="small">${esc(s.vehicle_plate)}</div>` : ''}</td>
      <td class="small">${esc(s.order_no || '-')}<br>${esc(s.waybill_no || '')}</td><td class="small">${esc(s.items)}</td><td class="num">${s.total_qty}</td><td>${badge('ship', s.status)}</td>${isHist ? `<td class="small">${esc(s.shipped_by_name || '')}</td>` : ''}</tr>`).join('')
      || `<tr><td colspan="9" class="muted">${isHist ? 'Bu aralıkta sevkiyat yok' : 'Açık sevk emri yok'}</td></tr>`}</tbody></table>`;
    $$('#sl tr[data-id]').forEach(tr => tr.onclick = () => shipmentDetail(tr.dataset.id, load));
  };
  $('#q').oninput = debounce(load);
  if (isHist) {
    $('#from').onchange = load; $('#to').onchange = load;
    $('#xl').onclick = () => download(`/api/export/shipments.xlsx?from=${dayStartIso($('#from').value)}&to=${new Date(new Date(dayStartIso($('#to').value)).getTime() + 864e5).toISOString()}`, 'Sevkiyat_Gecmisi.xlsx');
  }
  await load();
}

async function shipmentForm(el) {
  const stock = await GET('/api/stock');
  const opts = stock.map(p => `<option value="${p.id}" data-free="${p.free}">${esc(p.sku)} — ${esc(p.name)} (serbest: ${p.free})</option>`).join('');
  const lineRow = () => `<tr><td><select name="l_p" style="width:100%"><option value="">— ürün seçin —</option>${opts}</select></td><td><input name="l_q" type="number" min="1" value="1" style="width:90px"></td><td class="small" data-free></td><td><button type="button" class="link" data-del>Sil</button></td></tr>`;
  el.innerHTML = `<div class="card"><h3>Kargo / Sevkiyat Çıkış Formu</h3><div class="form" id="hdr">
    <label>Alıcı türü<select name="recipient_type"><option value="MUSTERI">Müşteri</option><option value="BAYI">Bayi</option></select></label>
    <label><span class="req">Müşteri / bayi adı</span><input name="customer_name" list="custs"><datalist id="custs">${S.meta.customers.map(c => `<option>${esc(c)}</option>`).join('')}</datalist></label>
    <label><span class="req">Kargo / nakliye firması</span><input name="carrier" list="carr"><datalist id="carr">${S.meta.carriers.map(c => `<option>${esc(c)}</option>`).join('')}</datalist></label>
    <label>Kargo takip no<input name="tracking_no"></label><label>İrsaliye no<input name="waybill_no"></label><label>Sipariş no<input name="order_no"></label>
    <label>Araç plakası<input name="vehicle_plate"></label><label>Şoför<input name="driver_name"></label><label>Planlanan tarih<input type="date" name="planned_date" value="${todayYmd()}"></label>
    <label class="full">Teslimat adresi<input name="address"></label><label class="full">Not<input name="notes"></label></div>
    <h3 style="margin-top:14px">Ürünler</h3><table><thead><tr><th>Ürün</th><th>Adet</th><th>Stok</th><th></th></tr></thead><tbody id="lines">${lineRow()}</tbody></table>
    <button type="button" id="addL" style="margin-top:6px">+ Ürün ekle</button>
    <h3 style="margin-top:14px">Barkod Okutma (opsiyonel)</h3>
    <p class="small muted">Okutulan barkodlar çıkışta öncelikli kullanılır; okutulmayan adetler en eski depo girişinden (FIFO) otomatik seçilir.</p>
    <input class="scan" id="scan" placeholder="Çıkan ürün barkodunu okutun (Enter)" style="width:100%"><div id="scanned" class="small" style="margin-top:6px"></div>
    <div class="row end" style="margin-top:14px"><button id="asOrder">Sevk Emri Olarak Kaydet</button><button class="ok big" id="shipNow">🚚 Kargo Çıkışını Onayla</button></div></div>`;
  const scanned = new Map();
  const drawScanned = () => { $('#scanned').innerHTML = [...scanned.keys()].map(b => `<span class="badge b-pri mono">${esc(b)}</span>`).join(' '); };
  const bind = () => $$('#lines tr').forEach(tr => {
    const s = $('[name=l_p]', tr), q = $('[name=l_q]', tr);
    const upd = () => { const free = +s.selectedOptions[0]?.dataset.free || 0; $('[data-free]', tr).innerHTML = s.value ? (+q.value > free ? `<span class="badge b-bad">Yetersiz: serbest ${free}</span>` : `<span class="badge b-ok">Serbest ${free}</span>`) : ''; };
    s.onchange = upd; q.oninput = upd;
  });
  bind();
  $('#addL').onclick = () => { $('#lines').insertAdjacentHTML('beforeend', lineRow()); bind(); };
  $('#lines').onclick = e => { if (e.target.dataset.del !== undefined && $$('#lines tr').length > 1) e.target.closest('tr').remove(); };
  $('#scan').onkeydown = async e => {
    if (e.key !== 'Enter') return;
    const bc = e.target.value.trim().toUpperCase(); e.target.value = '';
    if (!bc) return;
    const [u] = await GET(`/api/units?q=${encodeURIComponent(bc)}`);
    if (!u || u.barcode !== bc) return toast(`${bc}: barkod bulunamadı.`, 'bad');
    if (u.status !== 'DEPODA') return toast(`${bc}: depoda değil (${LBL.unit[u.status][0]}).`, 'bad');
    if (scanned.has(bc)) return toast(`${bc} zaten okutuldu.`, 'bad');
    scanned.set(bc, u.product_id); drawScanned();
    // okutulan ürünü satırlara otomatik ekle; satır adedi en az okutulan adet kadar olur
    let tr = $$('#lines tr').find(t => $('[name=l_p]', t).value == u.product_id);
    if (!tr) {
      tr = $$('#lines tr').find(t => !$('[name=l_p]', t).value);
      if (!tr) { $('#lines').insertAdjacentHTML('beforeend', lineRow()); bind(); tr = $$('#lines tr').pop(); }
      $('[name=l_p]', tr).value = u.product_id; $('[name=l_q]', tr).value = 0;
    }
    const q = $('[name=l_q]', tr);
    const cnt = [...scanned.values()].filter(p => p == u.product_id).length;
    q.value = Math.max(+q.value || 0, cnt); q.dispatchEvent(new Event('input'));
    toast(`${bc} okutuldu (${u.sku}: ${cnt}).`);
  };
  const collect = () => ({
    header: formData($('#hdr')),
    lines: $$('#lines tr').map(tr => ({ product_id: $('[name=l_p]', tr).value, qty: $('[name=l_q]', tr).value })).filter(l => l.product_id),
    barcodes: [...scanned.keys()],
  });
  $('#asOrder').onclick = e => act(e.currentTarget, () => POST('/api/shipments', collect()), 'Sevk emri oluşturuldu.').then(() => { location.hash = '#/sevkiyat?tab=emirler'; }).catch(() => {});
  $('#shipNow').onclick = async e => {
    const btn = e.currentTarget;
    const body = collect();
    if (!await confirmBox('Kargo Çıkışı', `${body.header.customer_name || '?'} — ${body.header.carrier || '?'}\n${body.lines.reduce((a, l) => a + (+l.qty || 0), 0)} adet ürün depodan düşülecek. Onaylıyor musunuz?`, 'Çıkışı Onayla', 'ok')) return;
    act(btn, () => POST('/api/shipments', { ...body, confirm_now: true }), 'Kargo çıkışı yapıldı, stok güncellendi.').then(() => { location.hash = '#/sevkiyat?tab=gecmis'; }).catch(() => {});
  };
}

async function shipmentDetail(id, onChange) {
  const s = await GET(`/api/shipments/${id}`);
  const canShip = ['YONETICI', 'DEPO'].includes(S.user.role);
  const { root } = modal(`${s.ship_no} — ${s.customer_name}`, `
    <div class="row">${badge('ship', s.status)}<span class="muted">Oluşturan: ${esc(s.created_by_name || '')} · ${fmtDT(s.created_at)}</span></div>
    <table style="margin-top:10px"><tbody>
      <tr><th>Alıcı</th><td>${esc(s.customer_name)} (${s.recipient_type === 'BAYI' ? 'Bayi' : 'Müşteri'})</td><th>Kargo / Nakliye</th><td>${esc(s.carrier)}</td></tr>
      <tr><th>Sipariş No</th><td>${esc(s.order_no || '-')}</td><th>İrsaliye No</th><td>${esc(s.waybill_no || '-')}</td></tr>
      <tr><th>Takip No</th><td>${esc(s.tracking_no || '-')}</td><th>Plaka / Şoför</th><td>${esc([s.vehicle_plate, s.driver_name].filter(Boolean).join(' / ') || '-')}</td></tr>
      <tr><th>Plan Tarihi</th><td>${fmtD(s.planned_date) || '-'}</td><th>Çıkış</th><td>${s.shipped_at ? `${fmtDT(s.shipped_at)} — ${esc(s.shipped_by_name || '')}` : '-'}</td></tr>
      ${s.address ? `<tr><th>Adres</th><td colspan="3">${esc(s.address)}</td></tr>` : ''}${s.notes ? `<tr><th>Not</th><td colspan="3">${esc(s.notes)}</td></tr>` : ''}
    </tbody></table>
    <h3 style="margin-top:12px">Ürünler</h3><table><thead><tr><th>Ürün Kodu</th><th>Ürün</th><th class="num">Adet</th><th class="num">Koli</th>${s.status === 'EMIR' ? '<th class="num">Depoda</th>' : ''}</tr></thead><tbody>
    ${s.lines.map(l => `<tr><td class="mono">${esc(l.sku)}</td><td>${esc(l.name)}</td><td class="num">${l.qty}</td><td class="num">${l.qty * l.package_count}</td>
      ${s.status === 'EMIR' ? `<td class="num">${l.on_hand < l.qty ? `<span class="badge b-bad">${l.on_hand}</span>` : l.on_hand}</td>` : ''}</tr>`).join('')}</tbody></table>
    ${s.units.length ? `<h3 style="margin-top:12px">Çıkan Ürün Barkodları (${s.units.length})</h3><div class="small">${s.units.map(u => `<span class="badge mono">${esc(u.barcode)} (${esc(u.location_code || '')})</span>`).join(' ')}</div>` : ''}
    ${s.status === 'EMIR' && canShip ? `<h3 style="margin-top:12px">Çıkış Bilgileri</h3><div class="form" id="cf">
      <label>Takip no<input name="tracking_no" value="${esc(s.tracking_no || '')}"></label><label>İrsaliye no<input name="waybill_no" value="${esc(s.waybill_no || '')}"></label>
      <label>Plaka<input name="vehicle_plate" value="${esc(s.vehicle_plate || '')}"></label><label>Şoför<input name="driver_name" value="${esc(s.driver_name || '')}"></label>
      <label class="full">Okutulan barkodlar (opsiyonel, her satıra bir barkod)<textarea name="barcodes" rows="3"></textarea></label></div>` : ''}`,
  { wide: true, buttons: [
    ...(s.status === 'EMIR' ? [{ text: 'Emri İptal Et', cls: 'bad', onClick: async () => { const reason = prompt('İptal nedeni:'); if (!reason) return false; await POST(`/api/shipments/${id}/cancel`, { reason }); toast('Sevk emri iptal edildi.', 'ok'); onChange?.(); } }] : []),
    ...(s.status === 'EMIR' && canShip ? [{ text: '🚚 Kargo Çıkışını Onayla', cls: 'ok', onClick: async r => {
      const f = formData($('#cf', r)); f.barcodes = f.barcodes.split(/\s+/).filter(Boolean);
      const res = await POST(`/api/shipments/${id}/confirm`, f); toast(`Çıkış yapıldı: ${res.units} adet ürün depodan düşüldü.`, 'ok'); onChange?.();
    } }] : []),
    { text: 'Yazdır', onClick: () => { printShipment(s); return false; } },
    { text: 'Kapat' }] });
  return root;
}

function printShipment(s) {
  const w = window.open('', '_blank', 'width=900,height=700');
  if (!w) return toast('Açılır pencere engellendi.', 'bad');
  w.document.write(`<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><title>${esc(s.ship_no)}</title><style>body{font-family:Arial;padding:20px}table{width:100%;border-collapse:collapse}td,th{border:1px solid #999;padding:6px;text-align:left}</style></head><body>
    <h2>${esc(S.meta.factory)} — Sevk Föyü ${esc(s.ship_no)}</h2>
    <p>Alıcı: <b>${esc(s.customer_name)}</b><br>Kargo/Nakliye: ${esc(s.carrier)} ${esc(s.tracking_no || '')} ${esc(s.vehicle_plate || '')}<br>Sipariş: ${esc(s.order_no || '-')} · İrsaliye: ${esc(s.waybill_no || '-')}<br>
    Durum: ${LBL.ship[s.status][0]} ${s.shipped_at ? '· Çıkış: ' + fmtDT(s.shipped_at) : ''}<br>${esc(s.address || '')}</p>
    <table><tr><th>Ürün Kodu</th><th>Ürün</th><th>Adet</th><th>Koli</th></tr>${s.lines.map(l => `<tr><td>${esc(l.sku)}</td><td>${esc(l.name)}</td><td>${l.qty}</td><td>${l.qty * l.package_count}</td></tr>`).join('')}</table>
    ${s.units.length ? `<p style="font-size:11px">Barkodlar: ${s.units.map(u => esc(u.barcode)).join(', ')}</p>` : ''}
    <p style="margin-top:40px">Teslim Eden: ____________________ &nbsp;&nbsp;&nbsp; Teslim Alan: ____________________</p><script>print()<\/script></body></html>`);
  w.document.close();
}

// ============ SİPARİŞLER ============
const ORD_ST = { ACIK: ['Açık', 'b-warn'], TAMAMLANDI: ['Tamamlandı', 'b-ok'], IPTAL: ['İptal', 'b-bad'] };
const ordBadge = s => `<span class="badge ${ORD_ST[s][1]}">${ORD_ST[s][0]}</span>`;

async function pageOrders(view) {
  view.innerHTML = `<div class="card"><div class="row"><input id="q" placeholder="Sipariş no, müşteri veya ürün kodu…" style="width:300px">
    <select id="st"><option value="">Tüm siparişler</option><option value="ACIK" selected>Açık</option><option value="TAMAMLANDI">Tamamlandı</option><option value="IPTAL">İptal</option></select>
    <span class="spacer"></span><button class="pri" id="no">+ Yeni Sipariş</button></div>
    <p class="small muted">Sipariş açılınca depodaki serbest stok hemen siparişe ayrılır. Eksik kalan kısım, paketleme tamamlandıkça otomatik olarak bu siparişe yönlenir (termin sırasına göre). Fazla üretim mamul depoya girer.</p></div>
    <div class="card"><div class="table-wrap" id="ol"></div></div>`;
  const load = async () => {
    const rows = await GET(`/api/orders?status=${$('#st').value}&q=${encodeURIComponent($('#q').value)}`);
    $('#ol').innerHTML = `<table><thead><tr><th>Sipariş No</th><th>Müşteri / Bayi</th><th>Termin</th><th>Ürünler</th><th class="num">Toplam</th><th class="num">Ayrılan (sevke hazır)</th><th class="num">Sevk edilen</th><th class="num">Üretimden bekleyen</th><th>Durum</th></tr></thead><tbody>
      ${rows.map(o => `<tr data-id="${o.id}" style="cursor:pointer"><td class="mono"><b>${esc(o.order_no)}</b></td><td>${esc(o.customer_name)}<div class="small muted">${esc(o.carrier || '')}</div></td>
      <td class="nowrap">${o.due_date && o.due_date < todayYmd() && o.status === 'ACIK' ? `<span class="badge b-bad">${fmtD(o.due_date)}</span>` : fmtD(o.due_date)}</td><td class="small">${esc(o.items)}</td>
      <td class="num">${o.total_qty}</td><td class="num">${o.reserved ? `<span class="badge b-ok">${o.reserved}</span>` : 0}</td><td class="num">${o.shipped}</td>
      <td class="num">${o.outstanding && o.status === 'ACIK' ? `<span class="badge b-warn">${o.outstanding}</span>` : 0}</td><td>${ordBadge(o.status)}</td></tr>`).join('') || '<tr><td colspan="9" class="muted">Sipariş yok</td></tr>'}</tbody></table>`;
    $$('#ol tr[data-id]').forEach(tr => tr.onclick = () => orderDetail(tr.dataset.id, load));
  };
  $('#q').oninput = debounce(load); $('#st').onchange = load;
  $('#no').onclick = () => newOrderDialog(load);
  await load();
}

async function newOrderDialog(onDone) {
  const stock = await GET('/api/stock');
  const row = () => `<tr><td><input name="o_p" list="dl-op" placeholder="Ürün kodu" style="width:220px"></td><td><input name="o_q" type="number" min="1" value="1" style="width:80px"></td><td class="small" data-inf></td><td><button type="button" class="link" data-del>Sil</button></td></tr>`;
  const { root } = modal('Yeni Sipariş', `<div class="form">
    <label>Sipariş no<input name="order_no" placeholder="Boş bırakılırsa otomatik"></label>
    <label>Alıcı türü<select name="recipient_type"><option value="MUSTERI">Müşteri</option><option value="BAYI">Bayi</option></select></label>
    <label><span class="req">Müşteri / bayi</span><input name="customer_name" list="dl-oc"><datalist id="dl-oc">${S.meta.customers.map(c => `<option>${esc(c)}</option>`).join('')}</datalist></label>
    <label>Kargo / nakliye<input name="carrier" list="dl-ocr"><datalist id="dl-ocr">${S.meta.carriers.map(c => `<option>${esc(c)}</option>`).join('')}</datalist></label>
    <label>Termin<input name="due_date" type="date"></label><label class="full">Adres<input name="address"></label><label class="full">Not<input name="notes"></label></div>
    <datalist id="dl-op">${stock.map(p => `<option value="${esc(p.sku)}">${esc(p.name)} — serbest stok ${p.free}</option>`).join('')}</datalist>
    <h3 style="margin-top:12px">Ürünler</h3><table><thead><tr><th>Ürün</th><th>Adet</th><th>Durum</th><th></th></tr></thead><tbody id="ols">${row()}</tbody></table>
    <button type="button" id="addO" style="margin-top:6px">+ Satır</button>`,
  { wide: true, buttons: [{ text: 'Vazgeç' }, { text: 'Siparişi Kaydet', cls: 'pri', onClick: async r => {
    const lines = $$('#ols tr', r).map(tr => ({ sku: $('[name=o_p]', tr).value.trim(), qty: $('[name=o_q]', tr).value })).filter(l => l.sku);
    const id = (await POST('/api/orders', { header: formData($('.form', r)), lines })).id;
    toast('Sipariş kaydedildi; depodaki serbest stok siparişe ayrıldı.', 'ok'); onDone?.(); orderDetail(id, onDone);
  } }] });
  const inf = () => $$('#ols tr', root).forEach(tr => {
    const p = stock.find(x => x.sku.toLocaleUpperCase('tr') === $('[name=o_p]', tr).value.trim().toLocaleUpperCase('tr')); const q = +$('[name=o_q]', tr).value || 0;
    $('[data-inf]', tr).innerHTML = !p ? '' : q <= p.free ? `<span class="badge b-ok">Depodan karşılanır (${p.free})</span>` : `<span class="badge b-warn">${p.free} depodan, ${q - p.free} üretimden</span>`;
  });
  root.addEventListener('input', inf);
  $('#addO', root).onclick = () => $('#ols', root).insertAdjacentHTML('beforeend', row());
  $('#ols', root).onclick = e => { if (e.target.dataset.del !== undefined && $$('#ols tr', root).length > 1) e.target.closest('tr').remove(); };
}

async function orderDetail(id, onChange) {
  const o = await GET(`/api/orders/${id}`);
  const canShip = ['YONETICI', 'DEPO'].includes(S.user.role);
  const open = o.status === 'ACIK';
  const reserved = o.lines.reduce((a, l) => a + l.reserved, 0);
  const { root, close } = modal(`Sipariş ${o.order_no} — ${o.customer_name}`, `
    <div class="row">${ordBadge(o.status)}<span class="muted">${o.recipient_type === 'BAYI' ? 'Bayi' : 'Müşteri'} · Kargo: ${esc(o.carrier || '-')} · Termin: ${fmtD(o.due_date) || '-'} · ${esc(o.created_by_name || '')} ${fmtDT(o.created_at)}</span></div>
    ${o.notes ? `<p class="small muted">${esc(o.notes)}</p>` : ''}
    <table style="margin-top:10px"><thead><tr><th>Ürün</th><th class="num">Sipariş</th><th class="num">Ayrılan (sevke hazır)</th><th class="num">Sevk edilen</th><th class="num">Üretimden bekleyen</th>${open ? '<th></th>' : ''}</tr></thead><tbody>
    ${o.lines.map(l => `<tr><td><b>${esc(l.sku)}</b><div class="small muted">${esc(l.name)}</div></td><td class="num">${l.qty}</td><td class="num">${l.reserved ? `<span class="badge b-ok">${l.reserved}</span>` : 0}</td>
      <td class="num">${l.shipped}</td><td class="num">${l.outstanding ? `<span class="badge b-warn">${l.outstanding}</span>` : 0}</td>
      ${open ? `<td>${l.outstanding && ['YONETICI', 'PLANLAMA'].includes(S.user.role) ? `<button class="link" data-wo="${l.product_id}" data-q="${l.outstanding}">İş emri aç</button>` : ''}</td>` : ''}</tr>`).join('')}</tbody></table>
    ${o.units.length ? `<h3 style="margin-top:12px">Siparişe Ayrılan / Sevk Edilen Ürünler (${o.units.length})</h3><div class="small">${o.units.map(u => `<span class="badge ${u.status === 'SEVK_EDILDI' ? 'b-pri' : 'b-ok'} mono" title="${esc(u.wo_no || '')} ${esc(u.location_code || '')}">${esc(u.barcode)}</span>`).join(' ')}</div>` : ''}
    ${o.shipments.length ? `<h3 style="margin-top:12px">Sevkiyatlar</h3><p class="small">${o.shipments.map(s => `${esc(s.ship_no)} — ${esc(s.carrier)} — ${fmtDT(s.shipped_at)}`).join('<br>')}</p>` : ''}
    ${open && canShip && reserved ? `<h3 style="margin-top:12px">Sevkiyat Bilgileri (${reserved} adet sevke hazır)</h3><div class="form" id="sf">
      <label>Kargo / nakliye<input name="carrier" value="${esc(o.carrier || '')}"></label><label>Takip no<input name="tracking_no"></label><label>İrsaliye no<input name="waybill_no"></label>
      <label>Plaka<input name="vehicle_plate"></label><label>Şoför<input name="driver_name"></label></div>` : ''}`,
  { wide: true, buttons: [
    ...(open ? [{ text: 'Siparişi İptal Et', cls: 'bad', onClick: async () => { const reason = prompt('İptal nedeni (ayrılan ürünler depoya geri döner):'); if (!reason) return false; await POST(`/api/orders/${id}/cancel`, { reason }); toast('Sipariş iptal edildi.', 'ok'); onChange?.(); } },
      { text: 'Depodan Ayır', onClick: async () => { const r = await POST(`/api/orders/${id}/allocate`); toast(r.count ? `${r.count} adet depodan siparişe ayrıldı.` : 'Depoda ayrılabilecek serbest ürün yok.', r.count ? 'ok' : ''); onChange?.(); orderDetail(id, onChange); } }] : []),
    ...(open && canShip && reserved ? [{ text: `🚚 ${reserved} Adedi Sevk Et`, cls: 'ok', onClick: async r => { await POST(`/api/orders/${id}/ship`, formData($('#sf', r))); toast('Sevkiyat yapıldı.', 'ok'); onChange?.(); orderDetail(id, onChange); } }] : []),
    { text: 'Kapat' }] });
  $$('[data-wo]', root).forEach(b => b.onclick = () => { close(); newWorkOrder(onChange, { product_id: b.dataset.wo, qty: b.dataset.q, due_date: o.due_date, notes: `Sipariş ${o.order_no} (${o.customer_name})` }); });
}

// ============ MUTABAKAT ============
async function pageReconcile(view, params) {
  const id = params.get('id');
  if (id) return reconcileDetail(view, id);
  const hist = await GET('/api/reconciliations');
  view.innerHTML = `<div class="grid g2"><div class="card"><h3>Günlük Sevk Listesini Yükle</h3>
    <div class="dropzone" id="dz">📄 Excel (.xlsx / .xls) veya .csv dosyasını buraya sürükleyin ya da <b>tıklayıp seçin</b><input type="file" id="file" accept=".xlsx,.xls,.csv" hidden><div id="fname" class="small muted" style="margin-top:8px"></div></div>
    <div class="row" style="margin-top:12px"><label>Sevk tarihi<input type="date" id="tdate" value="${todayYmd()}"></label><span class="spacer"></span>
    <button class="pri big" id="run" disabled>Karşılaştır</button></div><div id="err"></div></div>
    <div class="card"><h3>Excel Şablonu</h3><p>Zorunlu kolonlar: <b>Ürün Kodu</b> ve <b>Adet</b>. Opsiyonel: Model/Varyant, Müşteri/Bayi, Sipariş No, Kargo Firması.</p>
    <p class="small muted">Başlıklar Türkçe karakter ve büyük/küçük harften bağımsız tanınır (ör. "Stok Kodu", "SKU", "Miktar", "Çıkış Adedi"). Başlık satırı ilk 15 satırda olabilir; boş ve "Toplam" satırları yok sayılır.
    Aynı ürün birden çok satırda varsa stok <b>satır sırasına göre</b> dağıtılır.</p>
    <button id="tpl">⬇ Şablonu İndir (.xlsx)</button></div></div>
    <div class="card"><h3>Geçmiş Mutabakatlar</h3><div class="table-wrap"><table><thead><tr><th>No</th><th>Sevk Tarihi</th><th>Dosya</th><th class="num">Satır</th><th class="num">Talep</th><th class="num">Hazır</th><th class="num">Kısmi</th><th class="num">Yok</th><th class="num">Tanımsız</th><th>Yükleyen</th></tr></thead><tbody>
    ${hist.map(r => `<tr data-id="${r.id}" style="cursor:pointer"><td class="mono">${esc(r.rec_no)}</td><td>${fmtD(r.target_date)}</td><td>${esc(r.file_name)}</td><td class="num">${r.total_rows}</td><td class="num">${r.total_qty}</td>
      <td class="num"><span class="badge b-ok">${r.ready_count}</span></td><td class="num"><span class="badge b-warn">${r.partial_count}</span></td><td class="num"><span class="badge b-bad">${r.missing_count}</span></td><td class="num">${r.unknown_count}</td>
      <td class="small">${esc(r.uploaded_by_name || '')}<br>${fmtDT(r.created_at)}</td></tr>`).join('') || '<tr><td colspan="10" class="muted">Henüz mutabakat yok</td></tr>'}</tbody></table></div></div>`;
  $$('tr[data-id]').forEach(tr => tr.onclick = () => { location.hash = `#/mutabakat?id=${tr.dataset.id}`; });
  $('#tpl').onclick = () => download('/api/templates/sevk-listesi.xlsx', 'Gunluk_Sevk_Listesi_Sablon.xlsx');
  let file = null;
  const setFile = f => {
    if (!f) return;
    if (!/\.(xlsx|xls|csv)$/i.test(f.name)) { $('#err').innerHTML = `<div class="alert bad" style="margin-top:10px">Desteklenmeyen dosya türü: ${esc(f.name)}. Lütfen .xlsx, .xls veya .csv seçin.</div>`; return; }
    if (f.size > 10 * 1024 * 1024) { $('#err').innerHTML = '<div class="alert bad" style="margin-top:10px">Dosya 10 MB sınırını aşıyor.</div>'; return; }
    file = f; $('#fname').textContent = `${f.name} (${fmtN(f.size / 1024)} KB)`; $('#run').disabled = false; $('#err').innerHTML = '';
  };
  const dz = $('#dz');
  dz.onclick = () => $('#file').click();
  $('#file').onchange = e => setFile(e.target.files[0]);
  dz.ondragover = e => { e.preventDefault(); dz.classList.add('drag'); };
  dz.ondragleave = () => dz.classList.remove('drag');
  dz.ondrop = e => { e.preventDefault(); dz.classList.remove('drag'); setFile(e.dataTransfer.files[0]); };
  $('#run').onclick = async e => {
    const btn = e.currentTarget;
    const fd = new FormData(); fd.append('file', file); fd.append('target_date', $('#tdate').value);
    btn.disabled = true; btn.textContent = 'Karşılaştırılıyor…';
    try { const r = await api('POST', '/api/reconciliations', fd); location.hash = `#/mutabakat?id=${r.id}`; }
    catch (err) { $('#err').innerHTML = `<div class="alert bad" style="margin-top:10px">${esc(err.message)}</div>`; btn.disabled = false; btn.textContent = 'Karşılaştır'; }
  };
}

async function reconcileDetail(view, id) {
  const r = await GET(`/api/reconciliations/${id}`);
  const SL = S.meta.stage_labels;
  const where = l => Object.entries(l.pipeline.coverage || {}).map(([k, q]) => `<span class="badge ${k === 'NONE' ? 'b-bad' : 'b-pri'}">${esc(SL[k])}: ${q}</span>`).join(' ');
  const sum = (arr, k) => arr.reduce((a, x) => a + x[k], 0);
  const L = r.lines;
  const groups = { HAZIR: L.filter(l => l.status === 'HAZIR'), KISMI: L.filter(l => l.status === 'KISMI'), EKSIK: L.filter(l => l.status === 'YOK' || l.status === 'TANIMSIZ') };
  const canWo = ['YONETICI', 'PLANLAMA'].includes(S.user.role);
  const head = `<th>Sat.</th><th>Ürün Kodu</th><th>Ürün</th><th>Müşteri / Bayi</th><th>Sipariş</th><th>Kargo</th><th class="num">Talep</th>`;
  const base = l => `<td>${l.row_no}</td><td class="mono"><b>${esc(l.sku)}</b>${l.match_note ? `<div class="small muted">${esc(l.match_note)}</div>` : ''}</td><td>${esc(l.product_name || l.name_in_file || '')}</td>
    <td>${esc(l.customer || '')}</td><td class="small">${esc(l.order_no || '')}</td><td class="small">${esc(l.carrier || '')}</td><td class="num">${l.requested_qty}</td>`;
  const tables = {
    HAZIR: `<table><thead><tr>${head}<th class="num">Depodan ayrılan</th></tr></thead><tbody>${groups.HAZIR.map(l => `<tr class="r-HAZIR">${base(l)}<td class="num"><b>${l.allocated_qty}</b></td></tr>`).join('') || '<tr><td colspan="8" class="muted">Yok</td></tr>'}</tbody></table>`,
    KISMI: `<table><thead><tr>${head}<th class="num">Depoda (ayrılan)</th><th class="num">Eksik</th><th>Eksik nerede?</th></tr></thead><tbody>${groups.KISMI.map(l => `<tr class="r-KISMI">${base(l)}<td class="num">${l.allocated_qty}</td><td class="num"><b>${l.missing_qty}</b></td><td>${where(l)}</td></tr>`).join('') || '<tr><td colspan="10" class="muted">Yok</td></tr>'}</tbody></table>`,
    EKSIK: `<table><thead><tr>${head}<th class="num">Eksik</th><th>Durum</th><th>Şu an hangi istasyonda?</th></tr></thead><tbody>${groups.EKSIK.map(l => `<tr class="r-${l.status}">${base(l)}<td class="num"><b>${l.missing_qty}</b></td><td>${badge('rec', l.status)}</td><td>${l.status === 'TANIMSIZ' ? '<span class="muted">Ürün kartı yok — kodu kontrol edin</span>' : where(l)}</td></tr>`).join('') || '<tr><td colspan="10" class="muted">Yok</td></tr>'}</tbody></table>`,
    ONCELIK: `<table><thead><tr><th>Sıra</th><th>Ürün Kodu</th><th>Ürün</th><th class="num">Toplam eksik</th><th class="num">Üretimde karşılanan</th><th class="num">Yeni üretilmesi gereken</th><th>Üretimdeki dağılım</th><th>Müşteriler</th></tr></thead><tbody>
      ${r.priority_list.map(p => `<tr><td>${p.rank}</td><td class="mono"><b>${esc(p.sku)}</b></td><td>${esc(p.name)}</td><td class="num">${p.missing}</td><td class="num">${p.covered}</td>
      <td class="num">${p.uncovered ? `<span class="badge b-bad">${p.uncovered}</span>` : 0}</td><td class="small">${esc(p.stage_text)}</td><td class="small">${esc(p.customers)}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">Eksik yok</td></tr>'}</tbody></table>`,
    UYARI: `<table><thead><tr><th>Excel satırı</th><th>Ürün kodu</th><th>Uyarı</th></tr></thead><tbody>${r.warnings.map(w => `<tr><td>${w.row}</td><td class="mono">${esc(w.sku || '')}</td><td>${esc(w.message)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">Uyarı yok</td></tr>'}</tbody></table>`,
  };
  const activeShip = r.shipments.filter(s => s.status !== 'IPTAL');
  const activeWo = r.work_orders.filter(w => w.status !== 'IPTAL');
  const activeOrd = (r.orders || []).filter(o => o.status !== 'IPTAL');
  view.innerHTML = `
    <div class="card"><div class="row"><a href="#/mutabakat">← Mutabakat listesi</a><span class="spacer"></span>
      <button id="xl">⬇ Excel Raporu</button><button id="pdf">⬇ PDF Raporu</button><button id="pxl">⬇ Üretim Öncelik Listesi</button></div>
      <h2 style="margin-top:12px">${esc(r.rec_no)} — ${fmtD(r.target_date)} sevk listesi</h2>
      <p class="muted small">Dosya: ${esc(r.file_name)} · Yükleyen: ${esc(r.uploaded_by_name || '')} · ${fmtDT(r.created_at)} · Eşleşen kolonlar: ${Object.entries(r.column_map).map(([k, v]) => `${esc(k)} ← "${esc(v)}"`).join(', ')}</p>
      ${r.warnings.length ? `<div class="alert warn">${r.warnings.length} satır hatalı olduğu için atlandı. Ayrıntı için "Uyarılar" sekmesine bakın.</div>` : ''}
      <div class="kpis">${kpi('Toplam satır / adet', `${r.total_rows} / ${r.total_qty}`)}${kpi('Depoda hazır (satır)', r.ready_count, 'ok')}${kpi('Kısmi stok (satır)', r.partial_count, 'warn')}
        ${kpi('Depoda yok (satır)', r.missing_count, 'bad')}${kpi('Tanımsız ürün', r.unknown_count)}${kpi('Hazır adet', sum(L, 'allocated_qty'), 'ok')}
        ${kpi('Eksik adet', sum(L, 'missing_qty'), 'bad')}${kpi('İş emri olmayan eksik', sum(L, 'uncovered_qty'), sum(L, 'uncovered_qty') ? 'bad' : 'ok')}</div>
      <div class="row">
        <button class="pri" id="mkOrd" ${activeOrd.length || activeShip.length ? 'disabled' : ''}>🧾 Siparişe Dönüştür</button>
        <button class="ok" id="mkShip" ${activeShip.length || activeOrd.length ? 'disabled' : ''}>🚚 Hazır Olanlardan Sevk Emri Oluştur</button>
        <label style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" id="incP" checked> Kısmi satırların mevcut kısmını dahil et</label>
        ${canWo ? `<button class="warn" id="mkWo" ${activeWo.length || !sum(L, 'uncovered_qty') ? 'disabled' : ''}>🏭 Eksikler İçin Acil İş Emri Aç</button>` : ''}
      </div>
      <p class="small muted">"Siparişe Dönüştür": tüm satırlar sipariş olur; depoda olanlar hemen ayrılır, eksikler üretimde paketlendikçe otomatik bu siparişlere gider.</p>
      ${activeOrd.length ? `<p class="small">Oluşturulan siparişler: ${activeOrd.map(o => `<a href="#/siparisler">${esc(o.order_no)}</a> (${esc(o.customer_name)})`).join(', ')}</p>` : ''}
      ${activeShip.length ? `<p class="small">Oluşturulan sevk emirleri: ${activeShip.map(s => `<a href="#/sevkiyat?tab=emirler">${esc(s.ship_no)}</a> (${esc(s.customer_name)}, ${LBL.ship[s.status][0]})`).join(', ')}</p>` : ''}
      ${activeWo.length ? `<p class="small">Açılan iş emirleri: ${activeWo.map(w => `<a href="#/is-emirleri">${esc(w.wo_no)}</a> (${esc(w.sku)} × ${w.qty})`).join(', ')}</p>` : ''}
    </div>
    <div class="card"><div class="tabs">
      ${[['HAZIR', `1. Depoda Hazır (${groups.HAZIR.length})`], ['KISMI', `2. Kısmi Stok (${groups.KISMI.length})`], ['EKSIK', `3. Depoda Olmayan / Eksik (${groups.EKSIK.length})`], ['ONCELIK', `Üretim Öncelik (${r.priority_list.length})`], ['UYARI', `Uyarılar (${r.warnings.length})`]]
        .map(([k, t], i) => `<button data-t="${k}" class="${i === 0 ? 'active' : ''}">${t}</button>`).join('')}</div>
      <div class="table-wrap" id="tt">${tables.HAZIR}</div></div>`;
  $$('[data-t]').forEach(b => b.onclick = () => { $$('[data-t]').forEach(x => x.classList.toggle('active', x === b)); $('#tt').innerHTML = tables[b.dataset.t]; });
  $('#xl').onclick = () => download(`/api/reconciliations/${id}/export.xlsx`, `Mutabakat_${r.rec_no}.xlsx`);
  $('#pdf').onclick = () => download(`/api/reconciliations/${id}/export.pdf`, `Mutabakat_${r.rec_no}.pdf`);
  $('#pxl').onclick = () => download(`/api/reconciliations/${id}/priority.xlsx`, `Uretim_Oncelik_${r.rec_no}.xlsx`);
  $('#mkOrd').onclick = async e => {
    const btn = e.currentTarget;
    if (!await confirmBox('Siparişe Dönüştür', 'Tanımlı ürün satırları müşteri + sipariş no + kargo bazında siparişe dönüştürülecek. Depodaki serbest stok hemen ayrılır; eksikler üretimden karşılanır.')) return;
    act(btn, () => POST(`/api/reconciliations/${id}/orders`), x => `${x.ids.length} sipariş oluşturuldu.`).then(() => reconcileDetail(view, id)).catch(() => {});
  };
  $('#mkShip').onclick = async e => {
    const btn = e.currentTarget;
    const inc = $('#incP').checked;
    if (!await confirmBox('Sevk Emri Oluştur', `Hazır${inc ? ' ve kısmi' : ''} satırlar müşteri + sipariş no + kargo firmasına göre gruplanıp sevk emri oluşturulacak. Stok emir adedi kadar ayrılacak; depodan düşüm "Kargo Çıkışı" onayında yapılır.`)) return;
    act(btn, () => POST(`/api/reconciliations/${id}/shipments`, { includePartial: inc }), x => `${x.ids.length} sevk emri oluşturuldu.`).then(() => reconcileDetail(view, id)).catch(() => {});
  };
  if ($('#mkWo')) $('#mkWo').onclick = async e => {
    const btn = e.currentTarget;
    if (!await confirmBox('Acil İş Emri', `Mevcut iş emirleriyle karşılanmayan ${sum(L, 'uncovered_qty')} adet eksik için ürün bazında "Acil" öncelikli iş emirleri açılacak.`)) return;
    act(btn, () => POST(`/api/reconciliations/${id}/work-orders`, {}), x => `${x.ids.length} iş emri açıldı.`).then(() => reconcileDetail(view, id)).catch(() => {});
  };
}

// ============ DENETİM İZİ ============
async function pageAudit(view) {
  const actions = await GET('/api/audit/actions');
  view.innerHTML = `<div class="card"><div class="row"><input id="q" placeholder="Kullanıcı, kayıt no, ayrıntı ara…" style="width:280px">
    <select id="a"><option value="">Tüm işlemler</option>${actions.map(a => `<option>${esc(a)}</option>`).join('')}</select>
    <span class="spacer"></span>${S.user.role === 'YONETICI' ? '<button id="vf">🛡 Bütünlük Doğrula</button>' : ''}</div><div id="vr"></div></div>
    <div class="card"><p class="small muted">Denetim kayıtları değiştirilemez ve silinemez (veritabanı tetikleyicisi). Her kayıt bir öncekinin SHA-256 özetini içerir; dışarıdan yapılan değişiklik "Bütünlük Doğrula" ile tespit edilir.</p>
    <div class="table-wrap" id="al"></div></div>`;
  const load = async () => {
    const rows = await GET(`/api/audit?q=${encodeURIComponent($('#q').value)}&action=${encodeURIComponent($('#a').value)}&limit=500`);
    $('#al').innerHTML = `<table><thead><tr><th>#</th><th>Zaman</th><th>Kullanıcı</th><th>İşlem</th><th>Kayıt</th><th>Ayrıntı</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td>${r.id}</td><td class="nowrap">${fmtDT(r.ts)}</td><td>${esc(r.username)}</td><td><span class="badge b-pri">${esc(r.action)}</span></td><td class="mono small">${esc(r.entity)} ${esc(r.entity_id || '')}</td>
    <td class="small mono" style="max-width:520px;word-break:break-word">${esc(r.details)}</td></tr>`).join('')}</tbody></table>`;
  };
  $('#q').oninput = debounce(load); $('#a').onchange = load;
  if ($('#vf')) $('#vf').onclick = async () => {
    const v = await GET('/api/audit/verify');
    $('#vr').innerHTML = v.ok ? `<div class="alert ok" style="margin-top:10px">✔ Zincir sağlam: ${v.count} kayıt doğrulandı.</div>` : `<div class="alert bad" style="margin-top:10px">✖ Zincir ${v.brokenAt} numaralı kayıtta bozulmuş! Veritabanı dışarıdan değiştirilmiş olabilir.</div>`;
  };
  await load();
}

// ============ PERSONEL / MAKİNE / DEVAMSIZLIK ============
const ATT = { GELDI: ['Geldi', 'b-ok'], GEC_GELDI: ['Geç geldi', 'b-warn'], YARIM_GUN: ['Yarım gün', 'b-warn'], IZINLI: ['İzinli', 'b-pri'], RAPORLU: ['Raporlu', 'b-pri'], GELMEDI: ['Gelmedi', 'b-bad'] };
const ATT_ABSENT = ['IZINLI', 'RAPORLU', 'GELMEDI'];
const attBadge = s => (s ? `<span class="badge ${ATT[s][1]}">${ATT[s][0]}</span>` : '<span class="badge">İşaretlenmedi</span>');
const depOptions = (sel = '', all = 'Tüm bölümler') => `${all !== null ? `<option value="">${esc(all)}</option>` : ''}${S.meta.departments.map(d => `<option value="${esc(d.code)}" ${d.code === sel ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}`;
const depName = c => S.meta.departments.find(d => d.code === c)?.name || c;
const firstOfMonth = () => todayYmd().slice(0, 8) + '01';

/** İstasyon ekranı ve makine kartı için: makine + başındakiler (bugünkü durumla). */
function machineChip(m) {
  const ops = m.operators.length
    ? m.operators.map(o => `<span class="nowrap">${esc(o.full_name)} ${o.att_status ? attBadge(o.att_status) : ''}</span>`).join(' · ')
    : '<span class="muted">kimse atanmadı</span>';
  return `<span>🏭 <b>${esc(m.name)}</b>: ${ops}${m.unattended ? ' <span class="badge b-bad">Makine başı boş</span>' : ''}</span>`;
}

async function pagePersonnel(view) {
  let dep = '', q = '', showPassive = false;
  const isAdmin = S.user.role === 'YONETICI';
  view.innerHTML = `<div class="card"><div class="row">
      <select id="pd">${depOptions()}</select><input id="pq" placeholder="Ad, sicil no veya görev ara…" style="width:240px">
      <label style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" id="pp"> Ayrılanları da göster</label>
      <span class="spacer"></span>${isAdmin ? '<button id="nd">+ Yeni Bölüm</button>' : ''}<button class="pri" id="np">+ Yeni Personel</button></div></div>
    <div id="pl"></div>`;
  const load = async () => {
    const [rows, deps] = await Promise.all([GET(`/api/personnel?department=${encodeURIComponent(dep)}&q=${encodeURIComponent(q)}${showPassive ? '' : '&active=1'}`), GET('/api/departments')]);
    const groups = deps.filter(d => !dep || d.code === dep).map(d => ({ d, rows: rows.filter(r => r.department_code === d.code) })).filter(g => g.rows.length || (!q && g.d.active));
    $('#pl').innerHTML = groups.map(({ d, rows: rs }) => `<div class="card"><h3>${esc(d.name)} <span class="muted small">— ${d.personnel_count} aktif personel${d.machine_count ? `, ${d.machine_count} makine` : ''}</span></h3>
      ${rs.length ? `<table><thead><tr><th>Ad Soyad</th><th>Sicil No</th><th>Görev</th><th>Makine (başında çalıştığı)</th><th>Telefon</th><th>İşe giriş</th><th>Durum</th><th></th></tr></thead><tbody>
      ${rs.map(p => `<tr${p.active ? '' : ' class="muted"'}><td><b>${esc(p.full_name)}</b></td><td class="mono">${esc(p.sicil_no || '')}</td><td>${esc(p.title || '')}</td>
        <td>${p.machine_name ? `${esc(p.machine_name)} <span class="muted small mono">${esc(p.machine_code)}</span>` : '<span class="muted">—</span>'}</td>
        <td>${esc(p.phone || '')}</td><td>${fmtD(p.start_date)}</td><td>${p.active ? '<span class="badge b-ok">Çalışıyor</span>' : '<span class="badge">Ayrıldı</span>'}</td>
        <td class="nowrap"><button data-ed="${p.id}">Düzenle</button> <button data-hi="${p.id}">Devam Geçmişi</button></td></tr>`).join('')}</tbody></table>`
        : '<p class="muted">Bu bölümde personel yok.</p>'}</div>`).join('') || '<div class="card"><p class="muted">Kayıt bulunamadı.</p></div>';
    $$('[data-ed]').forEach(b => b.onclick = () => personnelEditor(rows.find(p => p.id == b.dataset.ed), load));
    $$('[data-hi]').forEach(b => b.onclick = () => attendanceHistory(rows.find(p => p.id == b.dataset.hi)));
  };
  $('#pd').onchange = e => { dep = e.target.value; load(); };
  $('#pq').oninput = debounce(e => { q = e.target.value.trim(); load(); });
  $('#pp').onchange = e => { showPassive = e.target.checked; load(); };
  $('#np').onclick = () => personnelEditor({ department_code: dep }, load);
  if ($('#nd')) $('#nd').onclick = () => modal('Yeni Bölüm / Birim', `<div class="form"><label><span class="req">Bölüm adı</span><input name="name" placeholder="ör. Montaj"></label>
      <label><span class="req">Bölüm kodu</span><input name="code" placeholder="ör. MONTAJ"></label></div>`,
    { buttons: [{ text: 'Vazgeç' }, { text: 'Kaydet', cls: 'pri', onClick: async r => { await POST('/api/departments', formData(r)); S.meta = await GET('/api/meta'); toast('Bölüm eklendi.', 'ok'); router(); } }] });
  await load();
}

async function personnelEditor(p, onSaved) {
  const machines = await GET('/api/machines');
  const isNew = !p.id;
  const { root } = modal(isNew ? 'Yeni Personel' : `Personel: ${p.full_name}`, `<div class="form">
    <label><span class="req">Ad soyad</span><input name="full_name" value="${esc(p.full_name || '')}"></label>
    <label><span class="req">Bölüm</span><select name="department_code">${depOptions(p.department_code, '— seçin —')}</select></label>
    <label>Sicil no<input name="sicil_no" value="${esc(p.sicil_no || '')}"></label>
    <label>Görev<input name="title" value="${esc(p.title || '')}" placeholder="ör. Usta, Operatör, Yardımcı"></label>
    <label>Başında çalıştığı makine<select name="machine_id"><option value="">— makine yok —</option>
      ${machines.map(m => `<option value="${m.id}" ${m.id === p.machine_id ? 'selected' : ''}>${esc(m.department_name)} · ${esc(m.name)} (${esc(m.code)})</option>`).join('')}</select></label>
    <label>Telefon<input name="phone" value="${esc(p.phone || '')}"></label>
    <label>İşe giriş tarihi<input name="start_date" type="date" value="${esc(p.start_date || '')}"></label>
    ${isNew ? '' : `<label>Durum<select name="active"><option value="1" ${p.active ? 'selected' : ''}>Çalışıyor</option><option value="0" ${p.active ? '' : 'selected'}>Ayrıldı (pasif)</option></select></label>`}
    <label class="full">Not<input name="notes" value="${esc(p.notes || '')}"></label></div>`,
  { buttons: [{ text: 'Vazgeç' }, { text: 'Kaydet', cls: 'pri', onClick: async r => {
    const b = formData(r);
    if (!isNew) b.active = b.active === '1';
    await api(isNew ? 'POST' : 'PUT', isNew ? '/api/personnel' : `/api/personnel/${p.id}`, b);
    toast('Personel kaydedildi.', 'ok'); onSaved();
  } }] });
  // Bölüm seçilince o bölümün makineleri üstte görünsün
  const ds = $('[name=department_code]', root), ms = $('[name=machine_id]', root);
  ds.onchange = () => { const opts = [...ms.options].slice(1); const dn = depName(ds.value); opts.sort((a, b) => (b.text.startsWith(dn) - a.text.startsWith(dn))).forEach(o => ms.appendChild(o)); };
}

async function attendanceHistory(p) {
  const h = await GET(`/api/personnel/${p.id}/attendance?from=${todayYmd().slice(0, 4)}-01-01`);
  const cnt = Object.fromEntries(Object.keys(ATT).map(k => [k, h.days.filter(d => d.status === k).length]));
  modal(`Devam Geçmişi: ${p.full_name} (${new Date().getFullYear()})`, `<div class="row" style="margin-bottom:12px">${Object.keys(ATT).map(k => `${attBadge(k)} <b>${cnt[k]}</b>`).join(' &nbsp; ')}</div>
    ${h.days.length ? `<div class="table-wrap"><table><thead><tr><th>Tarih</th><th>Durum</th><th>Not</th><th>Kaydeden</th></tr></thead><tbody>
    ${h.days.map(d => `<tr><td class="nowrap">${fmtD(d.work_date)}</td><td>${attBadge(d.status)}</td><td>${esc(d.note || '')}</td><td class="small muted">${esc(d.recorded_by_name || '')} ${fmtDT(d.recorded_at)}</td></tr>`).join('')}
    </tbody></table></div>` : '<p class="muted">Bu yıl için kayıt yok.</p>'}`, { wide: true });
}

async function pageMachines(view) {
  let date = todayYmd();
  const load = async () => {
    const [machines, deps] = await Promise.all([GET(`/api/machines?all=1&date=${date}`), GET('/api/departments')]);
    const active = machines.filter(m => m.active);
    const empty = active.filter(m => !m.operators.length).length, unatt = active.filter(m => m.unattended).length;
    view.innerHTML = `<div class="card"><div class="row"><label>Gün<input type="date" id="md" value="${date}"></label>
      <span class="spacer"></span><button class="pri" id="nm">+ Yeni Makine</button></div></div>
      <div class="kpis">${kpi('Aktif makine', active.length)}${kpi('Personel atanmamış', empty, empty ? 'warn' : '')}${kpi('Başındaki herkes yok (izin/rapor/gelmedi)', unatt, unatt ? 'bad' : '')}</div>
      <div class="jobs">${deps.flatMap(d => machines.filter(m => m.department_code === d.code)).map(m => `
        <div class="job ${m.unattended ? 'p1' : !m.operators.length ? 'p2' : ''}" ${m.active ? '' : 'style="opacity:.55"'}>
          <div class="small muted">${esc(m.department_name)}</div>
          <div class="row"><span class="t">${esc(m.name)}</span><span class="mono small muted">${esc(m.code)}</span><span class="spacer"></span>${m.active ? '' : '<span class="badge">Pasif</span>'}${m.unattended ? '<span class="badge b-bad">Makine başı boş</span>' : ''}</div>
          ${m.operators.length ? `<table><tbody>${m.operators.map(o => `<tr><td><b>${esc(o.full_name)}</b><div class="small muted">${esc(o.title || '')}</div></td><td class="right">${attBadge(o.att_status)}${o.att_note ? `<div class="small muted">${esc(o.att_note)}</div>` : ''}</td></tr>`).join('')}</tbody></table>`
            : '<p class="muted">Bu makineye personel atanmadı.</p>'}
          ${m.notes ? `<div class="small muted">${esc(m.notes)}</div>` : ''}
          <div><button data-me="${m.id}">Düzenle / Personel Ata</button></div>
        </div>`).join('') || '<p class="muted">Henüz makine tanımlanmadı.</p>'}</div>`;
    $('#md').onchange = e => { date = e.target.value || todayYmd(); load(); };
    $('#nm').onclick = () => machineEditor({}, load);
    $$('[data-me]').forEach(b => b.onclick = () => machineEditor(machines.find(m => m.id == b.dataset.me), load));
  };
  await load();
}

async function machineEditor(m, onSaved) {
  const staff = await GET('/api/personnel?active=1');
  const isNew = !m.id;
  const assigned = new Set((m.operators || []).map(o => o.id));
  const list = dep => staff.slice().sort((a, b) => (b.department_code === dep) - (a.department_code === dep) || a.full_name.localeCompare(b.full_name, 'tr'))
    .map(p => `<label style="flex-direction:row;align-items:center;gap:8px;color:var(--ink);font-size:13px"><input type="checkbox" data-op="${p.id}" ${assigned.has(p.id) ? 'checked' : ''}>
      <span>${esc(p.full_name)}<br><span class="muted small">${esc(p.department_name)}${p.machine_id && p.machine_id !== m.id ? ` · şu an: ${esc(p.machine_name)}` : ''}</span></span></label>`).join('');
  const { root } = modal(isNew ? 'Yeni Makine' : `Makine: ${m.name}`, `<div class="form">
    <label><span class="req">Makine adı</span><input name="name" value="${esc(m.name || '')}" placeholder="ör. Panel Ebatlama Makinesi 2"></label>
    <label><span class="req">Makine kodu</span><input name="code" value="${esc(m.code || '')}" placeholder="ör. EBT-02"></label>
    <label><span class="req">Bölüm</span><select name="department_code">${depOptions(m.department_code, '— seçin —')}</select></label>
    ${isNew ? '' : `<label>Durum<select name="active"><option value="1" ${m.active ? 'selected' : ''}>Aktif</option><option value="0" ${m.active ? '' : 'selected'}>Pasif (kullanılmıyor)</option></select></label>`}
    <label class="full">Not<input name="notes" value="${esc(m.notes || '')}"></label></div>
    <h3 style="margin-top:16px">Makinenin başında çalışan personel</h3>
    <p class="small muted">Bir kişi tek makineye atanır; başka makinedeki birini seçerseniz o makineden buraya geçer.</p>
    <div id="ops" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:6px;max-height:300px;overflow:auto">${list(m.department_code)}</div>`,
  { wide: true, buttons: [{ text: 'Vazgeç' }, { text: 'Kaydet', cls: 'pri', onClick: async r => {
    const b = formData(r);
    if (!isNew) b.active = b.active === '1';
    b.operator_ids = $$('[data-op]', r).filter(x => x.checked).map(x => +x.dataset.op);
    await api(isNew ? 'POST' : 'PUT', isNew ? '/api/machines' : `/api/machines/${m.id}`, b);
    toast('Makine kaydedildi.', 'ok'); onSaved();
  } }] });
  $('[name=department_code]', root).onchange = e => {
    $$('[data-op]', root).forEach(x => (x.checked ? assigned.add(+x.dataset.op) : assigned.delete(+x.dataset.op)));
    $('#ops', root).innerHTML = list(e.target.value);
  };
}

async function pageAttendance(view, params) {
  let tab = params.get('tab') === 'ozet' ? 'ozet' : 'gun';
  let date = todayYmd(), dep = '', from = firstOfMonth(), to = todayYmd();
  const draw = () => {
    view.innerHTML = `<div class="tabs"><button data-t="gun" class="${tab === 'gun' ? 'active' : ''}">📋 Günlük Yoklama</button><button data-t="ozet" class="${tab === 'ozet' ? 'active' : ''}">📊 Devamsızlık Özeti</button></div><div id="av"></div>`;
    $$('[data-t]').forEach(b => b.onclick = () => { tab = b.dataset.t; draw(); });
    return tab === 'gun' ? daily() : summary();
  };
  const daily = async () => {
    const d = await GET(`/api/attendance?date=${date}&department=${encodeURIComponent(dep)}`);
    const state = Object.fromEntries(d.rows.map(r => [r.personnel_id, { status: r.status || '', note: r.note || '' }]));
    const orig = JSON.stringify(state);
    const el = $('#av');
    el.innerHTML = `<div class="card"><div class="row">
        <button id="prev" title="Önceki gün">◀</button><input type="date" id="ad" value="${date}"><button id="next" title="Sonraki gün">▶</button>
        <select id="adep">${depOptions(dep, 'Tüm birimler')}</select><span class="spacer"></span>
        <button id="allok">Boş olanları "Geldi" yap</button><button class="pri" id="save">💾 Kaydet</button></div></div>
      <div class="kpis">${kpi('Personel', d.total)}${Object.keys(ATT).map(k => kpi(ATT[k][0], d.counts[k], k === 'GELDI' ? 'ok' : ATT_ABSENT.includes(k) ? (d.counts[k] ? 'bad' : '') : (d.counts[k] ? 'warn' : ''))).join('')}${kpi('İşaretlenmedi', d.unmarked, d.unmarked ? 'warn' : '')}</div>
      ${d.rows.length ? S.meta.departments.map(dp => { const rs = d.rows.filter(r => r.department_code === dp.code); return rs.length ? `<div class="card"><h3>${esc(dp.name)} <span class="muted small">(${rs.length})</span></h3>
        <table><thead><tr><th>Ad Soyad</th><th>Makine</th><th>Durum</th><th>Not</th></tr></thead><tbody>
        ${rs.map(r => `<tr><td><b>${esc(r.full_name)}</b><div class="small muted">${esc([r.sicil_no, r.title].filter(Boolean).join(' · '))}</div></td>
          <td class="small">${esc(r.machine_name || '—')}</td>
          <td><div class="seg" data-p="${r.personnel_id}">${Object.keys(ATT).map(k => `<button data-s="${k}" class="${state[r.personnel_id].status === k ? 'on ' + ATT[k][1] : ''}">${ATT[k][0]}</button>`).join('')}</div></td>
          <td><input data-n="${r.personnel_id}" value="${esc(state[r.personnel_id].note)}" placeholder="Açıklama" style="width:100%;min-width:140px"></td></tr>`).join('')}
        </tbody></table></div>` : ''; }).join('') : '<div class="card"><p class="muted">Bu gün/bölüm için personel yok. Önce "Personel Listesi"nden personel ekleyin.</p></div>'}`;
    const paint = pid => $$(`[data-p="${pid}"] button`, el).forEach(b => { b.className = state[pid].status === b.dataset.s ? `on ${ATT[b.dataset.s][1]}` : ''; });
    $$('.seg button', el).forEach(b => b.onclick = () => {
      const pid = b.closest('.seg').dataset.p;
      state[pid].status = state[pid].status === b.dataset.s ? '' : b.dataset.s;  // ikinci tıklama seçimi kaldırır
      paint(pid);
    });
    $$('[data-n]', el).forEach(i => i.oninput = () => { state[i.dataset.n].note = i.value; });
    const dirty = () => JSON.stringify(state) !== orig;
    const go = async nd => {
      if (dirty() && !(await confirmBox('Kaydedilmemiş değişiklik', 'Bu gün için yaptığınız işaretlemeler kaydedilmedi. Kaydetmeden devam edilsin mi?', 'Kaydetmeden devam et', 'warn'))) return daily();
      nd(); daily();
    };
    const shift = n => { const x = new Date(`${date}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
    $('#ad').onchange = e => go(() => { date = e.target.value || todayYmd(); });
    $('#prev').onclick = () => go(() => { date = shift(-1); });
    $('#next').onclick = () => go(() => { date = shift(1); });
    $('#adep').onchange = e => go(() => { dep = e.target.value; });
    $('#allok').onclick = () => Object.keys(state).forEach(pid => { if (!state[pid].status) { state[pid].status = 'GELDI'; paint(pid); } });
    $('#save').onclick = e => {
      const entries = Object.entries(state).filter(([pid, v]) => JSON.stringify(v) !== JSON.stringify(JSON.parse(orig)[pid])).map(([pid, v]) => ({ personnel_id: +pid, ...v }));
      if (!entries.length) return toast('Değişiklik yok.');
      act(e.currentTarget, () => POST('/api/attendance', { date, entries }), r => `${fmtD(date)} için ${r.count} kişinin durumu kaydedildi.`).then(daily).catch(() => {});
    };
  };
  const summary = async () => {
    const el = $('#av');
    el.innerHTML = `<div class="card"><div class="row"><label>Başlangıç<input type="date" id="sf" value="${from}"></label><label>Bitiş<input type="date" id="st" value="${to}"></label>
      <label>Bölüm<select id="sdep">${depOptions(dep, 'Tüm birimler')}</select></label></div></div><div id="sr"><p class="muted">Yükleniyor…</p></div>`;
    const load = async () => {
      try {
        const s = await GET(`/api/attendance/summary?from=${from}&to=${to}&department=${encodeURIComponent(dep)}`);
        const tot = Object.fromEntries(Object.keys(ATT).map(k => [k, s.rows.reduce((a, r) => a + r[k], 0)]));
        $('#sr').innerHTML = `<div class="kpis">${Object.keys(ATT).map(k => kpi(`${ATT[k][0]} (gün)`, tot[k], ATT_ABSENT.includes(k) && tot[k] ? 'bad' : k === 'GELDI' ? 'ok' : '')).join('')}</div>
          <div class="card"><p class="small muted">${fmtD(s.from)} – ${fmtD(s.to)} arası. "Devamsız gün" = İzinli + Raporlu + Gelmedi. İsme tıklayınca günlük geçmiş açılır.</p>
          <div class="table-wrap"><table><thead><tr><th>Bölüm</th><th>Ad Soyad</th><th>Makine</th>${Object.keys(ATT).map(k => `<th class="num">${ATT[k][0]}</th>`).join('')}<th class="num">Devamsız gün</th><th class="num">İşaretli gün</th></tr></thead><tbody>
          ${s.rows.map(r => `<tr${r.active ? '' : ' class="muted"'}><td>${esc(r.department_name)}</td><td><button class="link" data-h="${r.personnel_id}">${esc(r.full_name)}</button>${r.active ? '' : ' <span class="badge">Ayrıldı</span>'}</td>
            <td class="small">${esc(r.machine_name || '')}</td>${Object.keys(ATT).map(k => `<td class="num">${r[k] ? (ATT_ABSENT.includes(k) || k === 'GEC_GELDI' ? `<span class="badge ${ATT[k][1]}">${r[k]}</span>` : r[k]) : '<span class="muted">0</span>'}</td>`).join('')}
            <td class="num"><b>${r.absent_days}</b></td><td class="num">${r.marked}</td></tr>`).join('') || '<tr><td colspan="11" class="muted">Kayıt yok.</td></tr>'}
          </tbody></table></div></div>`;
        $$('[data-h]').forEach(b => b.onclick = () => attendanceHistory({ id: +b.dataset.h, full_name: b.textContent }));
      } catch (e) { $('#sr').innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; }
    };
    $('#sf').onchange = e => { from = e.target.value; load(); };
    $('#st').onchange = e => { to = e.target.value; load(); };
    $('#sdep').onchange = e => { dep = e.target.value; load(); };
    await load();
  };
  await draw();
}

// ============ KULLANICILAR ============
async function pageUsers(view) {
  const users = await GET('/api/users');
  view.innerHTML = `<div class="card"><div class="row"><span class="spacer"></span><button class="pri" id="nu">+ Yeni Kullanıcı</button></div></div>
    <div class="card"><table><thead><tr><th>Kullanıcı adı</th><th>Ad Soyad</th><th>Rol</th><th>İstasyon</th><th>Durum</th><th></th></tr></thead><tbody>
    ${users.map(u => `<tr><td class="mono">${esc(u.username)}</td><td>${esc(u.full_name)}</td><td>${esc(u.role_name)}</td><td>${esc(u.station_code ? stName(u.station_code) : '')}</td>
    <td>${u.active ? '<span class="badge b-ok">Aktif</span>' : '<span class="badge">Pasif</span>'}</td>
    <td class="nowrap"><button data-pw="${u.id}">Şifre Sıfırla</button> <button data-ac="${u.id}" data-v="${u.active ? 0 : 1}">${u.active ? 'Pasif Yap' : 'Aktif Yap'}</button></td></tr>`).join('')}</tbody></table></div>`;
  $$('[data-pw]').forEach(b => b.onclick = () => modal('Şifre Sıfırla', '<label>Yeni şifre<input name="password" type="password"></label>',
    { buttons: [{ text: 'Vazgeç' }, { text: 'Kaydet', cls: 'pri', onClick: async r => { await api('PUT', `/api/users/${b.dataset.pw}`, formData(r)); toast('Şifre sıfırlandı.', 'ok'); } }] }));
  $$('[data-ac]').forEach(b => b.onclick = () => act(b, () => api('PUT', `/api/users/${b.dataset.ac}`, { active: b.dataset.v === '1' }), 'Güncellendi.').then(router).catch(() => {}));
  $('#nu').onclick = () => {
    const { root } = modal('Yeni Kullanıcı', `<div class="form"><label><span class="req">Kullanıcı adı</span><input name="username"></label><label><span class="req">Ad soyad</span><input name="full_name"></label>
      <label>Rol<select name="role">${Object.entries(S.meta.roles).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
      <label>İstasyon (operatör için)<select name="station_code"><option value="">—</option>${S.meta.stations.map(s => `<option value="${s.code}">${esc(s.name)}</option>`).join('')}</select></label>
      <label><span class="req">Şifre</span><input name="password" type="password"></label></div>`,
    { buttons: [{ text: 'Vazgeç' }, { text: 'Kaydet', cls: 'pri', onClick: async r => { await POST('/api/users', formData(r)); toast('Kullanıcı oluşturuldu.', 'ok'); router(); } }] });
    return root;
  };
}

// ============ BAŞLAT ============
window.addEventListener('hashchange', router);
$('#menuBtn').onclick = () => $('#sidebar').classList.toggle('open');
setInterval(() => { const c = $('#clock'); if (c) c.textContent = fmtDT(new Date().toISOString()); }, 1000);
router();
