// RouteEngine: GPS track smoothing, base-lap cleanup, and realistic multi-lap synthesis
window.RouteEngine = (() => {
  const EARTH_DIAM = 12742000;
  const RAD = Math.PI / 180;
  const M_PER_LAT = 111320;

  function haversine(a, b) {
    const dLat = (b.lat - a.lat) * RAD;
    const dLon = (b.lon - a.lon) * RAD;
    const s1 = Math.sin(dLat / 2);
    const s2 = Math.sin(dLon / 2);
    const h = s1 * s1 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * s2 * s2;
    return EARTH_DIAM * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function totalDistance(pts) {
    if (!pts || pts.length < 2) return 0;
    let sum = 0;
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].gap) continue;
      sum += haversine(pts[i - 1], pts[i]);
    }
    return sum;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randNorm(rng) {
    const u1 = Math.max(1e-7, rng());
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function smoothstep(e0, e1, x) {
    const t = clamp((x - e0) / (e1 - e0 || 1), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function project(pts) {
    let sLat = 0, sLon = 0;
    for (const p of pts) {
      sLat += p.lat;
      sLon += p.lon;
    }
    const origin = { lat: sLat / pts.length, lon: sLon / pts.length };
    const mLon = M_PER_LAT * Math.cos(origin.lat * RAD);
    const xy = pts.map((p) => ({
      x: (p.lon - origin.lon) * mLon,
      y: (p.lat - origin.lat) * M_PER_LAT,
      t: p.t || 0,
      v: p.v || 0
    }));
    return { origin, mLon, xy };
  }

  function unproject(x, y, origin, mLon) {
    return {
      lat: +(origin.lat + y / M_PER_LAT).toFixed(7),
      lon: +(origin.lon + x / mLon).toFixed(7)
    };
  }

  function distXY(a, b) {
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  function cleanXY(rawXY) {
    if (rawXY.length <= 2) return rawXY.slice();
    // 1. Deduplicate very close points (< 1.2m)
    const dedup = [rawXY[0]];
    for (let i = 1; i < rawXY.length; i++) {
      if (distXY(dedup[dedup.length - 1], rawXY[i]) >= 1.2) {
        dedup.push(rawXY[i]);
      }
    }
    if (dedup.length <= 3) return dedup;

    // 2. Remove obvious single-point GPS spikes
    const cleaned = [dedup[0]];
    for (let i = 1; i < dedup.length - 1; i++) {
      const prev = cleaned[cleaned.length - 1];
      const cur = dedup[i];
      const next = dedup[i + 1];
      const d1 = distXY(prev, cur);
      const d2 = distXY(cur, next);
      const d0 = distXY(prev, next);
      if (d1 > 12 && d2 > 12 && d1 + d2 > 3.1 * Math.max(d0, 4)) {
        continue;
      }
      cleaned.push(cur);
    }
    cleaned.push(dedup[dedup.length - 1]);
    return cleaned;
  }

  function chaikinClosed(pts, iterations) {
    let cur = pts.slice();
    for (let it = 0; it < iterations; it++) {
      const n = cur.length;
      if (n < 3) break;
      const next = [];
      for (let i = 0; i < n; i++) {
        const a = cur[i];
        const b = cur[(i + 1) % n];
        next.push({ x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y });
        next.push({ x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y });
      }
      cur = next;
    }
    return cur;
  }

  function chaikinOpen(pts, iterations) {
    let cur = pts.slice();
    for (let it = 0; it < iterations; it++) {
      const n = cur.length;
      if (n < 3) break;
      const next = [cur[0]];
      for (let i = 0; i < n - 1; i++) {
        const a = cur[i];
        const b = cur[i + 1];
        next.push({ x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y });
        next.push({ x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y });
      }
      next.push(cur[n - 1]);
      cur = next;
    }
    return cur;
  }

  function bridgeGapSmooth(pts) {
    const n = pts.length;
    if (n < 3) return pts.slice();
    const first = pts[0];
    const last = pts[n - 1];
    const gap = distXY(last, first);
    if (gap <= 4) {
      // Drop duplicate final point so closed loop doesn't stall
      return gap < 1.5 ? pts.slice(0, -1) : pts.slice();
    }
    // Smooth cubic Hermite bridge between last -> first
    const prevLast = pts[n - 2];
    const nextFirst = pts[1];
    const t0x = last.x - prevLast.x;
    const t0y = last.y - prevLast.y;
    const t0l = Math.hypot(t0x, t0y) || 1;
    const t1x = nextFirst.x - first.x;
    const t1y = nextFirst.y - first.y;
    const t1l = Math.hypot(t1x, t1y) || 1;

    const scale = Math.min(gap * 0.55, 24);
    const m0x = (t0x / t0l) * scale;
    const m0y = (t0y / t0l) * scale;
    const m1x = (t1x / t1l) * scale;
    const m1y = (t1y / t1l) * scale;

    const steps = clamp(Math.round(gap / 5), 2, 14);
    const out = pts.slice();
    for (let k = 1; k < steps; k++) {
      const s = k / steps;
      const s2 = s * s;
      const s3 = s2 * s;
      const h00 = 2 * s3 - 3 * s2 + 1;
      const h10 = s3 - 2 * s2 + s;
      const h01 = -2 * s3 + 3 * s2;
      const h11 = s3 - s2;
      out.push({
        x: h00 * last.x + h10 * m0x + h01 * first.x + h11 * m1x,
        y: h00 * last.y + h10 * m0y + h01 * first.y + h11 * m1y
      });
    }
    return out;
  }

  function resampleClosed(pts, targetCount) {
    const n = pts.length;
    const cum = [0];
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      cum.push(cum[i] + distXY(a, b));
    }
    const perim = cum[n];
    if (perim < 1) return { ring: pts, perim: 0 };

    const ring = [];
    let seg = 0;
    for (let i = 0; i < targetCount; i++) {
      const s = (i / targetCount) * perim;
      while (seg < n - 1 && cum[seg + 1] < s) seg++;
      const a = pts[seg];
      const b = pts[(seg + 1) % n];
      const len = cum[seg + 1] - cum[seg] || 1;
      const t = clamp((s - cum[seg]) / len, 0, 1);
      ring.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }

    // Compute unit tangents, outward normals, and local curvature
    const m = ring.length;
    for (let i = 0; i < m; i++) {
      const prev = ring[(i - 1 + m) % m];
      const cur = ring[i];
      const next = ring[(i + 1) % m];
      const tx = next.x - prev.x;
      const ty = next.y - prev.y;
      const tl = Math.hypot(tx, ty) || 1;
      cur.tx = tx / tl;
      cur.ty = ty / tl;
      cur.nx = -cur.ty;
      cur.ny = cur.tx;

      // Turning angle curvature estimate
      const v1x = cur.x - prev.x, v1y = cur.y - prev.y;
      const v2x = next.x - cur.x, v2y = next.y - cur.y;
      const l1 = Math.hypot(v1x, v1y) || 1;
      const l2 = Math.hypot(v2x, v2y) || 1;
      const dot = clamp((v1x * v2x + v1y * v2y) / (l1 * l2), -1, 1);
      const ang = Math.acos(dot);
      cur.curv = ang / Math.max((l1 + l2) * 0.5, 1);
    }

    return { ring, perim };
  }

  function detectLoopMode(rawPts) {
    if (!rawPts || rawPts.length < 4) return 'loop';
    const len = totalDistance(rawPts);
    const gap = haversine(rawPts[0], rawPts[rawPts.length - 1]);
    return gap <= Math.max(95, len * 0.48) ? 'loop' : 'bounce';
  }

  // Build an idealized smooth closed loop from raw GPS or drawn map points
  function prepareBaseLap(rawPts, mode = 'auto') {
    if (!rawPts || rawPts.length < 2) {
      throw new Error('Нужно хотя бы 2 точки маршрута');
    }
    const { origin, mLon, xy } = project(rawPts);
    const cleaned = cleanXY(xy);
    if (cleaned.length < 2) {
      throw new Error('Маршрут слишком короткий — пройдите или отметьте хотя бы 20 м');
    }

    let rawLen = 0;
    for (let i = 1; i < cleaned.length; i++) rawLen += distXY(cleaned[i - 1], cleaned[i]);
    if (rawLen < 12) {
      throw new Error('Базовый отрезок слишком короткий (меньше 12 м)');
    }

    const gap = distXY(cleaned[0], cleaned[cleaned.length - 1]);
    let actualMode = mode;
    if (actualMode === 'auto') {
      actualMode = cleaned.length >= 4 && gap <= Math.max(95, rawLen * 0.48) ? 'loop' : 'bounce';
    }

    let closedPoly;
    if (actualMode === 'loop' && cleaned.length >= 3) {
      const bridged = bridgeGapSmooth(cleaned);
      closedPoly = chaikinClosed(bridged, 2);
    } else {
      // Out-and-back: smooth forward leg, then smooth slight offset return leg
      const smoothOpen = chaikinOpen(cleaned, 1);
      const rev = smoothOpen.slice(0, -1).reverse();
      // Slight 1.6m offset on return leg so outbound & inbound look realistic
      const full = smoothOpen.slice();
      for (let i = 1; i < rev.length; i++) {
        const prev = rev[i - 1];
        const cur = rev[i];
        const dx = cur.x - prev.x, dy = cur.y - prev.y;
        const l = Math.hypot(dx, dy) || 1;
        const nx = -dy / l, ny = dx / l;
        const w = Math.sin((i / rev.length) * Math.PI);
        full.push({ x: cur.x + nx * 1.4 * w, y: cur.y + ny * 1.4 * w });
      }
      closedPoly = full;
    }

    const sampleCount = clamp(Math.round(rawLen / 4.2), 40, 180);
    const { ring, perim } = resampleClosed(closedPoly, sampleCount);

    // Also compute clean GeoJSON/latlon preview of the single ideal lap
    const idealLapPoints = ring.map((p) => unproject(p.x, p.y, origin, mLon));
    idealLapPoints.push({ ...idealLapPoints[0] });

    return {
      origin,
      mLon,
      ring,
      perim,
      mode: actualMode,
      idealLapPoints
    };
  }

  // Helper: create a clean oval/circular loop around a lat/lon center (fallback / quick preset)
  function createOvalAround(centerLat, centerLon, perimeterMeters = 210, aspect = 1.35, rotationDeg = 22) {
    const mLon = M_PER_LAT * Math.cos(centerLat * RAD);
    // Approximate ellipse perimeter: P ≈ pi * (3(a+b) - sqrt((3a+b)(a+3b)))
    const b = perimeterMeters / (Math.PI * (3 * (aspect + 1) - Math.sqrt((3 * aspect + 1) * (aspect + 3))));
    const a = b * aspect;
    const rot = rotationDeg * RAD;
    const cosR = Math.cos(rot), sinR = Math.sin(rot);
    const pts = [];
    const n = 28;
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * Math.PI * 2;
      const ex = a * Math.cos(ang);
      const ey = b * Math.sin(ang);
      const rx = ex * cosR - ey * sinR;
      const ry = ex * sinR + ey * cosR;
      pts.push({
        lat: +(centerLat + ry / M_PER_LAT).toFixed(7),
        lon: +(centerLon + rx / mLon).toFixed(7),
        t: Date.now() + i * 3500,
        v: 1.45
      });
    }
    return pts;
  }

  function sampleRing(ring, u) {
    const m = ring.length;
    const pos = ((u % 1) + 1) % 1 * m;
    const i0 = Math.floor(pos) % m;
    const i1 = (i0 + 1) % m;
    const f = pos - Math.floor(pos);
    const a = ring[i0];
    const b = ring[i1];
    return {
      x: a.x + (b.x - a.x) * f,
      y: a.y + (b.y - a.y) * f,
      nx: a.nx + (b.nx - a.nx) * f,
      ny: a.ny + (b.ny - a.ny) * f,
      curv: a.curv + (b.curv - a.curv) * f
    };
  }

  // Main multi-lap synthetic GPS generator
  function generateMultiLapTrack(baseRawPts, opts = {}) {
    const targetMeters = Math.max(50, Number(opts.targetMeters) || 5010);
    const jitterMeters = clamp(Number(opts.jitterMeters ?? 2.8), 0.3, 10);
    const avgSpeedMs = clamp(Number(opts.avgSpeedMs ?? 1.47), 0.55, 16);
    const strideMeters = clamp(Number(opts.strideMeters ?? 0.72), 0.3, 1.5);
    const kcalPerKm = Number(opts.kcalPerKm ?? 57);
    const endTimeMs = Number(opts.endTimeMs ?? Date.now());
    const alignEndToNow = opts.alignEndToNow !== false;
    const startTimeHint = Number(opts.startTimeMs ?? endTimeMs);
    const seed = Number(opts.seed ?? Math.floor(Math.random() * 1e9));
    const mode = opts.mode || 'auto';

    const base = prepareBaseLap(baseRawPts, mode);
    const { origin, mLon, ring, perim } = base;
    const rng = mulberry32(seed);

    // Adaptive sample step so point count stays smooth & compact (~500..1500 pts)
    const stepM = clamp(Math.max(4.5, targetMeters / 1350), 3.8, 16);
    const approxLaps = Math.ceil(targetMeters / Math.max(perim, 15)) + 3;

    // Pre-generate lap-level smooth drift & Fourier harmonic parameters
    const lapParams = [];
    let dX = 0, dY = 0;
    const maxDrift = jitterMeters * 0.95;
    for (let k = 0; k <= approxLaps + 2; k++) {
      if (k === 0) {
        lapParams.push({
          dx: 0,
          dy: 0,
          scale: 0,
          a1: jitterMeters * 0.14 * randNorm(rng),
          p1: rng() * Math.PI * 2,
          a2: jitterMeters * 0.08 * randNorm(rng),
          p2: rng() * Math.PI * 2,
          a3: jitterMeters * 0.05 * randNorm(rng),
          p3: rng() * Math.PI * 2,
          speedBias: 1 + clamp(randNorm(rng) * 0.03, -0.06, 0.06)
        });
      } else {
        // Ornstein-Uhlenbeck damped random walk for realistic satellite/path drift
        dX = clamp(0.68 * dX + randNorm(rng) * jitterMeters * 0.44, -maxDrift, maxDrift);
        dY = clamp(0.68 * dY + randNorm(rng) * jitterMeters * 0.44, -maxDrift, maxDrift);
        lapParams.push({
          dx: dX,
          dy: dY,
          scale: clamp(randNorm(rng) * jitterMeters * 0.35, -jitterMeters * 0.8, jitterMeters * 0.8),
          a1: clamp(randNorm(rng) * jitterMeters * 0.42, -jitterMeters * 0.95, jitterMeters * 0.95),
          p1: rng() * Math.PI * 2,
          a2: clamp(randNorm(rng) * jitterMeters * 0.28, -jitterMeters * 0.65, jitterMeters * 0.65),
          p2: rng() * Math.PI * 2,
          a3: clamp(randNorm(rng) * jitterMeters * 0.16, -jitterMeters * 0.4, jitterMeters * 0.4),
          p3: rng() * Math.PI * 2,
          speedBias: 1 + clamp(randNorm(rng) * 0.038, -0.08, 0.08)
        });
      }
    }

    // Per-km pace drift factors for realistic splits (Отрезки)
    const totalKms = Math.ceil(targetMeters / 1000) + 2;
    const kmBias = [];
    for (let k = 0; k <= totalKms; k++) {
      // Gentle fatigue curve + human variation
      const fatigue = 1 - Math.min(k * 0.005, 0.035);
      kmBias.push(fatigue * (1 + clamp(randNorm(rng) * 0.032, -0.065, 0.065)));
    }

    const phaseA = rng() * Math.PI * 2;
    const phaseB = rng() * Math.PI * 2;
    const maxLatOff = jitterMeters * 1.55;

    const rawPoints = [];
    let accDist = 0;
    let progressS = 0; // parametric arc distance along unperturbed base loop
    const duPerStep = stepM / Math.max(perim, 10);

    function evalPointAt(sDist) {
      const totalU = sDist / Math.max(perim, 10);
      const lapIdx = Math.floor(totalU);
      const u = totalU - lapIdx;
      const pA = lapParams[Math.min(lapIdx, lapParams.length - 1)];
      const pB = lapParams[Math.min(lapIdx + 1, lapParams.length - 1)];
      // C1-smooth blend across the lap so lap seam is invisible
      const w = 0.5 - 0.5 * Math.cos(Math.PI * u);

      const dx = pA.dx + (pB.dx - pA.dx) * w;
      const dy = pA.dy + (pB.dy - pA.dy) * w;
      const sc = pA.scale + (pB.scale - pA.scale) * w;

      const theta = 2 * Math.PI * u;
      const hA = pA.a1 * Math.sin(theta + pA.p1) + pA.a2 * Math.sin(2 * theta + pA.p2) + pA.a3 * Math.sin(3 * theta + pA.p3);
      const hB = pB.a1 * Math.sin(theta + pB.p1) + pB.a2 * Math.sin(2 * theta + pB.p2) + pB.a3 * Math.sin(3 * theta + pB.p3);
      const nRaw = sc + hA * (1 - w) + hB * w;
      const nOff = maxLatOff * Math.tanh(nRaw / (maxLatOff || 1));

      const baseSample = sampleRing(ring, u);
      const nLen = Math.hypot(baseSample.nx, baseSample.ny) || 1;
      const nx = baseSample.nx / nLen;
      const ny = baseSample.ny / nLen;

      // Fade drift smoothly from 0 at exact start point over first ~16m
      const fade = smoothstep(0, 16, sDist);
      const x = baseSample.x + (dx + nx * nOff) * fade;
      const y = baseSample.y + (dy + ny * nOff) * fade;
      const geo = unproject(x, y, origin, mLon);

      // Realistic walking speed modulation
      const kmPos = Math.min(totalKms - 1, sDist / 1000);
      const k0 = Math.floor(kmPos);
      const kf = kmPos - k0;
      const kb = kmBias[k0] + (kmBias[k0 + 1] - kmBias[k0]) * kf;
      const lapSp = pA.speedBias + (pB.speedBias - pA.speedBias) * w;
      const turnFactor = 1 - clamp(baseSample.curv * 4.2, 0, 0.16);
      const wave = 1 + 0.085 * Math.sin(totalU * 2 * Math.PI * 1.13 + phaseA) + 0.055 * Math.sin(totalU * 2 * Math.PI * 2.71 + phaseB);
      const speed = avgSpeedMs * kb * lapSp * turnFactor * wave;

      return { lat: geo.lat, lon: geo.lon, v: Math.max(0.45, speed) };
    }

    // Emit initial point
    const p0 = evalPointAt(0);
    rawPoints.push({ lat: p0.lat, lon: p0.lon, v: p0.v, segDist: 0 });

    const safetyLimit = Math.ceil(targetMeters / Math.max(stepM * 0.4, 1)) + 500;
    let iter = 0;
    while (accDist < targetMeters && iter < safetyLimit) {
      iter++;
      // Tiny step jitter so GPS sampling cadence looks organic
      const jitterStep = stepM * (0.86 + rng() * 0.28);
      progressS += jitterStep;
      const nextP = evalPointAt(progressS);
      const prev = rawPoints[rawPoints.length - 1];
      const seg = haversine(prev, nextP);
      if (seg < 0.4) continue;

      if (accDist + seg >= targetMeters) {
        // Exact interpolation to nail targetMeters cleanly
        const rem = targetMeters - accDist;
        const frac = clamp(rem / seg, 0, 1);
        const finalPt = {
          lat: +(prev.lat + (nextP.lat - prev.lat) * frac).toFixed(7),
          lon: +(prev.lon + (nextP.lon - prev.lon) * frac).toFixed(7),
          v: nextP.v,
          segDist: rem
        };
        accDist += haversine(prev, finalPt);
        rawPoints.push(finalPt);
        break;
      }

      accDist += seg;
      rawPoints.push({ lat: nextP.lat, lon: nextP.lon, v: nextP.v, segDist: seg });
    }

    // Normalize speeds so average speed matches requested avgSpeedMs accurately
    let rawDuration = 0;
    for (let i = 1; i < rawPoints.length; i++) {
      rawDuration += rawPoints[i].segDist / rawPoints[i].v;
    }
    const desiredDuration = accDist / avgSpeedMs;
    const speedScale = rawDuration > 0 ? rawDuration / desiredDuration : 1;

    // Assign realistic monotonic timestamps
    let elapsedMs = 0;
    const timed = [{ lat: rawPoints[0].lat, lon: rawPoints[0].lon, t: 0, v: +(rawPoints[0].v * speedScale).toFixed(2) }];
    for (let i = 1; i < rawPoints.length; i++) {
      const sp = Math.max(0.4, rawPoints[i].v * speedScale);
      const dtMs = (rawPoints[i].segDist / sp) * 1000;
      elapsedMs += dtMs;
      timed.push({
        lat: rawPoints[i].lat,
        lon: rawPoints[i].lon,
        t: Math.round(elapsedMs),
        v: +sp.toFixed(2)
      });
    }

    const totalSeconds = Math.max(1, Math.round(elapsedMs / 1000));
    const startTs = alignEndToNow ? (endTimeMs - totalSeconds * 1000) : startTimeHint;

    const points = timed.map((p) => ({
      lat: p.lat,
      lon: p.lon,
      t: startTs + p.t,
      v: p.v
    }));

    const actualMeters = totalDistance(points);
    const steps = strideMeters > 0
      ? Math.round((actualMeters / strideMeters) * (0.988 + rng() * 0.024))
      : 0;
    const kcal = Math.round((kcalPerKm * actualMeters) / 1000);
    const climb = Math.max(1, Math.round((actualMeters / 1000) * (3.2 + rng() * 2.6)));
    const lapCount = +(actualMeters / Math.max(perim, 1)).toFixed(1);

    return {
      points,
      meters: +actualMeters.toFixed(2),
      seconds: totalSeconds,
      steps,
      kcal,
      climb,
      startTs,
      endTs: startTs + totalSeconds * 1000,
      lapCount,
      basePerimeter: Math.round(perim),
      mode: base.mode
    };
  }

  // Genuine per-kilometer splits from timestamped points
  function computeSplits(pts, totalMeters, totalSeconds) {
    const splits = [];
    if (pts && pts.length >= 2 && totalMeters >= 1000) {
      let acc = 0;
      let nextMark = 1000;
      let prevTime = pts[0].t || 0;
      let hasTimes = (pts[pts.length - 1].t || 0) > (pts[0].t || 0);

      if (hasTimes) {
        for (let i = 1; i < pts.length; i++) {
          if (pts[i].gap) continue;
          const seg = haversine(pts[i - 1], pts[i]);
          if (seg <= 0) continue;
          const t0 = pts[i - 1].t || prevTime;
          const t1 = pts[i].t || t0;
          while (acc + seg >= nextMark) {
            const frac = clamp((nextMark - acc) / seg, 0, 1);
            const crossTime = t0 + (t1 - t0) * frac;
            const splitSec = Math.max(1, Math.round((crossTime - prevTime) / 1000));
            splits.push({ km: Math.round(nextMark / 1000), sec: splitSec, partial: false });
            prevTime = crossTime;
            nextMark += 1000;
          }
          acc += seg;
        }
        // Optional final partial split if >= 150 m
        const remM = acc - (nextMark - 1000);
        if (remM >= 150) {
          const remSec = Math.max(1, Math.round(((pts[pts.length - 1].t || prevTime) - prevTime) / 1000));
          splits.push({
            km: +(acc / 1000).toFixed(2),
            sec: Math.round((remSec * 1000) / remM),
            partial: true
          });
        }
      }
    }

    if (!splits.length && totalMeters >= 100 && totalSeconds > 0) {
      const avgSecPerKm = Math.round((totalSeconds * 1000) / totalMeters);
      const whole = Math.floor(totalMeters / 1000);
      for (let k = 1; k <= Math.max(1, whole); k++) {
        splits.push({ km: whole >= 1 ? k : +(totalMeters / 1000).toFixed(2), sec: avgSecPerKm, partial: whole < 1 });
      }
    }
    return splits;
  }

  return {
    haversine,
    totalDistance,
    detectLoopMode,
    prepareBaseLap,
    createOvalAround,
    generateMultiLapTrack,
    computeSplits
  };
})();
