/* Лиссабон → Кашкайш: оценка районов. Оценки хранятся в браузере; после входа через Google (cloud.js)
   они ещё и синхронизируются с облаком и видны остальным участникам. */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const COLORS = { 1: '#d7263d', 2: '#f46036', 3: '#f2c14e', 4: '#8cc152', 5: '#1a936f' };
  const RATE_WORDS = { 1: 'нет', 2: 'так себе', 3: 'норм', 4: 'нравится', 5: 'хочу тут жить' };
  const LS_DATA = 'lisbon.ratings.v1', LS_OPTS = 'lisbon.opts.v1', LS_VIEW = 'lisbon.view.v1', LS_OTHERS = 'lisbon.others.v1';

  // ---------- storage ----------
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } };
  // data — мои оценки: { owner, ratings: {id: {r, note, t}}, custom: [{id, lat, lon, n, t, del}] }.
  // t — время правки (по нему сливаются устройства), owner — Google-адрес, которому принадлежит этот набор
  // (адрес, а не id аккаунта: id у каждого проекта Firebase свой, а набор должен пережить смену проекта).
  // Сброшенная оценка и удалённая точка остаются записью-«надгробием» (r: null / del: true), иначе при слиянии они бы вернулись.
  const data = load(LS_DATA, { ratings: {}, custom: [] });
  data.ratings = data.ratings || {}; data.custom = data.custom || [];
  let others = load(LS_OTHERS, {});   // оценки остальных участников из облака: {uid: {name, ratings, custom}}
  const opts = Object.assign({ stars: true, noise: true, schools: true, markets: false, sat: false,
    warn: true, onlyUnrated: false, onlyStars: false, auto: false, who: 'all' }, load(LS_OPTS, {}));
  const save = () => localStorage.setItem(LS_DATA, JSON.stringify(data));
  const saveOpts = () => localStorage.setItem(LS_OPTS, JSON.stringify(opts));

  // audio blobs live in IndexedDB: key = pointId + '|' + timestamp
  let idb = null;
  const idbReady = new Promise((res) => {
    if (!window.indexedDB) return res(null);
    const rq = indexedDB.open('lisbon-audio', 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore('audio');
    rq.onsuccess = () => { idb = rq.result; res(idb); };
    rq.onerror = () => res(null);
  });
  const audioTx = (mode) => idb.transaction('audio', mode).objectStore('audio');
  const audioPut = (key, blob) => new Promise((res, rej) => { const r = audioTx('readwrite').put(blob, key); r.onsuccess = res; r.onerror = rej; });
  const audioDel = (key) => new Promise((res) => { const r = audioTx('readwrite').delete(key); r.onsuccess = res; r.onerror = res; });
  const audioAll = (prefix) => new Promise((res) => {
    if (!idb) return res([]);
    const out = []; const rq = audioTx('readonly').openCursor();
    rq.onsuccess = () => { const c = rq.result; if (!c) return res(out); if (!prefix || String(c.key).startsWith(prefix + '|')) out.push({ key: c.key, blob: c.value }); c.continue(); };
    rq.onerror = () => res(out);
  });

  // ---------- geo helpers ----------
  const R = 6371000, rad = Math.PI / 180;
  function dist(aLat, aLon, bLat, bLon) {
    const x = (bLon - aLon) * rad * Math.cos((aLat + bLat) * rad / 2), y = (bLat - aLat) * rad;
    return Math.sqrt(x * x + y * y) * R;
  }
  function inPoly(lat, lon, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [yi, xi] = poly[i], [yj, xj] = poly[j];
      if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  const NOISE = window.NOISE || [], AREAS = window.AREAS || [], SCHOOLS = window.SCHOOLS || [], MARKETS = window.MARKETS || [];
  // Отзывы из чатов (data/chat.js) дополняют карточки районов и добавляют районы, которых на карте не было.
  // Подключаются до расстановки точек: точка должна узнать и о новых районах.
  const CHAT = window.CHAT || {};
  const WEB = window.WEB || {};   // отзывы иностранцев из англоязычного интернета (data/web.js), со ссылками на источники
  AREAS.forEach((a) => { a.chat = (CHAT.areas || {})[a.name] || null; });
  (CHAT.add || []).forEach((a) => { if (!AREAS.some((x) => x.name === a.name)) AREAS.push(a); });
  const MOOD = {   // как о районе отзываются в чатах: [значок для подписи на карте, текст плашки, её цвет]
    good: ['👍', 'в чатах чаще хвалят', 'good'], split: ['👍👎', 'в чатах спорят', 'warn'], bad: ['👎', 'в чатах чаще ругают', 'bad'],
    mixed: ['', 'в чатах — и плюсы, и минусы', ''], few: ['', 'в чатах мало отзывов', ''],
  };
  const moodOf = (a) => MOOD[(a.chat || {}).mood] || null;
  const moodIcon = (a) => (moodOf(a) || [''])[0];
  function noiseAt(lat, lon) {
    let lvl = 0, label = '';
    for (const z of NOISE) {
      const v = z.level === 'high' ? 2 : 1;
      if (v > lvl && inPoly(lat, lon, z.poly)) { lvl = v; label = z.label; }
    }
    return { lvl, label };
  }
  function areaAt(lat, lon) {
    let best = null;
    for (const a of AREAS) if (dist(lat, lon, a.lat, a.lon) <= a.r && (!best || a.stars > best.stars)) best = a;
    return best;
  }

  // ---------- points ----------
  const points = [];
  function addPoint(id, lat, lon, n, m, custom) {
    const nz = noiseAt(lat, lon);
    const p = { id, lat, lon, n, m, custom: !!custom, noise: nz.lvl, noiseLabel: nz.label, area: areaAt(lat, lon) };
    points.push(p); return p;
  }
  (window.POINTS || []).forEach((a) => addPoint(a[0].toFixed(4) + ',' + a[1].toFixed(4), a[0], a[1], a[2], a[3]));
  let selected = null;
  const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'Гость';
  // Свои точки (мои и других участников) пересобираются при каждом изменении; чужие помечены p.by.
  function rebuildCustom() {
    for (let i = points.length - 1; i >= 0; i--) if (points[i].custom) points.splice(i, 1);
    data.custom.forEach((c) => { if (!c.del) addPoint(c.id, c.lat, c.lon, c.n, 'моя точка', true); });
    Object.keys(others).forEach((uid) => Object.entries(others[uid].custom || {}).forEach(([id, c]) => {
      if (c.del || points.some((p) => p.id === id)) return;
      addPoint(id, c.lat, c.lon, c.n, 'точка: ' + firstName(others[uid].name), true).by = uid;
    }));
    if (selected && selected.custom) selected = points.find((p) => p.id === selected.id) || null;
  }
  rebuildCustom();

  // ---------- чьи оценки показывает карта ----------
  const myR = (id) => (data.ratings[id] || {}).r || null;
  const theirR = (uid, id) => (((others[uid] || {}).ratings || {})[id] || {}).r || null;
  const whoMode = () => (opts.who === 'me' || others[opts.who] ? opts.who : 'all');
  function eff(id) {   // оценка, по которой красится точка: моя, другого участника или средняя по всем
    const who = whoMode();
    if (who === 'me') return myR(id);
    if (who !== 'all') return theirR(who, id);
    let s = 0, n = 0;
    [myR(id)].concat(Object.keys(others).map((u) => theirR(u, id))).forEach((r) => { if (r) { s += r; n++; } });
    return n ? s / n : null;
  }
  const colorOf = (v) => COLORS[Math.min(5, Math.max(1, Math.round(v)))];
  function otherRatings(id) {   // оценки и заметки остальных по этой точке
    const out = [];
    Object.keys(others).forEach((uid) => {
      const e = (others[uid].ratings || {})[id];
      if (e && (e.r || e.note)) out.push({ name: firstName(others[uid].name), r: e.r || null, note: e.note || '' });
    });
    return out;
  }

  // ---------- map ----------
  const view = load(LS_VIEW, null);
  const map = L.map('map', { zoomControl: false, preferCanvas: true, maxZoom: 19, minZoom: 10 });
  if (view) map.setView([view.lat, view.lon], view.z); else map.fitBounds([[38.665, -9.49], [38.80, -9.09]]);
  map.attributionControl.setPrefix(false);
  const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' });
  const sat = L.layerGroup([
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: '© Esri' }),
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 })
  ]);
  map.on('moveend', () => { const c = map.getCenter(); localStorage.setItem(LS_VIEW, JSON.stringify({ lat: c.lat, lon: c.lng, z: map.getZoom() })); });

  map.createPane('zones').style.zIndex = 350;
  map.createPane('pts').style.zIndex = 450;
  const ptRenderer = L.canvas({ pane: 'pts', tolerance: 12 });
  const gNoise = L.layerGroup(), gStars = L.layerGroup(), gSchools = L.layerGroup(), gMarkets = L.layerGroup(), gWarn = L.layerGroup(), gPts = L.layerGroup().addTo(map);

  NOISE.forEach((z) => L.polygon(z.poly, { pane: 'zones', interactive: false, stroke: true, weight: 1, color: z.level === 'high' ? '#b91c1c' : '#d97706',
    fillColor: z.level === 'high' ? '#ef4444' : '#f59e0b', fillOpacity: z.level === 'high' ? 0.22 : 0.14, dashArray: '4 4' }).addTo(gNoise));
  (window.FLIGHTLINES || []).forEach((l) => L.polyline(l, { pane: 'zones', interactive: false, color: '#b91c1c', weight: 1.5, dashArray: '2 8', opacity: .7 }).addTo(gNoise));

  AREAS.forEach((a) => {
    L.circle([a.lat, a.lon], { pane: 'zones', radius: a.r, color: '#e0a100', weight: a.stars === 3 ? 3 : 2, dashArray: a.stars === 3 ? null : '6 6',
      fillColor: '#ffd54a', fillOpacity: a.stars === 3 ? 0.16 : 0.08, interactive: false }).addTo(gStars);
    a.label = L.marker([a.lat + a.r / 111000, a.lon], { icon: L.divIcon({ className: '', html: `<span class="starlbl s${a.stars}"><b>${'★'.repeat(a.stars)}</b> ${esc(a.name)}${moodIcon(a) ? ' ' + moodIcon(a) : ''}</span>`, iconSize: [0, 0] }) })
      .on('click', () => openArea(a)).addTo(gStars);
  });
  // Подписи соседних районов наезжают друг на друга. Сначала расставляем те, что важнее (больше звёзд, затем те, что хвалят
  // в чатах); подпись, которой не хватило места над кружком, ставим под ним, а если занято и там — прячем до приближения карты.
  // При сдвиге карты взаимное положение подписей не меняется, поэтому пересчёт нужен только после зума.
  const LABEL_RANK = { good: 0, split: 1, bad: 2, mixed: 3, few: 4 };
  const labelOrder = AREAS.slice().sort((a, b) => b.stars - a.stars
    || (a.chat ? LABEL_RANK[a.chat.mood] : 5) - (b.chat ? LABEL_RANK[b.chat.mood] : 5));
  function declutter() {
    const placed = [];
    const taken = (r) => placed.some((q) => r.left < q.right + 3 && r.right > q.left - 3 && r.top < q.bottom + 2 && r.bottom > q.top - 2);
    labelOrder.forEach((a) => {
      const el = a.label && a.label.getElement() && a.label.getElement().firstChild;
      if (!el) return;   // слой районов выключен
      el.style.visibility = '';
      let free = null;
      const row = 26 * 156543 * Math.cos(a.lat * rad) / Math.pow(2, map.getZoom());   // высота подписи в метрах при этом зуме
      for (const up of [a.r, -a.r, a.r + row, -a.r - row]) {   // над кружком, под ним, строкой выше, строкой ниже
        a.label.setLatLng([a.lat + up / 111000, a.lon]);
        const r = el.getBoundingClientRect();
        if (!r.width) return;   // подпись и так не показана: на отдалённой карте видны только районы с тремя звёздами
        if (!taken(r)) { free = r; break; }
      }
      if (free) placed.push(free); else { a.label.setLatLng([a.lat + a.r / 111000, a.lon]); el.style.visibility = 'hidden'; }
    });
  }
  SCHOOLS.forEach((s) => L.marker([s.lat, s.lon], { icon: L.divIcon({ className: '', html: `<span class="pin sch ${s.other ? 'oth' : ''}">🎓</span>`, iconSize: [0, 0] }) })
    .on('click', () => openInfo(s.name, s.who + (s.addr ? '<br><span class="muted">' + s.addr + '</span>' : ''), s, schoolNotes(s))).addTo(gSchools));
  MARKETS.forEach((s) => L.marker([s.lat, s.lon], { icon: L.divIcon({ className: '', html: '<span class="pin" style="font-size:17px">🧺</span>', iconSize: [0, 0] }) })
    .on('click', () => openInfo(s.name, s.note || 'Рынок', s)).addTo(gMarkets));
  const chatSrc = (full) => { const m = CHAT.meta || {}, t = full ? m.about : (m.short || m.about); return t ? `<p class="muted small">${esc(t)}</p>` : ''; };
  (CHAT.warn || []).forEach((w) => L.marker([w.lat, w.lon], { icon: L.divIcon({ className: '', html: '<span class="pin dn">👎</span>', iconSize: [0, 0] }) })
    .on('click', () => openInfo(w.name, `<div class="badges"><span class="badge bad">👎 в чатах ругают</span></div><p>${esc(w.note)}</p>${chatSrc()}`, w)).addTo(gWarn));

  function style(p, selected) {
    const r = eff(p.id);
    const z = map.getZoom();
    const rad = (z >= 15 ? 11 : z >= 13 ? 8 : z >= 12 ? 6 : 4.5) + (selected ? 3 : 0);
    if (r) return { radius: rad, color: selected ? '#14213d' : '#fff', weight: selected ? 3 : 1.5, fillColor: colorOf(r), fillOpacity: 1 };
    return { radius: rad, color: selected ? '#14213d' : p.custom ? '#7c3aed' : p.area ? '#e0a100' : '#334155', weight: selected ? 3 : p.area ? 2.5 : 1.5,
      fillColor: p.noise === 2 ? '#fecaca' : '#fff', fillOpacity: 0.92 };
  }
  function visible(p) {
    if (p.custom) return true;
    const rated = !!eff(p.id);
    if (opts.onlyUnrated && rated) return false;
    if (opts.onlyStars && !p.area) return false;
    return true;
  }
  function drawPoints() {
    gPts.clearLayers();
    points.forEach((p) => {
      p.marker = null;
      if (!visible(p) && p !== selected) return;
      p.marker = L.circleMarker([p.lat, p.lon], Object.assign({ renderer: ptRenderer, bubblingMouseEvents: false }, style(p, p === selected)))
        .on('click', () => openPoint(p)).addTo(gPts);
    });
    counters();
  }
  function restyle(p) { if (p && p.marker) p.marker.setStyle(style(p, p === selected)).setRadius(style(p, p === selected).radius); }
  const zoomClass = () => document.body.classList.toggle('far', map.getZoom() < 13);
  map.on('zoomend', () => { points.forEach((p) => restyle(p)); zoomClass(); declutter(); }); zoomClass();
  function counters() {
    const pool = points;
    $('#cntAll').textContent = pool.length;
    $('#cntDone').textContent = pool.filter((p) => eff(p.id)).length;
  }

  function applyOpts() {
    document.querySelectorAll('[data-opt]').forEach((el) => { el.checked = !!opts[el.dataset.opt]; });
    const tog = (g, on) => on ? g.addTo(map) : map.removeLayer(g);
    tog(gNoise, opts.noise); tog(gStars, opts.stars); tog(gSchools, opts.schools); tog(gMarkets, opts.markets); tog(gWarn, opts.warn);
    if (opts.sat) { map.removeLayer(osm); sat.addTo(map); } else { map.removeLayer(sat); osm.addTo(map); }
    drawPoints(); declutter();
  }
  document.querySelectorAll('[data-opt]').forEach((el) => el.addEventListener('change', () => { opts[el.dataset.opt] = el.checked; saveOpts(); applyOpts(); }));

  // ---------- sheet ----------
  const sheet = $('#sheet'), body = $('#sheetBody');
  const km = (m) => (m < 950 ? Math.round(m / 50) * 50 + ' м' : (m / 1000).toFixed(1) + ' км');
  const gmaps = (lat, lon) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}&travelmode=driving`;
  const noiseBadge = (n, label) => n === 2 ? `<span class="badge bad">✈ сильный шум${label ? ': ' + esc(label) : ''}</span>`
    : n === 1 ? `<span class="badge warn">✈ самолёты слышно${label ? ': ' + esc(label) : ''}</span>` : '<span class="badge good">✈ тихо</span>';
  const schoolBadges = (lat, lon) => SCHOOLS.filter((s) => !s.minor && !s.other).map((s) => `<span class="badge">🎓 ${esc(s.short || s.name)} ${km(dist(lat, lon, s.lat, s.lon))}</span>`).join('');

  function closeSheet() {
    stopRec();
    sheet.classList.add('hidden');
    const prev = selected; selected = null;
    if (prev) { if (visible(prev)) restyle(prev); else drawPoints(); }
  }
  $('#sheetClose').onclick = closeSheet;
  map.on('click', () => { closeSheet(); hide('#layers'); hide('#summary'); });

  function openInfo(title, html, at, extra) {
    closeSheet();
    body.innerHTML = `<h2>${esc(title)}</h2><div class="desc">${html}</div>
      <div class="actions"><a class="btn" target="_blank" rel="noopener" href="${gmaps(at.lat, at.lon)}">🧭 Маршрут</a></div>${extra || ''}`;
    sheet.classList.remove('hidden'); sheet.scrollTop = 0;
  }
  const chatList = (arr, cls) => (arr && arr.length ? `<ul class="chat ${cls}">${arr.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : '');
  // Раздел карточки, который раскрывается по нажатию: дома, самолёты, дорога, цены.
  const sec = (title, arr, open) => (arr && arr.length
    ? `<details class="sec"${open ? ' open' : ''}><summary>${title} <span class="cnt">${arr.length}</span></summary>${chatList(arr, 'info')}</details>` : '');
  const more = (arr) => (arr || []).map((t) => `<p class="muted">${esc(t)}</p>`).join('');
  function chatBlock(a) {   // что пишут о районе в чатах: плюсы, минусы и подробности по разделам
    const c = a.chat;
    if (!c) return window.CHAT ? '<div class="chatbox"><p class="muted small">💬 В чатах этот район не упоминается.</p></div>' : '';
    return `<div class="chatbox" id="jChat"><h3>💬 Что пишут в чатах</h3>${chatList(c.pro, 'pro')}${chatList(c.con, 'con')}
      ${sec('✈ Самолёты', c.planes, true)}${sec('🏠 Дома', c.homes)}${sec('🚗 Дорога', c.road)}${sec('💶 Цены', c.prices)}
      ${c.places ? `<details class="sec"><summary>📍 Улицы, кварталы, ЖК</summary><p>${esc(c.places)}</p></details>` : ''}
      ${c.price ? `<p><b>Цены:</b> ${esc(c.price)}</p>` : ''}${more(c.more)}${chatSrc()}</div>`;
  }
  // Отзывы из интернета: у каждого утверждения — кто это пишет и ссылка на страницу.
  const WEB_TYPE = { r: 'житель', f: 'форум', b: 'блог', n: 'пресса', o: 'офиц.', g: 'обзор', a: 'агентство' };
  const WEB_ORDER = { pro: 0, con: 1, info: 2 };
  const webLi = (x) => `<li class="${x.k}">${esc(x.t)}
    ${WEB_TYPE[x.ty] ? `<span class="tag">${WEB_TYPE[x.ty]}</span>` : ''} <a class="src" target="_blank" rel="noopener" href="${esc(x.u)}">${esc(x.s)}${x.y ? ', ' + x.y : ''}&nbsp;↗</a></li>`;
  const webItems = (arr) => `<ul class="chat">${arr.slice().sort((x, y) => WEB_ORDER[x.k] - WEB_ORDER[y.k]).map(webLi).join('')}</ul>`;
  // В памятке записи идут в заданном порядке; h у записи — подзаголовок, с которого начинается новая группа.
  const webGroups = (arr) => {
    let html = '', open = false;
    arr.forEach((x) => {
      if (x.h || !open) { html += (open ? '</ul>' : '') + (x.h ? `<h5>${esc(x.h)}</h5>` : '') + '<ul class="chat">'; open = true; }
      html += webLi(x);
    });
    return html + (open ? '</ul>' : '');
  };
  const webSrc = (full) => { const m = WEB.meta || {}, t = full ? m.about : (m.short || m.about); return t ? `<p class="muted small">${esc(t)}</p>` : ''; };
  function webBlock(a) {
    if (!window.WEB) return '';
    const w = (WEB.areas || {})[a.name];
    if (!w || !w.length) {   // «не нашлось» пишем только там, где действительно искали
      return (WEB.none || []).includes(a.name) ? '<div class="chatbox"><p class="muted small">🌍 Поиск по интернету не нашёл отзывов именно об этом районе.</p></div>' : '';
    }
    return `<div class="chatbox" id="jWeb"><h3>🌍 Что пишут в интернете</h3>${webItems(w)}${webSrc()}</div>`;
  }
  function schoolNotes(s) {   // отзывы о школе: ключ в данных — начало её названия
    const keys = (o) => Object.keys(o || {}).filter((n) => s.name.startsWith(n));
    const ck = keys(CHAT.schools)[0], c = ck ? CHAT.schools[ck] : null;
    const w = [].concat(...keys(WEB.schools).map((n) => WEB.schools[n]));   // общее о школе и заметки об одном кампусе
    return (c ? `<div class="chatbox"><h3>💬 Что пишут в чатах</h3>${chatList(c.pro, 'pro')}${chatList(c.con, 'con')}${more(c.more)}${chatSrc()}</div>` : '')
      + (w && w.length ? `<div class="chatbox"><h3>🌍 Что пишут в интернете</h3>${webItems(w)}${webSrc()}</div>` : '');
  }
  // Памятка: то, что относится сразу ко многим районам. Из чатов и из интернета, по темам.
  const NOTE_SECS = [['planes', '✈ Самолёты'], ['homes', '🏠 Дома и сырость'], ['road', '🚗 Дорога в город'], ['schools', '🎓 Школы'], ['around', '🏘 Соседство и общее']];
  function openNotes() {
    closeSheet();
    const g = CHAT.general || {}, t = WEB.topics || {};
    body.innerHTML = '<h2>Общее: самолёты, дома, дорога</h2><p class="muted small">То, что относится сразу ко многим районам. Сведения о конкретном районе — в его карточке, о школе — в карточке школы.</p>'
      + NOTE_SECS.map(([k, title], i) => {
        const c = g[k] || [], w = t[k] || [], gap = (WEB.gaps || {})[k];
        if (!c.length && !w.length) return '';
        return `<details class="sec big"${i ? '' : ' open'}><summary>${title} <span class="cnt">${c.length + w.length}</span></summary>
          ${w.length ? `<h4>🌍 Из интернета</h4>${webGroups(w)}${gap ? `<p class="gap">${esc(gap)}</p>` : ''}` : ''}${c.length ? `<h4>💬 Из чатов</h4>${chatList(c, 'info')}` : ''}</details>`;
      }).join('') + `<div class="chatbox">${webSrc(true)}${chatSrc(true)}</div>`;
    sheet.classList.remove('hidden'); sheet.scrollTop = 0;
  }
  // Кнопки-закладки под шапкой карточки: сколько плюсов и минусов набралось в чатах и в интернете; нажатие прокручивает к блоку.
  function jumpChips(a) {
    const c = a.chat, w = (WEB.areas || {})[a.name] || [];
    const tally = (p, n) => `<b class="g">+${p}</b> <b class="r">−${n}</b>`;
    const chips = (c ? `<button data-j="jChat">💬 Чаты ${tally((c.pro || []).length, (c.con || []).length)}</button>` : '')
      + (w.length ? `<button data-j="jWeb">🌍 Интернет ${tally(w.filter((x) => x.k === 'pro').length, w.filter((x) => x.k === 'con').length)}</button>` : '');
    return chips ? `<div class="jump">${chips}</div>` : '';
  }
  function openArea(a, back) {   // back — точка, из карточки которой открыли район: карта остаётся на месте и есть кнопка «назад»
    const nz = noiseAt(a.lat, a.lon), m = moodOf(a);
    const inside = points.filter((p) => dist(p.lat, p.lon, a.lat, a.lon) <= a.r);
    const rated = inside.filter((p) => eff(p.id));
    closeSheet();
    body.innerHTML = `<h2><span style="color:#e0a100">${'★'.repeat(a.stars)}</span> ${esc(a.name)}</h2>
      <div class="badges">${m ? `<span class="badge ${m[2]}">${m[0] || '💬'} ${m[1]}</span>` : ''}
      ${noiseBadge(a.noiseLvl != null ? a.noiseLvl : nz.lvl, a.noise != null ? a.noise : nz.label)}${schoolBadges(a.lat, a.lon)}
      <span class="badge">точек: ${rated.length}/${inside.length}</span></div>
      <div class="desc">${esc(a.why)}</div>
      ${a.spots ? `<div class="desc muted">☕ ${esc(a.spots)}</div>` : ''}
      <div class="actions">${back ? '<button class="btn" id="btnBack">← К точке</button>' : ''}
      <a class="btn" target="_blank" rel="noopener" href="${gmaps(a.lat, a.lon)}">🧭 Маршрут</a>
      <a class="btn" target="_blank" rel="noopener" href="https://www.idealista.pt/en/point/arrendar-casas/${a.lat},${a.lon}/15/mapa-google">🏠 Idealista</a></div>
      ${jumpChips(a)}${chatBlock(a)}${webBlock(a)}`;
    sheet.classList.remove('hidden'); sheet.scrollTop = 0;
    body.querySelectorAll('.jump button').forEach((b) => { b.onclick = () => { const t = $('#' + b.dataset.j); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); }; });
    if (back) $('#btnBack').onclick = () => openPoint(back, true);
    else map.flyTo([a.lat, a.lon], Math.max(map.getZoom(), 14), { duration: .5 });
  }

  function openPoint(p, noPan) {
    stopRec();
    const prev = selected; selected = p;
    if (prev && prev !== p) { if (visible(prev)) restyle(prev); else if (prev.marker) { gPts.removeLayer(prev.marker); prev.marker = null; } }
    if (!p.marker) drawPoints(); else { restyle(p); p.marker.bringToFront(); }
    const d = data.ratings[p.id] || {};
    body.innerHTML = `<h2>${esc(p.n)}</h2>
      <div class="badges">${p.area ? `<button class="badge star" id="btnArea" title="Открыть описание района">${'★'.repeat(p.area.stars)} ${esc(p.area.name)}${moodIcon(p.area) ? ' ' + moodIcon(p.area) : ''} ›</button>` : ''}
        ${noiseBadge(p.noise, p.noiseLabel)}${schoolBadges(p.lat, p.lon)}<span class="badge">${esc(p.m)}</span></div>
      ${Object.keys(others).length ? '<div class="lbl">Моя оценка</div>' : ''}
      <div class="rate ${d.r ? '' : 'none'}">${[1, 2, 3, 4, 5].map((r) => `<button data-r="${r}" class="${d.r === r ? 'sel' : ''}">${r}</button>`).join('')}</div>
      <div class="ratehint"><span>не нравится</span><span>хочу тут жить</span></div>
      <div id="othersBox"></div>
      <textarea id="note" placeholder="Заметка: дома, улицы, ощущения…">${esc(d.note || '')}</textarea>
      <div id="audios"></div>
      <div class="actions">
        <button class="btn rec" id="btnRec">🎙 Голосовая заметка</button>
        <a class="btn" target="_blank" rel="noopener" href="${gmaps(p.lat, p.lon)}">🧭 Маршрут</a>
        <a class="btn" target="_blank" rel="noopener" href="https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${p.lat},${p.lon}">👁 Street View</a>
        ${d.r || d.note ? '<button class="btn" id="btnClear">✕ Сбросить</button>' : ''}
        ${p.custom && !p.by ? '<button class="btn" id="btnDelPoint">🗑 Удалить точку</button>' : ''}
      </div>`;
    sheet.classList.remove('hidden'); sheet.scrollTop = 0;
    if (p.area) $('#btnArea').onclick = () => openArea(p.area, p);
    body.querySelectorAll('.rate button').forEach((b) => b.onclick = () => {
      const r = +b.dataset.r;
      setMine(p.id, { r }); restyle(p); counters();
      body.querySelector('.rate').classList.remove('none');
      body.querySelectorAll('.rate button').forEach((x) => x.classList.toggle('sel', x === b));
      toast(`${p.n}: ${r} — ${RATE_WORDS[r]}`);
      if (navigator.vibrate) navigator.vibrate(15);
    });
    const note = $('#note');
    note.oninput = () => setMine(p.id, { note: note.value }, 1500);
    $('#btnRec').onclick = () => rec ? stopRec() : startRec(p);
    const bc = $('#btnClear'); if (bc) bc.onclick = () => { setMine(p.id, { r: null, note: '' }); openPoint(p, true); counters(); };
    const bd = $('#btnDelPoint'); if (bd) bd.onclick = () => {
      if (!confirm('Удалить эту точку вместе с оценкой?')) return;
      const c = data.custom.find((x) => x.id === p.id);
      if (c) { c.del = true; c.t = Date.now(); markDirty('custom', c.id); }
      if (data.ratings[p.id]) setMine(p.id, { r: null, note: '' });
      save(); selected = null; sheet.classList.add('hidden'); rebuildCustom(); drawPoints();
    };
    renderOthers(p); renderAudios(p);
    if (!noPan) {
      // keep the point visible above the bottom sheet
      const pt = map.latLngToContainerPoint([p.lat, p.lon]), h = map.getSize().y, sh = Math.min(sheet.offsetHeight, h * 0.72);
      if (window.innerWidth < 760 && pt.y > h - sh - 40) map.panBy([0, pt.y - (h - sh) / 2], { duration: .3 });
    }
  }

  function renderOthers(p) {
    const box = $('#othersBox'); if (!box) return;
    box.innerHTML = otherRatings(p.id).map((o) => `<div class="other"><b>${esc(o.name)}</b>${o.r ? `<span class="avg" style="background:${COLORS[o.r]}">${o.r}</span>` : ''}${o.note ? `<span>${esc(o.note)}</span>` : ''}</div>`).join('');
  }

  async function renderAudios(p) {
    await idbReady;
    const box = $('#audios'); if (!box || selected !== p) return;
    const list = await audioAll(p.id);
    if (selected !== p) return;
    box.innerHTML = '';
    list.forEach((a) => {
      const row = document.createElement('div'); row.className = 'audio';
      const au = document.createElement('audio'); au.controls = true; au.preload = 'metadata'; au.src = URL.createObjectURL(a.blob);
      const del = document.createElement('button'); del.textContent = '🗑';
      del.onclick = async () => { if (confirm('Удалить запись?')) { await audioDel(a.key); renderAudios(p); } };
      row.append(au, del); box.append(row);
    });
  }

  // ---------- voice notes: audio is always saved; live dictation is added when the browser supports it ----------
  let rec = null;
  async function startRec(p) {
    const btn = $('#btnRec');
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) { toast('Нет доступа к микрофону'); return; }
    const chunks = [];
    const mr = new MediaRecorder(stream);
    mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    mr.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      if (!chunks.length) return;
      await idbReady;
      if (!idb) { toast('Этот браузер не умеет хранить аудио'); return; }
      await audioPut(p.id + '|' + Date.now(), new Blob(chunks, { type: mr.mimeType || 'audio/webm' }));
      const cur = data.ratings[p.id] || (data.ratings[p.id] = {}); cur.t = Date.now(); save();
      toast('Голосовая заметка сохранена'); renderAudios(p);
    };
    mr.start();
    let sr = null;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) {
      try {
        sr = new SR(); sr.lang = 'ru-RU'; sr.continuous = true; sr.interimResults = false;
        sr.onresult = (e) => {
          let txt = '';
          for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) txt += e.results[i][0].transcript;
          txt = txt.trim(); if (!txt) return;
          const old = (data.ratings[p.id] || {}).note || '';
          setMine(p.id, { note: (old + (old ? ' ' : '') + txt).trim() }, 1500);
          const n = $('#note'); if (n && selected === p) n.value = data.ratings[p.id].note;
        };
        sr.onerror = () => {}; sr.start();
      } catch (e) { sr = null; }
    }
    rec = { mr, sr };
    if (btn) { btn.classList.add('on'); btn.textContent = '■ Стоп — идёт запись'; }
  }
  function stopRec() {
    if (!rec) return;
    try { rec.mr.stop(); } catch (e) {}
    try { if (rec.sr) rec.sr.stop(); } catch (e) {}
    rec = null;
    const btn = $('#btnRec'); if (btn) { btn.classList.remove('on'); btn.textContent = '🎙 Голосовая заметка'; }
  }

  // ---------- GPS ----------
  let me = null, meMarker = null, meAcc = null, watching = false, lastAuto = null;
  function onPos(pos) {
    me = { lat: pos.coords.latitude, lon: pos.coords.longitude };
    if (!meMarker) {
      meAcc = L.circle([me.lat, me.lon], { radius: pos.coords.accuracy, weight: 0, fillColor: '#2563eb', fillOpacity: .12, interactive: false }).addTo(map);
      meMarker = L.marker([me.lat, me.lon], { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }), interactive: false, zIndexOffset: 1000 }).addTo(map);
      map.setView([me.lat, me.lon], Math.max(map.getZoom(), 15));
    } else { meMarker.setLatLng([me.lat, me.lon]); meAcc.setLatLng([me.lat, me.lon]).setRadius(pos.coords.accuracy); }
    if (opts.auto && !rec) {
      const n = nearest(me, true);
      if (n && n.d < 220 && n.p !== lastAuto && n.p !== selected) { lastAuto = n.p; openPoint(n.p, true); if (navigator.vibrate) navigator.vibrate([30, 40, 30]); }
    }
  }
  function nearest(from, unratedOnly) {
    let best = null;
    points.forEach((p) => {
      if (unratedOnly && eff(p.id)) return;
      if (!visible(p)) return;
      const d = dist(from.lat, from.lon, p.lat, p.lon);
      if (!best || d < best.d) best = { p, d };
    });
    return best;
  }
  $('#btnLocate').onclick = () => {
    if (!navigator.geolocation) return toast('Геолокация недоступна');
    if (watching && me) return map.setView([me.lat, me.lon], Math.max(map.getZoom(), 15));
    watching = true; $('#btnLocate').classList.add('on');
    navigator.geolocation.watchPosition(onPos, () => { toast('Не удалось определить местоположение'); }, { enableHighAccuracy: true, maximumAge: 5000 });
  };
  $('#btnNearest').onclick = () => {
    const c = map.getCenter(), from = me || { lat: c.lat, lon: c.lng };
    const n = nearest(from, true);
    if (!n) return toast('Неоценённых точек не осталось 🎉');
    map.setView([n.p.lat, n.p.lon], Math.max(map.getZoom(), 15)); openPoint(n.p);
    toast(`${me ? 'От вас' : 'От центра карты'}: ${km(n.d)}`);
  };
  function addCustom(lat, lon) {
    const near = nearest({ lat, lon }, false);
    const n = prompt('Название точки', near && near.d < 800 ? near.p.n : 'Моя точка');
    if (n === null) return;
    const c = { id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), lat: +lat.toFixed(5), lon: +lon.toFixed(5), n: n || 'Моя точка', t: Date.now() };
    data.custom.push(c); save(); markDirty('custom', c.id);
    const p = addPoint(c.id, c.lat, c.lon, c.n, 'моя точка', true); drawPoints(); openPoint(p);
  }
  $('#btnAdd').onclick = () => { const c = me && map.getBounds().contains([me.lat, me.lon]) ? { lat: me.lat, lng: me.lon } : map.getCenter(); addCustom(c.lat, c.lng); };
  map.on('contextmenu', (e) => addCustom(e.latlng.lat, e.latlng.lng));

  // ---------- panels ----------
  function hide(s) { $(s).classList.add('hidden'); }
  $('#btnLayers').onclick = (e) => { e.stopPropagation(); hide('#summary'); hide('#toast'); $('#layers').classList.toggle('hidden'); };
  document.querySelectorAll('[data-close]').forEach((b) => b.onclick = () => hide('#' + b.dataset.close));
  $('#btnProgress').onclick = () => {
    hide('#layers'); hide('#toast');
    const groups = {}, ppl = Object.keys(others), split = ppl.length && whoMode() === 'all';   // split: показать, кто как оценил
    points.forEach((p) => {
      const r = eff(p.id); if (!r) return;
      const k = p.area ? p.area.name : p.n;
      const g = groups[k] || (groups[k] = { sum: 0, n: 0, lat: 0, lon: 0, by: {} }); g.sum += r; g.n++; g.lat += p.lat; g.lon += p.lon;
      if (split) [['Я', myR(p.id)]].concat(ppl.map((u) => [firstName(others[u].name), theirR(u, p.id)])).forEach(([who, v]) => {
        if (v) { const b = g.by[who] || (g.by[who] = { s: 0, n: 0 }); b.s += v; b.n++; }
      });
    });
    const rows = Object.entries(groups).map(([k, g]) => ({ k, avg: g.sum / g.n, n: g.n, lat: g.lat / g.n, lon: g.lon / g.n,
      by: Object.entries(g.by).map(([who, b]) => who + ' ' + (b.s / b.n).toFixed(1)).join(' · ') })).sort((a, b) => b.avg - a.avg || b.n - a.n);
    const el = $('#summaryBody');
    el.innerHTML = rows.length ? '' : '<p class="muted">Пока нет оценок. Нажмите на точку на карте и выберите оценку от 1 до 5.</p>';
    rows.forEach((r) => {
      const d = document.createElement('div'); d.className = 'srow';
      d.innerHTML = `<span>${esc(r.k)}${r.by ? `<br><span class="muted small">${esc(r.by)}</span>` : ''}</span><span class="muted small">${r.n} точ.</span><span class="avg" style="background:${colorOf(r.avg)}">${r.avg.toFixed(1)}</span>`;
      d.onclick = () => { hide('#summary'); map.setView([r.lat, r.lon], 15); };
      el.append(d);
    });
    $('#summary').classList.toggle('hidden');
  };

  // ---------- облако: вход через Google и синхронизация (сама связь с Firebase — в cloud.js) ----------
  // Локальная копия остаётся главной: любая правка сразу пишется в браузер, а в облако уходит следом.
  // При каждом снимке с сервера записи сливаются по времени правки t: новее — побеждает.
  let cloud = null, cloudUser = null, cloudStatus = 'off', flushT = null;
  const dirty = { ratings: new Set(), custom: new Set() };
  function markDirty(kind, id, delay) {
    dirty[kind].add(id);
    clearTimeout(flushT); flushT = setTimeout(flush, delay || 300);
  }
  function setMine(id, patch, delay) {   // единственное место, где меняется моя оценка или заметка
    const cur = data.ratings[id] || (data.ratings[id] = {});
    Object.assign(cur, patch); cur.t = Date.now(); save(); markDirty('ratings', id, delay);
  }
  function flush() {
    clearTimeout(flushT); flushT = null;
    // Пока вход не подтверждён сервером (или у адреса нет доступа), правки ждут локально.
    if (!cloud || !cloudUser || data.owner !== ownerKey(cloudUser)) return;
    const out = { ratings: {}, custom: {} };
    dirty.ratings.forEach((id) => { const e = data.ratings[id]; if (e) out.ratings[id] = { r: e.r || null, note: e.note || '', t: e.t || 0 }; });
    dirty.custom.forEach((id) => { const c = data.custom.find((x) => x.id === id); if (c) out.custom[id] = { lat: c.lat, lon: c.lon, n: c.n || '', t: c.t || 0, del: !!c.del }; });
    dirty.ratings.clear(); dirty.custom.clear();
    cloud.push(out);
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden && flushT) flush(); });

  // Этот браузер мог копить оценки без входа или под другим аккаунтом.
  const ownerKey = (u) => String(u.email || u.uid).toLowerCase();
  function adopt(owner) {
    if (data.owner && data.owner !== owner) {   // чужой набор откладываем в сторону, берём свой
      localStorage.setItem(LS_DATA + ':' + data.owner, JSON.stringify(data));
      const mine = load(LS_DATA + ':' + owner, {});
      data.ratings = mine.ratings || {}; data.custom = mine.custom || [];
      dirty.ratings.clear(); dirty.custom.clear();
    }
    data.owner = owner; delete data.uid; save();   // оценки, поставленные до первого входа, становятся оценками этого аккаунта
  }
  function reconcile(remote, canPush) {
    const pulled = new Set(), rr = remote.ratings || {}, rc = remote.custom || {};
    Object.keys(rr).forEach((id) => {
      const e = rr[id], cur = data.ratings[id];
      if (!cur || (e.t || 0) > (cur.t || 0)) { data.ratings[id] = { r: e.r || null, note: e.note || '', t: e.t || 0 }; pulled.add(id); }
    });
    Object.keys(rc).forEach((id) => {
      const e = Object.assign({ id }, rc[id]), i = data.custom.findIndex((c) => c.id === id);
      if (i < 0) { data.custom.push(e); pulled.add(id); } else if ((e.t || 0) > (data.custom[i].t || 0)) { data.custom[i] = e; pulled.add(id); }
    });
    if (pulled.size) save();
    if (canPush) {   // всё, чего на сервере нет или что здесь новее, отправляем
      Object.keys(data.ratings).forEach((id) => { if (!rr[id] || (data.ratings[id].t || 0) > (rr[id].t || 0)) dirty.ratings.add(id); });
      data.custom.forEach((c) => { if (!rc[c.id] || (c.t || 0) > (rc[c.id].t || 0)) dirty.custom.add(c.id); });
      if (dirty.ratings.size || dirty.custom.size) { clearTimeout(flushT); flushT = setTimeout(flush, 200); }
    }
    return pulled;
  }
  function setOthers(o) {
    others = o;
    if (Object.keys(o).length) localStorage.setItem(LS_OTHERS, JSON.stringify(o)); else localStorage.removeItem(LS_OTHERS);
  }
  function refreshAll(pulled) {
    const had = selected;
    rebuildCustom(); drawPoints(); renderWho();
    if (had && !selected) sheet.classList.add('hidden');   // открытую точку удалили на другом устройстве
    else if (selected && pulled && pulled.has(selected.id) && !rec && document.activeElement !== $('#note')) openPoint(selected, true);
    else if (selected) renderOthers(selected);
  }

  window.__cloudHooks = {
    ready(api) { cloud = api; renderAccount(); },
    user(u) {
      cloudUser = u;
      if (!u) { cloudStatus = 'off'; if (Object.keys(others).length) { setOthers({}); refreshAll(); } }
      renderAccount();
    },
    status(st) { cloudStatus = st; renderAccount(); },
    docs(docs, uid, canPush) {
      if (!cloudUser) return;
      if (data.owner !== ownerKey(cloudUser)) adopt(ownerKey(cloudUser));
      const o = {}; Object.keys(docs).forEach((k) => { if (k !== uid) o[k] = docs[k]; });
      setOthers(o);
      refreshAll(reconcile(docs[uid] || {}, canPush));
    },
  };

  function signIn() {
    if (!cloud) return;
    cloud.signIn().catch((e) => {
      const c = (e && e.code) || '';
      if (/popup-closed-by-user|cancelled-popup-request|user-cancelled/.test(c)) return;
      toast(c === 'auth/unauthorized-domain' ? 'Вход для этого сайта ещё не включён в Firebase'
        : c === 'auth/popup-blocked' ? 'Браузер заблокировал окно входа — разрешите всплывающие окна'
        : c === 'auth/network-request-failed' ? 'Нет связи с Google — проверьте интернет и попробуйте ещё раз'
        : /web-storage-unsupported|operation-not-supported/.test(c) ? 'В этом браузере вход не работает. Откройте сайт в Safari или Chrome'
        : 'Не получилось войти' + (c ? ' (' + c.replace('auth/', '') + ')' : ''), 5000);   // код ошибки — чтобы было что сообщить
    });
  }
  const STATUS = { connecting: 'Подключаюсь к облаку…', synced: 'Оценки сохранены в облаке', saving: 'Сохраняю…',
    offline: 'Нет сети — оценки сохранятся, когда она появится', error: 'Не удалось связаться с облаком — оценки пока только в этом браузере' };
  function renderAccount() {
    const pill = $('#btnAuth'), box = $('#acct'), note = $('#cloudNote');
    if (note) note.classList.toggle('hidden', !cloud);   // про облако пишем, только когда оно подключено
    if (!pill || !box) return;   // страница из старого кэша без блока аккаунта
    pill.classList.toggle('hidden', !cloud); box.classList.toggle('hidden', !cloud);
    if (!cloud) return;
    if (!cloudUser) {
      pill.className = 'pill'; pill.textContent = 'Войти';
      $('#acctBody').innerHTML = '<button class="btn wide" id="btnSignIn">Войти через Google</button>'
        + '<p class="muted small">После входа оценки сохраняются в облаке и видны на всех ваших устройствах.</p>';
      $('#btnSignIn').onclick = signIn;
      return;
    }
    const bad = cloudStatus === 'denied';
    pill.className = 'pill icon acct ' + (bad || cloudStatus === 'error' ? 'bad' : cloudStatus === 'synced' ? 'ok' : 'wait');
    pill.textContent = (cloudUser.name || cloudUser.email || '?').trim().charAt(0).toUpperCase();
    $('#acctBody').innerHTML = `<div><b>${esc(cloudUser.name || cloudUser.email)}</b><br><span class="muted small">${esc(cloudUser.email)}</span></div>
      <p class="small ${bad ? 'err' : 'muted'}">${bad ? 'У этого адреса нет доступа к общим оценкам. Оценки сохраняются только в этом браузере.' : STATUS[cloudStatus] || ''}</p>
      <button class="btn wide" id="btnSignOut">Выйти</button>`;
    $('#btnSignOut').onclick = () => cloud.signOut();
  }
  if ($('#btnAuth')) $('#btnAuth').onclick = (e) => {
    e.stopPropagation();
    if (!cloudUser) return signIn();
    hide('#summary'); hide('#toast'); $('#layers').classList.remove('hidden');
  };
  function renderWho() {
    const ids = Object.keys(others), cur = whoMode();
    if (!$('#whoBox')) return;
    $('#whoBox').classList.toggle('hidden', !ids.length);
    $('#whoSeg').innerHTML = [['all', 'Средняя'], ['me', 'Мои']].concat(ids.map((u) => [u, firstName(others[u].name)]))
      .map(([k, t]) => `<button data-who="${esc(k)}" class="${k === cur ? 'on' : ''}">${esc(t)}</button>`).join('');
    $('#whoSeg').querySelectorAll('button').forEach((b) => { b.onclick = () => { opts.who = b.dataset.who; saveOpts(); renderWho(); drawPoints(); }; });
  }

  // ---------- export / import ----------
  const blobToB64 = (blob) => new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
  $('#btnExport').onclick = async () => {
    await idbReady;
    const audio = [];
    for (const a of await audioAll()) audio.push({ key: a.key, data: await blobToB64(a.blob) });
    const out = {
      app: 'lisbon-districts', exported: new Date().toISOString(),
      points: points.filter((p) => data.ratings[p.id] || p.custom).map((p) => Object.assign({ id: p.id, name: p.n, lat: p.lat, lon: p.lon, area: p.area ? p.area.name : null, noise: p.noise, custom: p.custom },
        data.ratings[p.id] ? { rating: data.ratings[p.id].r || null, note: data.ratings[p.id].note || '' } : {})),
      raw: { ratings: data.ratings, custom: data.custom }, audio   // без owner: адрес аккаунта в файл не попадает
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }));
    a.download = 'lisbon-districts-' + new Date().toISOString().slice(0, 10) + '.json'; a.click();
  };
  $('#btnImport').onclick = () => $('#fileImport').click();
  $('#btnNotes').onclick = () => { hide('#layers'); openNotes(); };
  $('#fileImport').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const j = JSON.parse(await f.text()); const raw = j.raw || {};
      let n = 0;
      Object.entries(raw.ratings || {}).forEach(([id, v]) => { const cur = data.ratings[id]; if (!cur || (v.t || 0) >= (cur.t || 0)) { data.ratings[id] = v; n++; markDirty('ratings', id, 500); } });
      (raw.custom || []).forEach((c) => { if (!data.custom.some((x) => x.id === c.id)) { data.custom.push(c); markDirty('custom', c.id, 500); } });
      save(); rebuildCustom(); await idbReady;
      if (idb) for (const a of j.audio || []) await audioPut(a.key, await (await fetch(a.data)).blob());
      drawPoints(); toast('Импортировано записей: ' + n);
    } catch (err) { toast('Не получилось прочитать файл'); }
    e.target.value = '';
  };

  let toastT;
  function toast(msg, ms) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), ms || 1800); }

  applyOpts(); renderWho(); renderAccount();
  window.__app = { points, data, openPoint, openArea, openNotes, areas: AREAS, map, eff, get others() { return others; }, get cloud() { return cloud; }, get user() { return cloudUser; }, get status() { return cloudStatus; } };
})();
