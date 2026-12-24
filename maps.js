// Maps: Leaflet street/satellite layers, adaptive speed-colored tracks, km flags, interactive lap drawing & SVG thumbnails
window.Maps = (() => {
  // OpenFreeMap vector tiles via MapLibre GL (100% free, no API key, exact Google Maps Dark style from Android Pacer)
  const DARK_STYLE = './pacer-dark-style.json';
  const LIGHT_STYLE = 'https://tiles.openfreemap.org/styles/bright';
  const OSM_FALLBACK = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const SAT_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

  let mainMap = null;
  let mainEl = null;
  let mainTile = null;
  let mainLayerIdx = -1;
  let trackGroup = null;
  let meMarker = null;
  let accCircle = null;
  let followMe = true;
  let tileTimer = null;
  let tileFailed = false;

  // Detail screen map instance
  let detailMap = null;
  let detailEl = null;
  let detailTile = null;
  let detailGroup = null;
  let detailFitTimer = null;
  let cachedDarkStyle = null;

  // Preload dark style JSON once so switching screens never triggers/aborts repeated fetches
  fetch(DARK_STYLE)
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => { if (j) cachedDarkStyle = j; })
    .catch(() => {});

  // Interactive lap drawing state
  const draw = {
    active: false,
    points: [],      // [{ lat, lon }]
    group: null,
    onChange: null
  };

  function hasWebGL() {
    try {
      const c = document.createElement('canvas');
      return Boolean(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
    } catch (_) {
      return false;
    }
  }

  function createBaseLayer(layerIdx, el, mapObj) {
    // Layer 2: Satellite raster
    if (layerIdx === 2) {
      applyLayerClass(el, 2, false);
      return L.tileLayer(SAT_URL, {
        maxZoom: 19,
        maxNativeZoom: 18,
        attribution: '© Esri',
        crossOrigin: true
      }).addTo(mapObj);
    }

    // Layer 0 (Dark Pacer) & Layer 1 (Light): Vector MapLibre GL with clean fallback to OSM raster
    if (window.maplibregl && typeof L.maplibreGL === 'function' && hasWebGL()) {
      try {
        applyLayerClass(el, layerIdx, false);
        const darkStyleObj = cachedDarkStyle ? JSON.parse(JSON.stringify(cachedDarkStyle)) : DARK_STYLE;
        const gl = L.maplibreGL({
          style: layerIdx === 1 ? LIGHT_STYLE : darkStyleObj,
          attribution: '© OpenFreeMap · OSM',
          interactive: false
        }).addTo(mapObj);
        return gl;
      } catch (err) {
        console.warn('MapLibre GL fallback to OSM:', err);
      }
    }

    // Raster fallback
    applyLayerClass(el, layerIdx, true);
    return L.tileLayer(OSM_FALLBACK, {
      maxZoom: 19,
      maxNativeZoom: 19,
      attribution: '© OpenStreetMap',
      crossOrigin: true
    }).addTo(mapObj);
  }

  function applyLayerClass(el, layerIdx, isFallback = false) {
    if (!el) return;
    const host = el.closest('.map') || el;
    host.classList.remove('layer-dark', 'layer-light', 'layer-sat', 'layer-osm-fallback');
    host.classList.add(layerIdx === 2 ? 'layer-sat' : layerIdx === 1 ? 'layer-light' : 'layer-dark');
    if (isFallback && layerIdx === 0) host.classList.add('layer-osm-fallback');
  }

  function speedColor(v, thresholds) {
    // Cohesive Pacer blue-cyan-emerald palette (authentic to Android Pacer)
    if (v >= thresholds[2]) return '#2fd69b';
    if (v >= thresholds[1]) return '#25c2e6';
    if (v >= thresholds[0]) return '#33a3fb';
    return '#3b8df7';
  }

  function computeThresholds(pts, type = 0) {
    const speeds = [];
    for (let i = 1; i < pts.length; i++) {
      if (!pts[i].gap && pts[i].v > 0.25) speeds.push(pts[i].v);
    }
    if (speeds.length >= 12) {
      speeds.sort((a, b) => a - b);
      const q = (p) => speeds[Math.min(speeds.length - 1, Math.floor(p * speeds.length))];
      const q25 = q(0.25), q55 = q(0.55), q82 = q(0.82);
      if (q82 - q25 > 0.14) return [q25, q55, q82];
    }
    if (type === 1) return [2.1, 2.7, 3.3];
    if (type === 3) return [3.2, 4.8, 6.4];
    return [1.22, 1.46, 1.68];
  }

  function addTrackToGroup(group, pts, opts = {}) {
    if (!group || !pts || !pts.length) return;
    group.clearLayers();
    if (pts.length === 1) {
      L.marker([pts[0].lat, pts[0].lon], {
        interactive: false,
        icon: L.divIcon({ className: 'mapDot begin', iconSize: [14, 14], iconAnchor: [7, 7] })
      }).addTo(group);
      return;
    }

    const th = computeThresholds(pts, opts.type || 0);
    // Group contiguous segments of the same color for crisp Canvas performance
    const runs = [];
    let curColor = null;
    let curCoords = [];

    // Subtle dark casing path so overlapping multi-lap loops remain legible
    const casingCoords = [];
    let casingSeg = [];
    for (let i = 0; i < pts.length; i++) {
      if (i > 0 && pts[i].gap) {
        if (casingSeg.length > 1) casingCoords.push(casingSeg);
        casingSeg = [];
      }
      casingSeg.push([pts[i].lat, pts[i].lon]);
    }
    if (casingSeg.length > 1) casingCoords.push(casingSeg);
    for (const seg of casingCoords) {
      L.polyline(seg, {
        color: '#0b1420',
        weight: 6.5,
        opacity: 0.28,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false
      }).addTo(group);
    }

    // Build colored runs
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].gap) {
        if (curCoords.length > 1) runs.push({ color: curColor, coords: curCoords });
        curColor = null;
        curCoords = [];
        continue;
      }
      const c = speedColor(pts[i].v || 0, th);
      const a = [pts[i - 1].lat, pts[i - 1].lon];
      const b = [pts[i].lat, pts[i].lon];
      if (c === curColor && curCoords.length) {
        curCoords.push(b);
      } else {
        if (curCoords.length > 1) runs.push({ color: curColor, coords: curCoords });
        curColor = c;
        curCoords = [a, b];
      }
    }
    if (curCoords.length > 1) runs.push({ color: curColor, coords: curCoords });

    const manyLaps = pts.length > 350;
    for (const r of runs) {
      L.polyline(r.coords, {
        color: r.color,
        weight: manyLaps ? 3.8 : 4.8,
        opacity: manyLaps ? 0.84 : 0.96,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false
      }).addTo(group);
    }

    // Numbered km milestone flags along the route
    if (opts.kmFlags !== false) {
      let acc = 0;
      let nextKm = 1000;
      let count = 0;
      for (let i = 1; i < pts.length; i++) {
        if (pts[i].gap) continue;
        const d = RouteEngine.haversine(pts[i - 1], pts[i]);
        while (acc + d >= nextKm && count < 45) {
          const frac = d > 0 ? (nextKm - acc) / d : 0;
          const lat = pts[i - 1].lat + (pts[i].lat - pts[i - 1].lat) * frac;
          const lon = pts[i - 1].lon + (pts[i].lon - pts[i - 1].lon) * frac;
          count++;
          L.marker([lat, lon], {
            interactive: false,
            zIndexOffset: 200,
            icon: L.divIcon({
              className: 'kmFlag',
              html: `<span>${count}</span>`,
              iconSize: [22, 22],
              iconAnchor: [11, 11]
            })
          }).addTo(group);
          nextKm += 1000;
        }
        acc += d;
      }
    }

    // Start (green) & End (dark-navy) pins
    L.marker([pts[0].lat, pts[0].lon], {
      interactive: false,
      zIndexOffset: 300,
      icon: L.divIcon({ className: 'mapDot begin', iconSize: [14, 14], iconAnchor: [7, 7] })
    }).addTo(group);

    if (opts.showEnd) {
      const last = pts[pts.length - 1];
      L.marker([last.lat, last.lon], {
        interactive: false,
        zIndexOffset: 310,
        icon: L.divIcon({ className: 'mapDot end', iconSize: [16, 16], iconAnchor: [8, 8] })
      }).addTo(group);
    }
  }

  function setMainTile(layerIdx) {
    if (!mainMap) return;
    if (mainLayerIdx === layerIdx && mainTile) return;
    mainLayerIdx = layerIdx;
    if (mainTile) mainMap.removeLayer(mainTile);
    clearTimeout(tileTimer);
    tileFailed = false;
    hideOfflineBanner(mainEl);
    mainTile = createBaseLayer(layerIdx, mainEl, mainMap);
  }

  function showOfflineBanner(container, onRetry) {
    if (!container) return;
    const host = container.closest('.map');
    if (!host || host.querySelector('.tileBanner')) return;
    const btn = document.createElement('button');
    btn.className = 'tileBanner';
    btn.type = 'button';
    btn.textContent = 'Карта не загрузилась · Повторить';
    btn.onclick = () => {
      btn.remove();
      onRetry();
    };
    host.appendChild(btn);
  }

  function hideOfflineBanner(container) {
    const host = container && container.closest('.map');
    const b = host && host.querySelector('.tileBanner');
    if (b) b.remove();
  }

  function mountMain(elId, opts = {}) {
    const el = document.getElementById(elId);
    if (!el || !window.L) return null;

    if (mainMap && mainEl !== el) {
      destroyMain();
    }

    if (!mainMap) {
      mainEl = el;
      const fix = tracker.lastFix;
      const activePts = db.active && db.active.points && db.active.points.length ? db.active.points : null;
      const startPos = activePts
        ? [activePts[activePts.length - 1].lat, activePts[activePts.length - 1].lon]
        : fix
          ? [fix.lat, fix.lon]
          : [DEFAULT_CENTER.lat, DEFAULT_CENTER.lon];

      mainMap = L.map(el, {
        center: startPos,
        zoom: opts.zoom || 17,
        zoomControl: false,
        attributionControl: true,
        preferCanvas: true,
        worldCopyJump: true
      });
      mainMap.attributionControl.setPrefix('');
      trackGroup = L.layerGroup().addTo(mainMap);
      draw.group = L.layerGroup().addTo(mainMap);

      mainMap.on('dragstart', () => { followMe = false; });
      mainMap.on('click', (e) => {
        if (!draw.active) return;
        draw.points.push({ lat: +e.latlng.lat.toFixed(7), lon: +e.latlng.lng.toFixed(7) });
        renderDrawLayer();
        if (draw.onChange) draw.onChange(draw.points);
      });
      mainLayerIdx = -1;
    }

    setMainTile(db.layer || 0);
    setTimeout(() => { if (mainMap) mainMap.invalidateSize(); }, 60);
    refreshMain(opts);
    return mainMap;
  }

  function destroyMain() {
    clearTimeout(tileTimer);
    tileTimer = null;
    if (mainMap) {
      mainMap.remove();
      mainMap = null;
    }
    mainEl = null;
    mainTile = null;
    mainLayerIdx = -1;
    trackGroup = null;
    meMarker = null;
    accCircle = null;
    draw.active = false;
    draw.group = null;
  }

  function refreshMain(opts = {}) {
    if (!mainMap) return;
    setMainTile(db.layer || 0);

    // Draw live workout track if present
    const a = db.active;
    if (a && a.points && a.points.length && !draw.active) {
      addTrackToGroup(trackGroup, a.points, {
        type: a.type,
        showEnd: Boolean(a.paused || !a.since),
        kmFlags: a.meters >= 1000
      });
    } else if (trackGroup) {
      trackGroup.clearLayers();
    }

    // Update live blue user position dot
    const fix = tracker.lastFix;
    if (fix) {
      const ll = [fix.lat, fix.lon];
      if (!meMarker) {
        meMarker = L.marker(ll, {
          interactive: false,
          zIndexOffset: 400,
          icon: L.divIcon({ className: 'mapDot me', iconSize: [18, 18], iconAnchor: [9, 9] })
        }).addTo(mainMap);
      } else {
        meMarker.setLatLng(ll);
      }
      const rad = Math.max(4, Math.min(300, fix.acc || 12));
      if (!accCircle) {
        accCircle = L.circle(ll, {
          radius: rad,
          color: '#2998f5',
          weight: 1,
          opacity: 0.45,
          fillColor: '#2998f5',
          fillOpacity: 0.14,
          interactive: false
        }).addTo(mainMap);
      } else {
        accCircle.setLatLng(ll).setRadius(rad);
      }
      if (followMe && !draw.active && !opts.fitRoute) {
        mainMap.setView(ll, Math.max(mainMap.getZoom(), 16), { animate: true });
      }
    }

    if (opts.fitRoute && a && a.points && a.points.length >= 2) {
      fitPoints(mainMap, a.points);
    }
  }

  function fitPoints(mapObj, pts, animate = true) {
    if (!mapObj || !pts || pts.length < 2) return;
    const bounds = L.latLngBounds(pts.map((p) => [p.lat, p.lon]));
    if (bounds.isValid()) {
      followMe = false;
      try {
        mapObj.fitBounds(bounds, { padding: [36, 36], maxZoom: 18, animate });
      } catch (_) {}
    }
  }

  function fitActiveRoute() {
    if (mainMap && db.active && db.active.points && db.active.points.length >= 2) {
      fitPoints(mainMap, db.active.points);
    }
  }

  function locateMe() {
    followMe = true;
    tracker.startGPS();
    if (!mainMap) return;
    if (tracker.lastFix) {
      mainMap.setView([tracker.lastFix.lat, tracker.lastFix.lon], 17, { animate: true });
    } else if (db.active && db.active.points && db.active.points.length) {
      const p = db.active.points[db.active.points.length - 1];
      mainMap.setView([p.lat, p.lon], 17, { animate: true });
    } else {
      mainMap.setView([DEFAULT_CENTER.lat, DEFAULT_CENTER.lon], 17, { animate: true });
    }
  }

  function getMainCenter() {
    if (mainMap) {
      const c = mainMap.getCenter();
      return { lat: c.lat, lon: c.lng };
    }
    return tracker.lastFix ? { lat: tracker.lastFix.lat, lon: tracker.lastFix.lon } : DEFAULT_CENTER;
  }

  function invalidateMain() {
    if (mainMap) {
      setTimeout(() => {
        if (!mainMap) return;
        mainMap.invalidateSize();
        if (mainTile && typeof mainTile.getMaplibreMap === 'function') {
          try { mainTile.getMaplibreMap().resize(); } catch (_) {}
        }
      }, 90);
    }
  }

  // Interactive lap drawing controls
  function startDrawMode(initialPts = [], onChange = null) {
    draw.active = true;
    draw.points = initialPts.map((p) => ({ lat: p.lat, lon: p.lon }));
    draw.onChange = onChange;
    followMe = false;
    if (trackGroup) trackGroup.clearLayers();
    renderDrawLayer();
    if (draw.onChange) draw.onChange(draw.points);
  }

  function stopDrawMode() {
    draw.active = false;
    draw.onChange = null;
    if (draw.group) draw.group.clearLayers();
    refreshMain();
  }

  function undoDrawPoint() {
    if (!draw.points.length) return;
    draw.points.pop();
    renderDrawLayer();
    if (draw.onChange) draw.onChange(draw.points);
  }

  function clearDrawPoints() {
    draw.points = [];
    renderDrawLayer();
    if (draw.onChange) draw.onChange(draw.points);
  }

  function dropOvalInCenter(perimeterMeters = 210) {
    const c = getMainCenter();
    const oval = RouteEngine.createOvalAround(c.lat, c.lon, perimeterMeters, 1.32, 18);
    // Keep 10 clean draggable control vertices around the oval
    draw.points = [];
    for (let i = 0; i < 10; i++) {
      const idx = Math.floor((i / 10) * oval.length);
      draw.points.push({ lat: oval[idx].lat, lon: oval[idx].lon });
    }
    renderDrawLayer();
    if (draw.onChange) draw.onChange(draw.points);
  }

  function getDrawPoints() {
    return draw.points.slice();
  }

  function renderDrawLayer() {
    if (!draw.group || !mainMap) return;
    draw.group.clearLayers();
    const pts = draw.points;
    if (!pts.length) return;

    // Raw polygon outline
    if (pts.length >= 2) {
      const coords = pts.map((p) => [p.lat, p.lon]);
      L.polyline(coords, {
        color: '#88c8ff',
        weight: 2,
        dashArray: '5 6',
        opacity: 0.75,
        interactive: false
      }).addTo(draw.group);
    }

    // Live smoothed ideal closed loop preview
    if (pts.length >= 3) {
      try {
        const prepared = RouteEngine.prepareBaseLap(pts, 'loop');
        L.polyline(prepared.idealLapPoints.map((p) => [p.lat, p.lon]), {
          color: '#39d687',
          weight: 4.5,
          opacity: 0.95,
          interactive: false
        }).addTo(draw.group);
      } catch (_) {}
    }

    // Draggable numbered vertices
    pts.forEach((p, idx) => {
      const m = L.marker([p.lat, p.lon], {
        draggable: true,
        zIndexOffset: 500,
        icon: L.divIcon({
          className: idx === 0 ? 'drawVertex start' : 'drawVertex',
          html: `<span>${idx + 1}</span>`,
          iconSize: [24, 24],
          iconAnchor: [12, 12]
        })
      }).addTo(draw.group);
      m.on('drag', (ev) => {
        const ll = ev.target.getLatLng();
        draw.points[idx] = { lat: +ll.lat.toFixed(7), lon: +ll.lng.toFixed(7) };
      });
      m.on('dragend', () => {
        renderDrawLayer();
        if (draw.onChange) draw.onChange(draw.points);
      });
    });
  }

  // Detail Screen Map
  function mountDetail(elId, record, opts = {}) {
    destroyDetail();
    const el = document.getElementById(elId);
    if (!el || !window.L || !record || !record.points || record.points.length < 2) return null;

    detailEl = el;
    applyLayerClass(el, db.layer || 0);
    detailMap = L.map(el, {
      zoomControl: false,
      attributionControl: opts.attribution !== false,
      dragging: opts.interactive !== false,
      touchZoom: opts.interactive !== false,
      scrollWheelZoom: opts.interactive !== false,
      doubleClickZoom: opts.interactive !== false,
      preferCanvas: true,
      worldCopyJump: true
    });
    if (detailMap.attributionControl) detailMap.attributionControl.setPrefix('');
    detailTile = createBaseLayer(db.layer || 0, el, detailMap);

    detailGroup = L.layerGroup().addTo(detailMap);
    addTrackToGroup(detailGroup, record.points, {
      type: record.type,
      showEnd: true,
      kmFlags: opts.kmFlags !== undefined ? opts.kmFlags : record.meters >= 1000
    });
    fitPoints(detailMap, record.points, false);
    clearTimeout(detailFitTimer);
    detailFitTimer = setTimeout(() => {
      if (detailMap && detailEl && detailEl.isConnected) {
        try {
          detailMap.invalidateSize(false);
          if (detailTile && typeof detailTile.getMaplibreMap === 'function') {
            detailTile.getMaplibreMap().resize();
          }
          fitPoints(detailMap, record.points, false);
        } catch (_) {}
      }
    }, 90);
    return detailMap;
  }

  function fitDetailRoute(record) {
    if (detailMap && record && record.points && record.points.length >= 2) {
      fitPoints(detailMap, record.points, true);
    }
  }

  function updateDetailLayer() {
    if (!detailMap || !detailEl) return;
    if (detailTile) detailMap.removeLayer(detailTile);
    detailTile = createBaseLayer(db.layer || 0, detailEl, detailMap);
  }

  function destroyDetail() {
    clearTimeout(detailFitTimer);
    detailFitTimer = null;
    if (detailMap) {
      try { detailMap.stop(); } catch (_) {}
      try { detailMap.remove(); } catch (_) {}
      detailMap = null;
    }
    detailEl = null;
    detailTile = null;
    detailGroup = null;
  }

  // Clean SVG route thumbnail for History entries & printouts
  function svgRouteThumb(pts, w = 88, h = 90) {
    if (!pts || pts.length < 2) {
      return `<div class="thumbEmpty">${icon('walk', 28)}</div>`;
    }
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    for (const p of pts) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lon < minLon) minLon = p.lon;
      if (p.lon > maxLon) maxLon = p.lon;
    }
    const midLat = (minLat + maxLat) / 2;
    const cosL = Math.cos(midLat * Math.PI / 180) || 1;
    const spanX = Math.max((maxLon - minLon) * cosL, 0.00018);
    const spanY = Math.max(maxLat - minLat, 0.00018);
    const pad = 11;
    const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);
    const ox = (w - spanX * scale) / 2;
    const oy = (h - spanY * scale) / 2;

    const toXY = (p) => [
      +(ox + (p.lon - minLon) * cosL * scale).toFixed(1),
      +(h - oy - (p.lat - minLat) * scale).toFixed(1)
    ];

    // Decimate for fast crisp SVG thumbnail (max ~220 points)
    const step = Math.max(1, Math.floor(pts.length / 220));
    let d = '';
    for (let i = 0; i < pts.length; i += step) {
      const [x, y] = toXY(pts[i]);
      d += (i === 0 || pts[i].gap ? 'M' : 'L') + x + ' ' + y;
    }
    const [sx, sy] = toXY(pts[0]);
    const [ex, ey] = toXY(pts[pts.length - 1]);

    return `<svg viewBox="0 0 ${w} ${h}" class="thumbSvg">
      <path d="${d}" fill="none" stroke="#2998f5" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/>
      <circle cx="${sx}" cy="${sy}" r="3.4" fill="#00d386" stroke="#16202e" stroke-width="1.2"/>
      <circle cx="${ex}" cy="${ey}" r="3.2" fill="#1b324c" stroke="#fff" stroke-width="1.2"/>
    </svg>`;
  }

  window.addEventListener('online', () => {
    if (tileFailed && mainMap) {
      mainLayerIdx = -1;
      setMainTile(db.layer || 0);
    }
  });

  return {
    mountMain,
    destroyMain,
    refreshMain,
    fitActiveRoute,
    locateMe,
    getMainCenter,
    invalidateMain,
    startDrawMode,
    stopDrawMode,
    undoDrawPoint,
    clearDrawPoints,
    dropOvalInCenter,
    getDrawPoints,
    mountDetail,
    fitDetailRoute,
    updateDetailLayer,
    destroyDetail,
    svgRouteThumb
  };
})();
