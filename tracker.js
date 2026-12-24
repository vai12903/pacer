// Tracker: persistent state, GPS tracking, accelerometer steps, wake lock, voice coach & RouteEngine bridge
const MODES = [
  ['walk', 'Прогулка на улице', 'Ходить', 'Ходьба', 0.72, 57, 1.47, 4.7],
  ['run',  'Бег на улице',      'Бегать', 'Бег',    1.04, 72, 2.75, 12.0],
  ['hike', 'Пеший туризм',      'Идти',   'Поход',  0.68, 65, 1.32, 5.0],
  ['bike', 'Ездить',            'Ездить', 'Велосипед', 0, 26, 4.80, 26.0]
];
// [0:icon, 1:setupTitle, 2:startVerb, 3:label, 4:strideMult, 5:kcalPerKm, 6:defaultSpeedMs, 7:maxSpeedMs]

// Default fallback center: Ufa (USATU / UUST campus area) until live GPS locks
const DEFAULT_CENTER = { lat: 54.72485, lon: 55.94265 };

const STORE_KEY = 'pacer.v3.state';
const DEMO_KEY = 'pacer.v3.demo';
const IS_DEMO = new URLSearchParams(location.search).get('demo') === '1';

function defaultDB() {
  return {
    records: [],
    goal: 6000,
    stride: 72,
    weight: [],
    pressure: [],
    voice: false,
    awake: true,
    motion: true,
    countdown: true,
    goalMinutes: 0,
    active: null,
    teams: [],
    layer: 0, // 0: dark street, 1: light street, 2: satellite
    savedLoops: []
  };
}

function buildDemoDB() {
  const base = defaultDB();
  const now = Date.now();
  const day = 86400000;
  // Create a realistic sample GPS loop workout around Ufa campus
  const oval = RouteEngine.createOvalAround(DEFAULT_CENTER.lat, DEFAULT_CENTER.lon, 220, 1.35, 18);
  const sample = RouteEngine.generateMultiLapTrack(oval, {
    targetMeters: 5010,
    jitterMeters: 2.6,
    avgSpeedMs: 1.49,
    strideMeters: 0.72,
    kcalPerKm: 57,
    endTimeMs: now - 3600 * 1000 * 2,
    seed: 20261223
  });
  base.records = [
    {
      id: 'demo-1',
      type: 0,
      at: sample.startTs,
      seconds: sample.seconds,
      meters: sample.meters,
      steps: sample.steps,
      kcal: sample.kcal,
      climb: sample.climb,
      points: sample.points,
      source: 'gps',
      photo: null
    },
    {
      id: 'demo-2',
      type: 0,
      at: now - day - 3600 * 1000 * 5,
      seconds: 2640,
      meters: 3820,
      steps: 5310,
      kcal: 218,
      climb: 15,
      points: RouteEngine.generateMultiLapTrack(oval, {
        targetMeters: 3820,
        jitterMeters: 2.5,
        avgSpeedMs: 1.45,
        endTimeMs: now - day - 3600 * 1000 * 4,
        seed: 98123
      }).points,
      source: 'gps',
      photo: null
    },
    {
      id: 'demo-3',
      type: 0,
      at: now - day * 2 - 3600 * 1000 * 3,
      seconds: 1920,
      meters: 2760,
      steps: 3850,
      kcal: 157,
      climb: 11,
      points: [],
      source: 'manual',
      photo: null
    }
  ];
  base.weight = [
    { at: now - day * 6, kg: 65.4 },
    { at: now - day * 2, kg: 65.1 },
    { at: now, kg: 65.0 }
  ];
  return base;
}

let db = loadDB();

function loadDB() {
  try {
    const key = IS_DEMO ? DEMO_KEY : STORE_KEY;
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      return Object.assign(defaultDB(), parsed);
    }
  } catch (_) {}
  return IS_DEMO ? buildDemoDB() : defaultDB();
}

