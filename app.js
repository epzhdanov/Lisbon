/* Лиссабон → Кашкайш: оценка районов. Всё хранится локально в браузере. */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const COLORS = { 1: '#d7263d', 2: '#f46036', 3: '#f2c14e', 4: '#8cc152', 5: '#1a936f' };
  const RATE_WORDS = { 1: 'нет', 2: 'так себе', 3: 'норм', 4: 'нравится', 5: 'хочу тут жить' };
  const LS_DATA = 'lisbon.ratings.v1', LS_OPTS = 'lisbon.opts.v1', LS_VIEW = 'lisbon.view.v1';

  // ---------- storage ----------
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } };
  // data: { ratings: {id: {r, note, t}}, custom: [{id, lat, lon, n}] }
  const data = load(LS_DATA, { ratings: {}, custom: [] });
  data.ratings = data.ratings || {}; data.custom = data.custom || [];
  const opts = Object.assign({ stars: true, noise: true, schools: true, markets: false, sat: false,
    hideNoisy: true, onlyUnrated: false, onlyStars: false, auto: false }, load(LS_OPTS, {}));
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
  data.custom.forEach((c) => addPoint(c.id, c.lat, c.lon, c.n, 'моя точка', true));
  const byId = (id) => points.find((p) => p.id === id);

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
  const gNoise = L.layerGroup(), gStars = L.layerGroup(), gSchools = L.layerGroup(), gMarkets = L.layerGroup(), gPts = L.layerGroup().addTo(map);

  NOISE.forEach((z) => L.polygon(z.poly, { pane: 'zones', interactive: false, stroke: true, weight: 1, color: z.level === 'high' ? '#b91c1c' : '#d97706',
    fillColor: z.level === 'high' ? '#ef4444' : '#f59e0b', fillOpacity: z.level === 'high' ? 0.22 : 0.14, dashArray: '4 4' }).addTo(gNoise));
  (window.FLIGHTLINES || []).forEach((l) => L.polyline(l, { pane: 'zones', interactive: false, color: '#b91c1c', weight: 1.5, dashArray: '2 8', opacity: .7 }).addTo(gNoise));

  AREAS.forEach((a) => {
    L.circle([a.lat, a.lon], { pane: 'zones', radius: a.r, color: '#e0a100', weight: a.stars === 3 ? 3 : 2, dashArray: a.stars === 3 ? null : '6 6',
      fillColor: '#ffd54a', fillOpacity: a.stars === 3 ? 0.16 : 0.08, interactive: false }).addTo(gStars);
    L.marker([a.lat + a.r / 111000, a.lon], { icon: L.divIcon({ className: '', html: `<span class="starlbl s${a.stars}"><b>${'★'.repeat(a.stars)}</b> ${a.name}</span>`, iconSize: [0, 0] }) })
      .on('click', () => openArea(a)).addTo(gStars);
  });
  SCHOOLS.forEach((s) => L.marker([s.lat, s.lon], { icon: L.divIcon({ className: '', html: '<span class="pin">🎓</span>', iconSize: [0, 0] }) })
    .on('click', () => openInfo(s.name, s.who + (s.addr ? '<br><span class="muted">' + s.addr + '</span>' : ''), s)).addTo(gSchools));
  MARKETS.forEach((s) => L.marker([s.lat, s.lon], { icon: L.divIcon({ className: '', html: '<span class="pin" style="font-size:17px">🧺</span>', iconSize: [0, 0] }) })
    .on('click', () => openInfo(s.name, s.note || 'Рынок', s)).addTo(gMarkets));

  function style(p, selected) {
    const r = (data.ratings[p.id] || {}).r;
    const z = map.getZoom();
    const rad = (z >= 15 ? 11 : z >= 13 ? 8 : z >= 12 ? 6 : 4.5) + (selected ? 3 : 0);
    if (r) return { radius: rad, color: selected ? '#14213d' : '#fff', weight: selected ? 3 : 1.5, fillColor: COLORS[r], fillOpacity: 1 };
    return { radius: rad, color: selected ? '#14213d' : p.custom ? '#7c3aed' : p.area ? '#e0a100' : '#334155', weight: selected ? 3 : p.area ? 2.5 : 1.5,
      fillColor: p.noise === 2 ? '#fecaca' : '#fff', fillOpacity: 0.92 };
  }
  let selected = null;
  function visible(p) {
    if (p.custom) return true;
    const rated = !!(data.ratings[p.id] || {}).r;
    if (opts.hideNoisy && p.noise === 2 && !rated) return false;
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
  map.on('zoomend', () => { points.forEach((p) => restyle(p)); zoomClass(); }); zoomClass();
  function counters() {
    const pool = points.filter((p) => !(opts.hideNoisy && p.noise === 2 && !(data.ratings[p.id] || {}).r));
    $('#cntAll').textContent = pool.length;
    $('#cntDone').textContent = pool.filter((p) => (data.ratings[p.id] || {}).r).length;
  }

  function applyOpts() {
    document.querySelectorAll('[data-opt]').forEach((el) => { el.checked = !!opts[el.dataset.opt]; });
    const tog = (g, on) => on ? g.addTo(map) : map.removeLayer(g);
    tog(gNoise, opts.noise); tog(gStars, opts.stars); tog(gSchools, opts.schools); tog(gMarkets, opts.markets);
    if (opts.sat) { map.removeLayer(osm); sat.addTo(map); } else { map.removeLayer(sat); osm.addTo(map); }
    drawPoints();
  }
  document.querySelectorAll('[data-opt]').forEach((el) => el.addEventListener('change', () => { opts[el.dataset.opt] = el.checked; saveOpts(); applyOpts(); }));

  // ---------- sheet ----------
  const sheet = $('#sheet'), body = $('#sheetBody');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const km = (m) => (m < 950 ? Math.round(m / 50) * 50 + ' м' : (m / 1000).toFixed(1) + ' км');
  const gmaps = (lat, lon) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}&travelmode=driving`;
  const noiseBadge = (n, label) => n === 2 ? `<span class="badge bad">✈ сильный шум${label ? ': ' + esc(label) : ''}</span>`
    : n === 1 ? `<span class="badge warn">✈ самолёты слышно${label ? ': ' + esc(label) : ''}</span>` : '<span class="badge good">✈ тихо</span>';
  const schoolBadges = (lat, lon) => SCHOOLS.filter((s) => !s.minor).map((s) => `<span class="badge">🎓 ${esc(s.short || s.name)} ${km(dist(lat, lon, s.lat, s.lon))}</span>`).join('');

  function closeSheet() {
    stopRec();
    sheet.classList.add('hidden');
    const prev = selected; selected = null;
    if (prev) { if (visible(prev)) restyle(prev); else drawPoints(); }
  }
  $('#sheetClose').onclick = closeSheet;
  map.on('click', () => { closeSheet(); hide('#layers'); hide('#summary'); });

  function openInfo(title, html, at) {
    closeSheet();
    body.innerHTML = `<h2>${esc(title)}</h2><div class="desc">${html}</div>
      <div class="actions"><a class="btn" target="_blank" rel="noopener" href="${gmaps(at.lat, at.lon)}">🧭 Маршрут</a></div>`;
    sheet.classList.remove('hidden');
  }
  function openArea(a) {
    const nz = noiseAt(a.lat, a.lon);
    const inside = points.filter((p) => dist(p.lat, p.lon, a.lat, a.lon) <= a.r);
    const rated = inside.filter((p) => (data.ratings[p.id] || {}).r);
    closeSheet();
    body.innerHTML = `<h2><span style="color:#e0a100">${'★'.repeat(a.stars)}</span> ${esc(a.name)}</h2>
      <div class="badges">${noiseBadge(a.noiseLvl != null ? a.noiseLvl : nz.lvl, a.noise)}${schoolBadges(a.lat, a.lon)}
      <span class="badge">точек: ${rated.length}/${inside.length}</span></div>
      <div class="desc">${esc(a.why)}</div>
      ${a.spots ? `<div class="desc muted">☕ ${esc(a.spots)}</div>` : ''}
      <div class="actions"><a class="btn" target="_blank" rel="noopener" href="${gmaps(a.lat, a.lon)}">🧭 Маршрут</a>
      <a class="btn" target="_blank" rel="noopener" href="https://www.idealista.pt/en/point/arrendar-casas/${a.lat},${a.lon}/15/mapa-google">🏠 Idealista</a></div>`;
    sheet.classList.remove('hidden');
    map.flyTo([a.lat, a.lon], Math.max(map.getZoom(), 14), { duration: .5 });
  }

  function openPoint(p, noPan) {
    stopRec();
    const prev = selected; selected = p;
    if (prev && prev !== p) { if (visible(prev)) restyle(prev); else if (prev.marker) { gPts.removeLayer(prev.marker); prev.marker = null; } }
    if (!p.marker) drawPoints(); else { restyle(p); p.marker.bringToFront(); }
    const d = data.ratings[p.id] || {};
    body.innerHTML = `<h2>${esc(p.n)}</h2>
      <div class="badges">${p.area ? `<span class="badge star">${'★'.repeat(p.area.stars)} ${esc(p.area.name)}</span>` : ''}
        ${noiseBadge(p.noise, p.noiseLabel)}${schoolBadges(p.lat, p.lon)}<span class="badge">${esc(p.m)}</span></div>
      <div class="rate ${d.r ? '' : 'none'}">${[1, 2, 3, 4, 5].map((r) => `<button data-r="${r}" class="${d.r === r ? 'sel' : ''}">${r}</button>`).join('')}</div>
      <div class="ratehint"><span>не нравится</span><span>хочу тут жить</span></div>
      <textarea id="note" placeholder="Заметка: дома, улицы, ощущения…">${esc(d.note || '')}</textarea>
      <div id="audios"></div>
      <div class="actions">
        <button class="btn rec" id="btnRec">🎙 Голосовая заметка</button>
        <a class="btn" target="_blank" rel="noopener" href="${gmaps(p.lat, p.lon)}">🧭 Маршрут</a>
        <a class="btn" target="_blank" rel="noopener" href="https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${p.lat},${p.lon}">👁 Street View</a>
        ${d.r || d.note ? '<button class="btn" id="btnClear">✕ Сбросить</button>' : ''}
        ${p.custom ? '<button class="btn" id="btnDelPoint">🗑 Удалить точку</button>' : ''}
      </div>`;
    sheet.classList.remove('hidden');
    body.querySelectorAll('.rate button').forEach((b) => b.onclick = () => {
      const r = +b.dataset.r, cur = data.ratings[p.id] || (data.ratings[p.id] = {});
      cur.r = r; cur.t = Date.now(); save(); restyle(p); counters();
      body.querySelector('.rate').classList.remove('none');
      body.querySelectorAll('.rate button').forEach((x) => x.classList.toggle('sel', x === b));
      toast(`${p.n}: ${r} — ${RATE_WORDS[r]}`);
      if (navigator.vibrate) navigator.vibrate(15);
    });
    const note = $('#note');
    note.oninput = () => { const cur = data.ratings[p.id] || (data.ratings[p.id] = {}); cur.note = note.value; cur.t = Date.now(); save(); };
    $('#btnRec').onclick = () => rec ? stopRec() : startRec(p);
    const bc = $('#btnClear'); if (bc) bc.onclick = () => { delete data.ratings[p.id]; save(); openPoint(p, true); counters(); };
    const bd = $('#btnDelPoint'); if (bd) bd.onclick = () => {
      if (!confirm('Удалить эту точку вместе с оценкой?')) return;
      data.custom = data.custom.filter((c) => c.id !== p.id); delete data.ratings[p.id]; save();
      points.splice(points.indexOf(p), 1); selected = null; sheet.classList.add('hidden'); drawPoints();
    };
    renderAudios(p);
    if (!noPan) {
      // keep the point visible above the bottom sheet
      const pt = map.latLngToContainerPoint([p.lat, p.lon]), h = map.getSize().y, sh = Math.min(sheet.offsetHeight, h * 0.72);
      if (window.innerWidth < 760 && pt.y > h - sh - 40) map.panBy([0, pt.y - (h - sh) / 2], { duration: .3 });
    }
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
          const cur = data.ratings[p.id] || (data.ratings[p.id] = {});
          cur.note = ((cur.note || '') + (cur.note ? ' ' : '') + txt).trim(); cur.t = Date.now(); save();
          const n = $('#note'); if (n && selected === p) n.value = cur.note;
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
      if (unratedOnly && (data.ratings[p.id] || {}).r) return;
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
    const c = { id: 'c' + Date.now(), lat: +lat.toFixed(5), lon: +lon.toFixed(5), n: n || 'Моя точка' };
    data.custom.push(c); save();
    const p = addPoint(c.id, c.lat, c.lon, c.n, 'моя точка', true); drawPoints(); openPoint(p);
  }
  $('#btnAdd').onclick = () => { const c = me && map.getBounds().contains([me.lat, me.lon]) ? { lat: me.lat, lng: me.lon } : map.getCenter(); addCustom(c.lat, c.lng); };
  map.on('contextmenu', (e) => addCustom(e.latlng.lat, e.latlng.lng));

  // ---------- panels ----------
  function hide(s) { $(s).classList.add('hidden'); }
  $('#btnLayers').onclick = (e) => { e.stopPropagation(); hide('#summary'); $('#layers').classList.toggle('hidden'); };
  document.querySelectorAll('[data-close]').forEach((b) => b.onclick = () => hide('#' + b.dataset.close));
  $('#btnProgress').onclick = () => {
    hide('#layers');
    const groups = {};
    points.forEach((p) => {
      const r = (data.ratings[p.id] || {}).r; if (!r) return;
      const k = p.area ? p.area.name : p.n;
      const g = groups[k] || (groups[k] = { sum: 0, n: 0, lat: 0, lon: 0 }); g.sum += r; g.n++; g.lat += p.lat; g.lon += p.lon;
    });
    const rows = Object.entries(groups).map(([k, g]) => ({ k, avg: g.sum / g.n, n: g.n, lat: g.lat / g.n, lon: g.lon / g.n })).sort((a, b) => b.avg - a.avg || b.n - a.n);
    const el = $('#summaryBody');
    el.innerHTML = rows.length ? '' : '<p class="muted">Пока нет оценок. Нажмите на точку на карте и выберите оценку от 1 до 5.</p>';
    rows.forEach((r) => {
      const d = document.createElement('div'); d.className = 'srow';
      d.innerHTML = `<span>${esc(r.k)}</span><span class="muted small">${r.n} точ.</span><span class="avg" style="background:${COLORS[Math.max(1, Math.round(r.avg))]}">${r.avg.toFixed(1)}</span>`;
      d.onclick = () => { hide('#summary'); map.setView([r.lat, r.lon], 15); };
      el.append(d);
    });
    $('#summary').classList.toggle('hidden');
  };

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
      raw: data, audio
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }));
    a.download = 'lisbon-districts-' + new Date().toISOString().slice(0, 10) + '.json'; a.click();
  };
  $('#btnImport').onclick = () => $('#fileImport').click();
  $('#fileImport').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const j = JSON.parse(await f.text()); const raw = j.raw || {};
      let n = 0;
      Object.entries(raw.ratings || {}).forEach(([id, v]) => { const cur = data.ratings[id]; if (!cur || (v.t || 0) >= (cur.t || 0)) { data.ratings[id] = v; n++; } });
      (raw.custom || []).forEach((c) => { if (!data.custom.some((x) => x.id === c.id)) { data.custom.push(c); addPoint(c.id, c.lat, c.lon, c.n, 'моя точка', true); } });
      save(); await idbReady;
      if (idb) for (const a of j.audio || []) await audioPut(a.key, await (await fetch(a.data)).blob());
      drawPoints(); toast('Импортировано записей: ' + n);
    } catch (err) { toast('Не получилось прочитать файл'); }
    e.target.value = '';
  };

  let toastT;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), 1800); }

  applyOpts();
  window.__app = { points, data, openPoint, map };
})();
