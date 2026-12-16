/* OptiRoute Pro - API bağlantı eklentisi
 * index.html'e tek satırla eklenir: <script src="api-baglanti.js"></script>
 * Arayüze "Tüm Kuryelere Dağıt (API)" butonunu, API anahtarı alanını ve sonuç panelini ekler.
 */
(function () {
  'use strict';

  const API_BASE = 'https://optiroute-api.onrender.com';
  const KEY_STORE = 'optiroute_api_key';
  const COLORS = ['#16a34a', '#2563eb', '#dc2626', '#7c3aed', '#ea580c', '#0891b2', '#be185d', '#65a30d'];

  let layers = [];
  let fleetStats = null;
  let fleetGeoms = [];
  let fleetTimer = null;
  let fleetMarkers = [];

  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const log = m => { if (typeof logApi === 'function') logApi(m); };

  function injectUI() {
    // API anahtarı alanı (anahtar kodun içinde değil, sadece bu tarayıcıda saklanır)
    const fuel = $('fuel-price');
    if (fuel && fuel.parentElement) {
      const g = document.createElement('div');
      g.className = 'form-group full';
      g.innerHTML = '<label>API Anahtarı (yalnızca bu tarayıcıda saklanır)</label>' +
        '<input type="password" id="api-key-input" placeholder="Render\'da API_KEYS olarak yazdığın şifre" autocomplete="off">';
      fuel.parentElement.insertAdjacentElement('afterend', g);
      try { const k = localStorage.getItem(KEY_STORE); if (k) $('api-key-input').value = k; } catch (e) {}
      $('api-key-input').addEventListener('change', () => {
        try { localStorage.setItem(KEY_STORE, $('api-key-input').value.trim()); } catch (e) {}
      });
    }

    // Dağıt butonu
    const optBtn = document.querySelector('button[onclick="calculateOptimizedRoute()"]');
    const btn = document.createElement('button');
    btn.className = 'btn-primary';
    btn.id = 'dispatch-btn';
    btn.style.flex = '1 1 100%';
    btn.textContent = '🧠 Tüm Kuryelere Dağıt (API)';
    btn.addEventListener('click', distribute);
    if (optBtn && optBtn.parentElement) {
      optBtn.parentElement.insertBefore(btn, optBtn);
      optBtn.textContent = '🚀 Tek Kurye Sırala (yerel)';
    } else {
      document.body.appendChild(btn);
    }

    // Sonuç paneli
    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.innerHTML = '<div class="panel-title"><span>🧠 Kurye Dağıtım Sonucu (API)</span></div>' +
      '<div id="dispatch-results" style="font-size:12.5px; line-height:1.5;">Henüz dağıtım yapılmadı. Sipariş ekleyip "Tüm Kuryelere Dağıt" butonuna bas.</div>';
    const resultsPanel = $('results') && $('results').closest('.panel');
    if (resultsPanel) resultsPanel.insertAdjacentElement('beforebegin', panel);
    else document.body.appendChild(panel);
  }

  function clearLayers() {
    layers.forEach(l => { try { map.removeLayer(l); } catch (e) {} });
    layers = [];
  }

  function setMsg(html) { $('dispatch-results').innerHTML = html; }

  async function fetchGeometry(coords, profile) {
    try {
      const q = coords.map(c => `${c.lng},${c.lat}`).join(';');
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 10000);
      const res = await fetch(`https://router.project-osrm.org/route/v1/${profile}/${q}?overview=full&geometries=geojson`, { signal: ctrl.signal });
      clearTimeout(to);
      const d = await res.json();
      if (d.code === 'Ok' && d.routes && d.routes[0]) return d.routes[0].geometry.coordinates.map(c => [c[1], c[0]]);
    } catch (e) {}
    return coords.map(c => [c.lat, c.lng]); // yol çizimi alınamazsa düz çizgi
  }

  async function distribute() {
    const key = ($('api-key-input').value || '').trim();
    if (!key) { alert('Önce API anahtarını girin.'); return; }
    try { localStorage.setItem(KEY_STORE, key); } catch (e) {}

    const depot = state.points[0];
    const snap = state.points.filter((p, i) => i > 0 && !p.isDepot && !p.delivered);
    if (!depot || snap.length === 0) { alert('Dağıtım için en az 1 sipariş ekleyin.'); return; }
    if (!state.couriers || state.couriers.length === 0) { alert('En az 1 kurye ekleyin.'); return; }

    const couriers = state.couriers.slice();
    const body = {
      depot: { lat: depot.lat, lng: depot.lng },
      traffic: state.trafficLevel,
      profile: state.profile || 'driving',
      returnToDepot: true,
      couriers: couriers.map(c => ({ id: c.id, name: c.name, capacity: c.capacity })),
      orders: snap.map((p, k) => ({
        id: String(k), lat: p.lat, lng: p.lng,
        packages: parseInt(p.packages) || 1,
        vip: p.customerType === 'vip',
        prepMinutes: parseInt(p.prepMinutes) || 0
      }))
    };

    if (typeof stopSimulation === 'function') stopSimulation();
    const btn = $('dispatch-btn');
    btn.disabled = true;
    setMsg('⏳ API\'ye bağlanılıyor... İlk istek 30-60 saniye sürebilir (ücretsiz sunucu uyanıyor).');
    log('Dağıtım isteği API\'ye gönderildi.');

    let data;
    try {
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 90000);
      const res = await fetch(API_BASE + '/v1/optimize', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key },
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
      clearTimeout(to);
      data = await res.json();
      if (!res.ok) {
        const msgs = { 401: 'API anahtarı hatalı veya eksik.', 429: 'İstek limiti aşıldı, biraz bekleyin.' };
        throw new Error(msgs[res.status] || data.error || 'API hatası');
      }
    } catch (e) {
      const msg = e.name === 'AbortError' ? 'API zamanında yanıt vermedi, tekrar deneyin.' : e.message;
      setMsg('<div style="color:#b91c1c;"><b>Hata:</b> ' + esc(msg) + '</div>');
      log('API hatası: ' + msg);
      btn.disabled = false;
      return;
    }

    // Haritada her kurye için ayrı renkli rota
    clearLayers();
    const profile = state.profile || 'driving';
    const active = data.routes.map((r, ci) => ({ r, ci })).filter(x => x.r.stops.length > 0);
    const geoms = await Promise.all(active.map(({ r }) => {
      const pts = [depot, ...r.stops.map(s => snap[Number(s.orderId)]), depot];
      return fetchGeometry(pts, profile);
    }));
    fleetGeoms = active.map(({ r, ci }, k) => ({ color: COLORS[ci % COLORS.length], name: r.courierName, coords: geoms[k] }));
    const bounds = [];
    active.forEach(({ ci }, k) => {
      const line = L.polyline(geoms[k], { color: COLORS[ci % COLORS.length], weight: 5, opacity: 0.85 }).addTo(map);
      layers.push(line);
      bounds.push(line.getBounds());
    });
    if (bounds.length) {
      let b = bounds[0];
      bounds.slice(1).forEach(x => { b = b.extend(x); });
      map.fitBounds(b, { padding: [25, 25] });
    }

    // Özet ve KPI
    const s = data.summary, base = data.baselineRandom;
    const savedKm = Math.max(0, base.totalKm - s.totalKm);
    const liters = (savedKm / 100) * (state.fuelConsumption || 3.8);
    fleetStats = {
      km: s.totalKm, min: Math.round(s.totalTravelMin), factor: data.meta.trafficFactor,
      savedKm, pct: base.totalKm > 0 ? (savedKm / base.totalKm) * 100 : 0,
      savedTL: liters * (state.fuelPrice || 44.5), co2: liters * 2.31
    };

    const idsWithStops = new Set(active.map(x => couriers[x.ci].id));
    state.couriers.forEach(c => { c.status = idsWithStops.has(c.id) ? 'Görevde' : 'Müsait'; });
    if (typeof renderCouriers === 'function') renderCouriers();
    if (typeof saveState === 'function') saveState(); else updateKPIs();

    renderResults(data, snap, depot);
    log(`Dağıtım tamamlandı: ${s.deliveredOrders} sipariş, ${active.length} kurye, ${s.totalKm} km.`);
    btn.disabled = false;
  }

  function renderResults(data, snap, depot) {
    const s = data.summary, b = data.baselineRandom, imp = data.improvement;
    let html = '<table style="width:100%; border-collapse:collapse; font-size:12px; margin-bottom:10px;">' +
      '<tr style="background:#f1f5f9;"><th style="text-align:left;padding:5px;"></th><th style="padding:5px;">Rastgele dağıtım</th><th style="padding:5px;">OptiRoute</th></tr>' +
      row('Toplam mesafe', b.totalKm + ' km', s.totalKm + ' km') +
      row('Toplam yol süresi', Math.round(b.totalTravelMin) + ' dk', Math.round(s.totalTravelMin) + ' dk') +
      row('Geç kalan sipariş', b.lateOrders, s.lateOrders) +
      row('Zamanında teslim', '%' + b.onTimeRate, '%' + s.onTimeRate) +
      '</table>' +
      '<div class="savings-box" style="margin-top:0;">Rastgele dağıtıma göre <b>%' + imp.distancePct + '</b> daha az mesafe, ' +
      '<b>' + imp.lateOrdersSaved + '</b> daha az geç kalan sipariş.<br>' +
      '<span style="font-size:11px;">Not: rastgele dağıtım değeri, aynı siparişlerin 200 rastgele dağıtımının ortalamasıdır. Mesafe kaynağı: ' + esc(data.meta.distanceSource) + '.</span></div>';

    data.routes.forEach((r, ci) => {
      const color = COLORS[ci % COLORS.length];
      html += '<div style="border:1px solid #e2e8f0; border-left:5px solid ' + color + '; border-radius:7px; padding:8px 10px; margin-top:8px;">';
      html += '<div style="font-weight:800;">' + esc(r.courierName) + '</div>';
      if (r.stops.length === 0) {
        html += '<div style="color:#64748b;">Bu turda görev yok.</div></div>';
        return;
      }
      html += '<div style="font-size:11px; color:#475569;">' + r.packages + '/' + r.capacity + ' paket • ' + r.distanceKm + ' km • ' +
        r.durationMin + ' dk yolda • depodan ' + Math.round(r.departInMinutes) + ' dk sonra çıkar</div>';
      r.stops.forEach(st => {
        const p = snap[Number(st.orderId)];
        const t = new Date(st.eta).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
        const status = st.lateMinutes > 0
          ? '<span style="color:#b91c1c;">⚠ ' + Math.round(st.lateMinutes) + ' dk geç</span>'
          : '<span style="color:#16a34a;">✓</span>';
        html += '<div style="margin-top:3px;">' + st.sequence + '. ' + esc(p ? p.label : '?') +
          (st.vip ? ' <span class="vip-tag">VIP</span>' : '') + ' — <b>' + t + '</b> ' + status + '</div>';
      });
      const wp = r.stops.map(st => { const p = snap[Number(st.orderId)]; return p.lat + ',' + p.lng; }).join('|');
      const o = depot.lat + ',' + depot.lng;
      html += '<a class="global-nav-btn" style="margin-top:6px;" target="_blank" href="https://www.google.com/maps/dir/?api=1&origin=' + o +
        '&destination=' + o + '&waypoints=' + wp + '&travelmode=driving">🧭 ' + esc(r.courierName) + ' rotasını Google Maps\'te aç</a>';
      html += '</div>';
    });

    if (data.unassignedOrderIds && data.unassignedOrderIds.length) {
      const names = data.unassignedOrderIds.map(id => esc((snap[Number(id)] || {}).label || '?')).join(', ');
      html += '<div style="margin-top:8px; padding:8px; background:#fef2f2; border:1px solid #fecaca; border-radius:6px; color:#991b1b;">' +
        '<b>Atanamayan siparişler (kurye kapasitesi yetmedi):</b> ' + names + '</div>';
    }
    setMsg(html);
  }

  function row(label, a, b) {
    return '<tr><td style="padding:5px; border-top:1px solid #e2e8f0;">' + label + '</td>' +
      '<td style="padding:5px; border-top:1px solid #e2e8f0; text-align:center;">' + a + '</td>' +
      '<td style="padding:5px; border-top:1px solid #e2e8f0; text-align:center; font-weight:800;">' + b + '</td></tr>';
  }

  // KPI şeridine filo sonuçlarını yansıt
  if (typeof updateKPIs === 'function') {
    const origKPI = updateKPIs;
    updateKPIs = function () {
      origKPI();
      if (!fleetStats) return;
      const f = fleetStats;
      $('kpi-distance').textContent = f.km.toFixed(2) + ' km';
      $('kpi-duration').textContent = 'Toplam Yol Süresi: ' + f.min + ' dk (trafik ' + f.factor + 'x)';
      $('kpi-savings-tl').textContent = f.savedTL.toFixed(2) + ' TL';
      $('kpi-savings-km').textContent = f.savedKm.toFixed(2) + ' km (%' + f.pct.toFixed(1) + ') tasarruf (rastgeleye göre)';
      $('kpi-co2').textContent = f.co2.toFixed(2) + ' kg';
    };
  }

  // ---- Canlı simülasyon: tüm kuryeler kendi rotasında, kendi renginde ----
  function setSimText(a, b) {
    if ($('sim-btn')) $('sim-btn').textContent = a;
    if ($('field-sim-btn')) $('field-sim-btn').textContent = b;
  }

  function stopFleetSim() {
    if (fleetTimer) { clearInterval(fleetTimer); fleetTimer = null; }
    fleetMarkers.forEach(m => { try { map.removeLayer(m); } catch (e) {} });
    fleetMarkers = [];
    setSimText('▶️ Canlı Simüle Et', '▶️ Rota Simülasyonu');
  }

  function startFleetSim() {
    const maxLen = Math.max(...fleetGeoms.map(g => g.coords.length));
    const stride = Math.max(1, Math.ceil(maxLen / 250)); // demo ~25 sn sürsün
    fleetMarkers = fleetGeoms.map(g => {
      const icon = L.divIcon({
        className: '',
        html: '<div style="background:#0f172a; color:#fff; border:3px solid ' + g.color + '; border-radius:50%; width:32px; height:32px; display:flex; align-items:center; justify-content:center; font-size:16px; box-shadow:0 3px 8px rgba(0,0,0,0.4);">🏍️</div>',
        iconSize: [32, 32], iconAnchor: [16, 16]
      });
      return L.marker(g.coords[0], { icon }).addTo(map);
    });
    setSimText('⏹️ Durdur', '⏹️ Durdur');
    log('Canlı simülasyon başladı: ' + fleetGeoms.length + ' kurye yolda.');
    let step = 0;
    fleetTimer = setInterval(() => {
      step += stride;
      let running = false;
      fleetGeoms.forEach((g, i) => {
        const idx = Math.min(step, g.coords.length - 1);
        fleetMarkers[i].setLatLng(g.coords[idx]);
        if (step < g.coords.length - 1) running = true;
      });
      if (!running) { stopFleetSim(); log('Tüm kuryeler turu tamamladı.'); }
    }, 100);
  }

  if (typeof stopSimulation === 'function') {
    const origStop = stopSimulation;
    stopSimulation = function () { stopFleetSim(); origStop(); };
  }

  if (typeof toggleLiveSimulation === 'function') {
    const origToggle = toggleLiveSimulation;
    toggleLiveSimulation = function () {
      if (fleetGeoms.length === 0) { origToggle(); return; }
      if (fleetTimer) { stopFleetSim(); return; }
      startFleetSim();
    };
  }

  // Eski "Tek Kurye Sırala" kullanılırsa filo çizimlerini ve simülasyonunu bırak
  if (typeof calculateOptimizedRoute === 'function') {
    const origCalc = calculateOptimizedRoute;
    calculateOptimizedRoute = function () {
      stopFleetSim();
      clearLayers();
      fleetGeoms = [];
      fleetStats = null;
      return origCalc.apply(this, arguments);
    };
  }

  // Sıfırla butonu dağıtım çizimlerini de temizlesin
  if (typeof resetMap === 'function') {
    const origReset = resetMap;
    resetMap = function () {
      stopFleetSim();
      clearLayers();
      fleetGeoms = [];
      fleetStats = null;
      if ($('dispatch-results')) setMsg('Henüz dağıtım yapılmadı.');
      origReset();
    };
  }

  injectUI();
})();