function saveDB() {
  try {
    const key = IS_DEMO ? DEMO_KEY : STORE_KEY;
    localStorage.setItem(key, JSON.stringify(db));
  } catch (err) {
    // If quota exceeded due to photos or huge tracks, prune oldest photos first
    console.warn('saveDB warning:', err);
  }
}

// Formatting helpers
function fmtNum(n) {
  return Math.round(n || 0).toLocaleString('ru-RU');
}

function fmtKm(meters) {
  const km = (meters || 0) / 1000;
  return km.toFixed(2).replace('.', ',');
}

function fmtKm1(meters) {
  const km = (meters || 0) / 1000;
  return km.toFixed(1).replace('.', ',');
}

function fmtClock(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (x) => String(x).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(ss)}`;
}

function fmtShortDuration(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (x) => String(x).padStart(2, '0');
  if (h > 0) return `${h}:${pad(m)}:${pad(ss)}`;
  return `${pad(m)}:${pad(ss)}`;
}

function fmtSaveDuration(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (x) => String(x).padStart(2, '0');
  if (h > 0) return `${h}ч ${pad(m)}m`;
  return `${pad(m)}m ${pad(ss)}s`;
}

function fmtDetailTimestamp(ts) {
  const d = new Date(ts);
  const months = ['янв.', 'февр.', 'мар.', 'апр.', 'мая', 'июн.', 'июл.', 'авг.', 'сент.', 'окт.', 'нояб.', 'дек.'];
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()} г. ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function defaultWorkoutTitle(ts, type = 0) {
  const d = new Date(ts);
  const days = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
  const h = d.getHours();
  const tod = h < 6 ? 'Ночь' : h < 12 ? 'Утро' : h < 18 ? 'День' : 'Вечер';
  const m = MODES[type || 0] || MODES[0];
  return `${days[d.getDay()]} ${tod} ${m[2]}`;
}

function isNightTime(ts) {
  const h = new Date(ts).getHours();
  return h >= 18 || h < 6;
}

function fmtActiveHm(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}ч ${m}м`;
  return `${m}м`;
}

function fmtPace(sec, meters) {
  if (!meters || meters < 5 || !sec || sec <= 0) return '--';
  const spk = Math.round((sec * 1000) / meters);
  if (spk > 59999) return '--';
  const m = Math.floor(spk / 60);
  const s = spk % 60;
  return `${m}'${String(s).padStart(2, '0')}"`;
}

function fmtPaceSec(spk) {
  if (!spk || !isFinite(spk) || spk <= 0 || spk > 59999) return '--';
  const m = Math.floor(spk / 60);
  const s = Math.round(spk % 60);
  return `${m}'${String(s).padStart(2, '0')}"`;
}

function fmtSpeed(sec, meters) {
  if (!meters || meters < 10 || !sec || sec <= 0) return '0,0';
  const kmh = (meters / 1000) / (sec / 3600);
  return kmh.toFixed(1).replace('.', ',');
}

function calcKcal(r) {
  if (r.kcal != null && r.kcal > 0) return Math.round(r.kcal);
  const m = MODES[r.type || 0] || MODES[0];
  return Math.round((m[5] * (r.meters || 0)) / 1000 || (r.steps || 0) * 0.032);
}

function strideFor(type) {
  const m = MODES[type || 0] || MODES[0];
  return m[4] * ((db.stride || 72) / 72);
}

function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function fmtWhen(ts) {
  const d = new Date(ts);
  const today = dayKey(Date.now());
  const yest = dayKey(Date.now() - 86400000);
  const dk = dayKey(ts);
  const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (dk === today) return `Сегодня, ${time}`;
  if (dk === yest) return `Вчера, ${time}`;
  const date = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
  return `${date}, ${time}`;
}

function fmtMonth(ts) {
  return new Date(ts).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
}

function originLabel(r) {
  if (r.points && r.points.length >= 2) return 'GPS';
  if (r.source === 'timer') return 'Таймер';
  return 'Вручную';
}

// Live GPS + Accelerometer + Session Manager
const tracker = {
  watchId: null,
  lastFix: null,      // { lat, lon, acc, alt, altAcc, t, speed }
  gpsError: '',
  gpsStatus: 'search', // 'search' | 'ok' | 'denied' | 'error'
  wakeLock: null,
  motionActive: false,
  motionBaseline: 9.81,
  lastPeakAt: 0,
  peakRun: 0,
  segmentMotionSteps: 0,
  stepFraction: 0,
  breakRoute: false,
  lastAnnouncedKm: 0,
  goalAnnounced: false,
  tickTimer: null,
  onUpdate: null,     // callback set by app.js

  init() {
    // Auto-pause an interrupted active session after page reload
    if (db.active && db.active.since) {
      const delta = Math.max(0, Math.floor((Date.now() - db.active.since) / 1000));
      db.active.seconds = (db.active.seconds || 0) + Math.min(delta, 7200);
      db.active.since = null;
      db.active.paused = true;
      saveDB();
    }
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && db.active && db.active.since) {
        this.breakRoute = true;
      } else if (!document.hidden && db.active && db.active.since && db.awake) {
        this.keepAwake();
      }
    });
    this.startTick();
  },

  startTick() {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = setInterval(() => {
      if (db.active && db.active.since) {
        const secs = this.activeSeconds();
        if (db.goalMinutes > 0 && !this.goalAnnounced && secs >= db.goalMinutes * 60) {
          this.goalAnnounced = true;
          this.speak(`Цель ${db.goalMinutes} минут достигнута`);
          if (window.showFlash) window.showFlash(`Цель ${db.goalMinutes} мин достигнута!`);
        }
        if (this.onUpdate) this.onUpdate('tick');
      }
    }, 1000);
  },

  activeSeconds() {
    const a = db.active;
    if (!a) return 0;
    const extra = a.since ? Math.max(0, Math.floor((Date.now() - a.since) / 1000)) : 0;
    return (a.seconds || 0) + extra;
  },

  signalQuality() {
    if (!this.lastFix) return 'none';
    const age = Date.now() - this.lastFix.t;
    if (age > 25000) return 'poor';
    if (this.lastFix.acc <= 14) return 'strong';
    if (this.lastFix.acc <= 28) return 'fair';
    return 'poor';
  },

  startGPS() {
    if (!('geolocation' in navigator)) {
      this.gpsStatus = 'error';
      this.gpsError = 'GPS не поддерживается браузером';
      if (this.onUpdate) this.onUpdate('gps');
      return;
    }
    if (this.watchId != null) return;
    this.gpsStatus = 'search';
    this.gpsError = '';
    try {
      this.watchId = navigator.geolocation.watchPosition(
        (pos) => this.onGeoSuccess(pos),
        (err) => this.onGeoError(err),
        { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 }
      );
    } catch (e) {
      this.gpsStatus = 'error';
      this.gpsError = 'Не удалось запустить GPS';
    }
    if (this.onUpdate) this.onUpdate('gps');
  },

  stopGPS() {
    if (this.watchId != null) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
  },

  onGeoError(err) {
    if (err.code === 1) {
      this.gpsStatus = 'denied';
      this.gpsError = 'Нет доступа к GPS';
    } else if (err.code === 2) {
      this.gpsStatus = 'error';
      this.gpsError = 'Поиск спутников GPS...';
    } else {
      this.gpsStatus = 'search';
      this.gpsError = 'Поиск сигнала GPS...';
    }
    if (this.onUpdate) this.onUpdate('gps');
  },

  onGeoSuccess(pos) {
    const c = pos.coords;
    const now = Date.now();
    const fix = {
      lat: c.latitude,
      lon: c.longitude,
      acc: c.accuracy || 20,
      alt: c.altitude,
      altAcc: c.altitudeAccuracy,
      speed: c.speed,
      t: pos.timestamp && Math.abs(now - pos.timestamp) < 30000 ? pos.timestamp : now
    };
    const prevFix = this.lastFix;
    this.lastFix = fix;
    this.gpsStatus = 'ok';
    this.gpsError = '';

    if (db.active && db.active.since) {
      this.ingestFix(fix, prevFix);
    }
    if (this.onUpdate) this.onUpdate('gps');
  },

  ingestFix(fix, prevFix) {
    const a = db.active;
    if (!a) return;
    // Reject bad accuracy fixes
    if (fix.acc > 38) return;
    if (prevFix && fix.t < prevFix.t) return;
    if (prevFix && fix.t - prevFix.t < 12000 && fix.acc > prevFix.acc * 3.2 && fix.acc > 22) return;

    const pts = a.points;
    if (!pts.length) {
      pts.push({ lat: +fix.lat.toFixed(7), lon: +fix.lon.toFixed(7), t: fix.t, v: 0, alt: fix.alt, altAcc: fix.altAcc });
      a.basePoints = null;
      saveDB();
      return;
    }

    const last = pts[pts.length - 1];
    const dt = Math.max(0.5, (fix.t - last.t) / 1000);
    const rawDist = RouteEngine.haversine(last, fix);
    const maxSpeed = (MODES[a.type || 0] || MODES[0])[7];

    // Noise/drift filter
    const mDelta = this.segmentMotionSteps;
    const minMove = Math.max(2.6, Math.min(16, fix.acc * (mDelta >= 2 ? 0.50 : 0.78)));
    if (rawDist < minMove) return;

    const speed = rawDist / dt;
    if (speed > maxSpeed) return;
    if (speed < 0.22 && mDelta < 2 && rawDist < Math.max(15, fix.acc * 1.6)) return;

    // Gentle live smoothing (blends 82% current + 18% momentum) for cleaner live curve
    let lat = fix.lat;
    let lon = fix.lon;
    if (!this.breakRoute && pts.length >= 2 && rawDist < 25) {
      const pPrev = pts[pts.length - 2];
      const predLat = last.lat + (last.lat - pPrev.lat) * 0.5;
      const predLon = last.lon + (last.lon - pPrev.lon) * 0.5;
      lat = lat * 0.84 + predLat * 0.16;
      lon = lon * 0.84 + predLon * 0.16;
    }

    const pt = {
      lat: +lat.toFixed(7),
      lon: +lon.toFixed(7),
      t: fix.t,
      v: +speed.toFixed(2)
    };
    if (this.breakRoute) {
      pt.gap = true;
      this.breakRoute = false;
    }

    const segDist = pt.gap ? 0 : RouteEngine.haversine(last, pt);
    pts.push(pt);
    a.meters = +(a.meters + segDist).toFixed(2);

    // Climb tracking
    if (fix.alt != null && last.alt != null && (fix.altAcc || 99) < 15) {
      const rise = fix.alt - last.alt;
      if (rise > 2.5 && rise < 28) {
        a.climb = (a.climb || 0) + Math.round(rise);
        pt.alt = fix.alt;
      }
    } else if (fix.alt != null) {
      pt.alt = fix.alt;
    }

    // Step fallback if accelerometer didn't count steps on this segment
    const st = strideFor(a.type);
    if (st > 0 && this.segmentMotionSteps === 0 && segDist > 0) {
      const est = segDist / st + this.stepFraction;
      const whole = Math.floor(est);
      this.stepFraction = est - whole;
      a.steps = (a.steps || 0) + whole;
    }
    this.segmentMotionSteps = 0;

    // Recompute calories
    const m = MODES[a.type || 0] || MODES[0];
    a.kcal = Math.round((m[5] * a.meters) / 1000);

    // Announce full kilometers
    const fullKm = Math.floor(a.meters / 1000);
    if (fullKm > this.lastAnnouncedKm) {
      this.lastAnnouncedKm = fullKm;
      const pTxt = fmtPace(this.activeSeconds(), a.meters);
      this.speak(`Пройдено ${fullKm} километров. Средний темп ${pTxt.replace('′', ' минут ').replace('″', ' секунд')}`);
      if (window.showFlash) window.showFlash(`${fullKm} км пройдено · темп ${pTxt}`);
    }

    // Keep basePoints cleared while naturally recording fresh GPS
    if (!a.generatedMeta) a.basePoints = null;
    saveDB();
  },

  requestMotion(type) {
    if (!db.motion || type === 3) return;
    if (typeof DeviceMotionEvent === 'undefined') return;
    const attach = () => {
      if (this.motionActive) return;
      this.motionActive = true;
      window.addEventListener('devicemotion', this._onMotionBound);
    };
    if (typeof DeviceMotionEvent.requestPermission === 'function') {
      DeviceMotionEvent.requestPermission().then((r) => { if (r === 'granted') attach(); }).catch(() => {});
    } else {
      attach();
    }
  },

  stopMotion() {
    if (!this.motionActive) return;
    this.motionActive = false;
    window.removeEventListener('devicemotion', this._onMotionBound);
  },

  _onMotion(e) {
    if (!db.active || !db.active.since || db.active.type === 3) return;
    const acc = e.accelerationIncludingGravity;
    if (!acc || acc.x == null) return;
    const mag = Math.hypot(acc.x || 0, acc.y || 0, acc.z || 0);
    this.motionBaseline = this.motionBaseline * 0.92 + mag * 0.08;
    const diff = mag - this.motionBaseline;
    const now = Date.now();
    const minInterval = db.active.type === 1 ? 238 : 315;
    if (diff > 1.12 && now - this.lastPeakAt > minInterval) {
      this.lastPeakAt = now;
      this.peakRun++;
      if (this.peakRun >= 2) {
        db.active.steps = (db.active.steps || 0) + 1;
        this.segmentMotionSteps++;
      }
    } else if (now - this.lastPeakAt > 1600) {
      this.peakRun = 0;
    }
  },

  async keepAwake() {
    if (!db.awake || !('wakeLock' in navigator)) return;
    try {
      if (!this.wakeLock) {
        this.wakeLock = await navigator.wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => { this.wakeLock = null; });
      }
    } catch (_) {}
  },

  releaseAwake() {
    if (this.wakeLock) {
      this.wakeLock.release().catch(() => {});
      this.wakeLock = null;
    }
  },

  speak(text) {
    if (!db.voice || !('speechSynthesis' in window)) return;
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'ru-RU';
      speechSynthesis.cancel();
      speechSynthesis.speak(u);
    } catch (_) {}
  },

  startWorkout(type = 0, prebuiltPoints = null) {
    const now = Date.now();
    this.lastAnnouncedKm = 0;
    this.goalAnnounced = false;
    this.stepFraction = 0;
    this.segmentMotionSteps = 0;
    this.breakRoute = false;

    const pts = prebuiltPoints && prebuiltPoints.length ? prebuiltPoints.slice() : [];
    if (!pts.length && this.lastFix && this.lastFix.acc <= 40) {
      pts.push({
        lat: +this.lastFix.lat.toFixed(7),
        lon: +this.lastFix.lon.toFixed(7),
        t: now,
        v: 0
      });
    }

    const initDist = pts.length >= 2 ? RouteEngine.totalDistance(pts) : 0;
    const m = MODES[type] || MODES[0];

    db.active = {
      id: 'w-' + now,
      type,
      at: now,
      since: now,
      paused: false,
      seconds: 0,
      meters: +initDist.toFixed(2),
      steps: initDist > 0 && strideFor(type) > 0 ? Math.round(initDist / strideFor(type)) : 0,
      kcal: Math.round((m[5] * initDist) / 1000),
      climb: 0,
      points: pts,
      basePoints: null,
      generatedMeta: null,
      photo: null
    };
    saveDB();
    this.startGPS();
    this.requestMotion(type);
    this.keepAwake();
    this.speak('Тренировка началась');
  },

  pauseWorkout() {
    const a = db.active;
    if (!a || !a.since) return;
    a.seconds = this.activeSeconds();
    a.since = null;
    a.paused = true;
    this.breakRoute = true;
    saveDB();
    this.speak('Пауза');
    if (this.onUpdate) this.onUpdate('state');
  },

  resumeWorkout() {
    const a = db.active;
    if (!a || a.since) return;
    a.since = Date.now();
    a.paused = false;
    this.breakRoute = true;
    saveDB();
    this.startGPS();
    this.requestMotion(a.type);
    this.keepAwake();
    this.speak('Тренировка возобновлена');
    if (this.onUpdate) this.onUpdate('state');
  },

  // Apply multi-lap circle generation onto active workout (or a saved record)
  applyLapGeneration(targetRecord, opts) {
    const rec = targetRecord || db.active;
    if (!rec) throw new Error('Нет активной тренировки');

    // Preserve original walked lap so user can tweak km or re-roll cleanly
    if (!rec.basePoints || rec.basePoints.length < 2) {
      rec.basePoints = (rec.points || []).map((p) => ({ lat: p.lat, lon: p.lon, t: p.t, v: p.v }));
    }

    let sourcePts = opts.customBasePoints && opts.customBasePoints.length >= 2
      ? opts.customBasePoints
      : rec.basePoints;

    if (!sourcePts || sourcePts.length < 2) {
      throw new Error('Сначала пройдите 1 круг с GPS или отметьте круг на карте');
    }

    // Save custom drawn points as basePoints too
    if (opts.customBasePoints && opts.customBasePoints.length >= 2) {
      rec.basePoints = opts.customBasePoints.map((p) => ({ lat: p.lat, lon: p.lon, t: p.t || Date.now(), v: p.v || 1.45 }));
    }

    const m = MODES[rec.type || 0] || MODES[0];
    const nowMs = Date.now();
    const timeMode = opts.timeMode || 'smart'; // 'smart' | 'endNow' | 'now' | 'custom'
    const result = RouteEngine.generateMultiLapTrack(sourcePts, {
      targetMeters: opts.targetMeters,
      mode: opts.mode || 'auto',
      jitterMeters: opts.jitterMeters ?? 2.8,
      avgSpeedMs: opts.avgSpeedMs || m[6],
      strideMeters: strideFor(rec.type || 0),
      kcalPerKm: m[5],
      endTimeMs: nowMs,
      alignEndToNow: true,
      startTimeMs: rec.at,
      seed: opts.seed
    });

    // Compute accurate start timestamp using device's real local clock
    let finalStartTs = result.startTs;
    if (timeMode === 'now') {
      finalStartTs = nowMs;
    } else if (timeMode === 'custom' && opts.customStartMs) {
      finalStartTs = opts.customStartMs;
    } else if (timeMode === 'smart') {
      // Keep finish = now (start = now - duration) during the day,
      // but never roll backward across midnight into yesterday unexpectedly
      if (dayKey(result.startTs) !== dayKey(nowMs)) {
        finalStartTs = nowMs;
      }
    }

    // Shift point timestamps to match finalStartTs consistently
    const shiftMs = finalStartTs - result.startTs;
    if (shiftMs !== 0) {
      for (const p of result.points) p.t += shiftMs;
    }

    rec.points = result.points;
    rec.meters = result.meters;
    rec.seconds = result.seconds;
    rec.steps = result.steps;
    rec.kcal = result.kcal;
    rec.climb = result.climb;
    rec.at = finalStartTs;
    rec.source = 'gps';
    rec.generatedMeta = {
      targetMeters: opts.targetMeters,
      jitterMeters: opts.jitterMeters ?? 2.8,
      lapCount: result.lapCount,
      basePerimeter: result.basePerimeter,
      mode: result.mode,
      timeMode
    };
    if (rec === db.active) {
      rec.since = null;
      rec.paused = true;
      this.lastAnnouncedKm = Math.floor(rec.meters / 1000);
    }
    saveDB();
    if (this.onUpdate) this.onUpdate('state');
    return result;
  },

  restoreBaseTrack(targetRecord) {
    const rec = targetRecord || db.active;
    if (!rec || !rec.basePoints || rec.basePoints.length < 2) return false;
    rec.points = rec.basePoints.map((p) => ({ ...p }));
    rec.meters = +RouteEngine.totalDistance(rec.points).toFixed(2);
    const m = MODES[rec.type || 0] || MODES[0];
    const dt = rec.points.length >= 2 && rec.points[rec.points.length - 1].t > rec.points[0].t
      ? Math.max(1, Math.round((rec.points[rec.points.length - 1].t - rec.points[0].t) / 1000))
      : Math.max(1, Math.round(rec.meters / m[6]));
    rec.seconds = dt;
    rec.steps = strideFor(rec.type || 0) > 0 ? Math.round(rec.meters / strideFor(rec.type || 0)) : 0;
    rec.kcal = Math.round((m[5] * rec.meters) / 1000);
    rec.generatedMeta = null;
    saveDB();
    if (this.onUpdate) this.onUpdate('state');
    return true;
  },

  finishWorkout(meta = {}) {
    const a = db.active;
    if (!a) return null;
    const secs = this.activeSeconds();
    const nowMs = Date.now();
    // Refresh timestamp cleanly to phone's real clock on save when auto-aligned
    let savedAt = a.at || nowMs;
    if (a.generatedMeta && a.generatedMeta.timeMode === 'now') {
      savedAt = nowMs;
    } else if (a.generatedMeta && (a.generatedMeta.timeMode === 'smart' || a.generatedMeta.timeMode === 'endNow')) {
      const candidate = nowMs - secs * 1000;
      savedAt = (a.generatedMeta.timeMode === 'smart' && dayKey(candidate) !== dayKey(nowMs)) ? nowMs : candidate;
    }
    const record = {
      id: a.id || ('w-' + nowMs),
      type: meta.type != null ? meta.type : (a.type || 0),
      title: (meta.title || '').trim(),
      note: (meta.note || '').trim(),
      privacy: meta.privacy || 'public',
      at: savedAt,
      seconds: secs,
      meters: +Number(a.meters || 0).toFixed(2),
      steps: Math.round(a.steps || 0),
      kcal: calcKcal({ ...a, seconds: secs, type: meta.type != null ? meta.type : a.type }),
      climb: Math.round(a.climb || 0),
      points: (a.points || []).map((p) => ({
        lat: p.lat,
        lon: p.lon,
        t: p.t,
        v: p.v,
        ...(p.gap ? { gap: 1 } : {})
      })),
      basePoints: a.basePoints ? a.basePoints.slice() : null,
      source: (a.points && a.points.length >= 2) ? 'gps' : 'timer',
      photo: a.photo || null
    };
    db.records.unshift(record);
    db.active = null;
    saveDB();
    this.stopMotion();
    this.releaseAwake();
    const mins = Math.floor(secs / 60);
    const remS = secs % 60;
    this.speak(`Деятельность завершена. Время ${mins} минут ${remS} секунд. Расстояние ${fmtKm(record.meters)} километра`);
    if (this.onUpdate) this.onUpdate('finish');
    return record;
  },

  discardWorkout() {
    db.active = null;
    saveDB();
    this.stopMotion();
    this.releaseAwake();
    if (this.onUpdate) this.onUpdate('discard');
  }
};

tracker._onMotionBound = tracker._onMotion.bind(tracker);
