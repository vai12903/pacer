// App: Complete Pacer-faithful PWA UI, screens, sheets, interactive lap drawing & multi-lap generator
(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const appEl = $('#app');
  const overlayEl = $('#overlay');
  const flashEl = $('#flash');
  const cameraEl = $('#camera');
  const printoutEl = $('#printout');

  const LAYER_NAMES = ['Тёмная карта', 'Светлая карта', 'Спутник'];
  const DAY_SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

  const ui = {
    page: db.active ? 'live' : 'home',
    prevPage: 'home',
    selectedDay: startOfDay(Date.now()),
    gpsMode: 0,
    countVal: 3,
    countTimer: null,
    detailId: null,
    justSaved: false,
    saveDraft: { title: '', note: '', privacy: 'public', type: 0 },
    historyFilter: -1, // -1 = all
    statsTab: 0,
    statsRange: 0,     // 0: 7d, 1: 30d, 2: 6m, 3: 1y
    compTab: 0,
    feedTab: 0,
    drawMode: false,
    drawReturnTo: 'live', // 'live' | 'gps'
    drawMeta: { count: 0, perim: 0 },
    cameraTarget: null    // 'active' | recordId | 'home'
  };

  let flashTimer = null;
  function showFlash(msg, ms = 2400) {
    if (!flashEl) return;
    flashEl.textContent = msg;
    flashEl.classList.add('show');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => flashEl.classList.remove('show'), ms);
  }
  window.showFlash = showFlash;

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function parseDecimal(val, fallback = 0) {
    const n = parseFloat(String(val ?? '').trim().replace(',', '.').replace(/\s+/g, ''));
    return Number.isFinite(n) ? n : fallback;
  }

  function toDateTimeLocal(ts) {
    const d = new Date(ts);
    const pad = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function parseDateTimeLocal(val, fallbackTs) {
    if (!val) return fallbackTs;
    const d = new Date(val);
    return Number.isFinite(d.getTime()) ? d.getTime() : fallbackTs;
  }

  // Register Service Worker for offline PWA installation on Android
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Aggregation helpers
  function recordsForDay(dayTs) {
    const k = dayKey(dayTs);
    return db.records.filter((r) => dayKey(r.at) === k);
  }

  function dayTotals(dayTs) {
    const rows = recordsForDay(dayTs);
    let steps = 0, meters = 0, seconds = 0, kcal = 0;
    for (const r of rows) {
      steps += r.steps || 0;
      meters += r.meters || 0;
      seconds += r.seconds || 0;
      kcal += calcKcal(r);
    }
    return { rows, steps, meters, seconds, kcal };
  }

  function last7Days() {
    const today0 = startOfDay(Date.now());
    const out = [];
    for (let i = 6; i >= 0; i--) {
      const ts = today0 - i * 86400000;
      const t = dayTotals(ts);
      out.push({ ts, dow: DAY_SHORT[new Date(ts).getDay()], ...t });
    }
    return out;
  }

  // Navigation
  function go(page, opts = {}) {
    if (ui.page !== page) {
      ui.prevPage = ui.page;
    }
    if ((ui.page === 'detail' || ui.page === 'save') && page !== 'detail' && page !== 'save') {
      Maps.destroyDetail();
    }
    if ((ui.page === 'gps' || ui.page === 'live') && page !== 'gps' && page !== 'live') {
      ui.drawMode = false;
      Maps.destroyMain();
    }
    if (ui.countTimer && page !== 'count') {
      clearInterval(ui.countTimer);
      ui.countTimer = null;
    }
    ui.page = page;
    ui.justSaved = Boolean(opts.justSaved);
    if (opts.detailId) ui.detailId = opts.detailId;
    closeSheet();
    render();
  }

  function openSheet(html, opts = {}) {
    overlayEl.classList.toggle('centerModal', Boolean(opts.center));
    overlayEl.innerHTML = `<div class="sheet">${opts.center ? '' : '<span class="grab"></span>'}${html}</div>`;
    overlayEl.classList.add('visible');
    overlayEl.setAttribute('aria-hidden', 'false');
    if (opts.onMount) opts.onMount(overlayEl);
  }

  function closeSheet() {
    overlayEl.classList.remove('visible', 'centerModal');
    overlayEl.setAttribute('aria-hidden', 'true');
    overlayEl.innerHTML = '';
  }

  overlayEl.addEventListener('click', (e) => {
    if (e.target === overlayEl) closeSheet();
  });

  // Camera input handler (resizes photo to keep localStorage lightweight)
  cameraEl.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    cameraEl.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 820;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.74);
        if (ui.cameraTarget === 'active' && db.active) {
          db.active.photo = dataUrl;
          saveDB();
          showFlash('Фото прикреплено к тренировке');
        } else if (ui.cameraTarget) {
          const rec = db.records.find((r) => r.id === ui.cameraTarget);
          if (rec) {
            rec.photo = dataUrl;
            saveDB();
            showFlash('Фото сохранено');
            render();
          }
        }
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });

  function triggerPhoto(target) {
    ui.cameraTarget = target;
    cameraEl.click();
  }

  // ==================== RENDER COMPONENTS ====================

  function bottomNav(activeTab) {
    const items = [
      ['home', 'shoe', 'Дом'],
      ['stats', 'stats', 'Статистика'],
      ['league', 'league', 'Лига'],
      ['comp', 'group', 'Соревнования'],
      ['feed', 'feed', 'Лента'],
      ['more', 'more', 'Еще']
    ];
    return `<nav class="bottomNav" aria-label="Навигация">
      ${items.map(([id, ic, lbl]) => `
        <button type="button" class="${activeTab === id ? 'chosen' : ''}" data-nav="${id}">
          ${icon(ic, 23)}
          <small>${lbl}</small>
        </button>
      `).join('')}
    </nav>`;
  }

  function homeHeader(isGps) {
    return `<header>
      <div class="left">
        <button type="button" class="avatar" data-act="settings" aria-label="Настройки">
          ${IS_DEMO ? 'Д' : icon('friends', 18)}
        </button>
      </div>
      <div class="center">
        <button type="button" class="htab ${!isGps ? 'on' : ''}" data-go="home">Дом</button>
        <button type="button" class="htab ${isGps ? 'on' : ''}" data-go="gps">GPS</button>
      </div>
      <div class="right">
        ${isGps
          ? `<button type="button" class="hdrLink" data-go="history">История</button>`
          : `<button type="button" class="ic" data-act="goalSheet" aria-label="Цель на день">${icon('fire', 25)}</button>`}
      </div>
    </header>`;
  }

  function ringSVG(steps, goal) {
    const ratio = Math.max(0, Math.min(1, goal > 0 ? steps / goal : 0));
    const cx = 140, cy = 136, r = 112;
    const startDeg = -235;
    const sweep = 290;
    const polar = (deg, rad) => {
      const a = (deg * Math.PI) / 180;
      return [cx + rad * Math.cos(a), cy + rad * Math.sin(a)];
    };
    const arcPath = (deg1, deg2, rad) => {
      const [x1, y1] = polar(deg1, rad);
      const [x2, y2] = polar(deg2, rad);
      const large = Math.abs(deg2 - deg1) > 180 ? 1 : 0;
      return `M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${rad} ${rad} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    };

    let ticks = '';
    for (let k = 0; k <= 90; k++) {
      const deg = startDeg + (k / 90) * sweep;
      const major = k % 15 === 0;
      const [x1, y1] = polar(deg, r - (major ? 14 : 11));
      const [x2, y2] = polar(deg, r - 6);
      const lit = k / 90 <= ratio && ratio > 0;
      ticks += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${lit ? '#c2cbd1' : '#46515b'}" stroke-width="${major ? 1.6 : 1}" />`;
    }

    const activeEnd = startDeg + Math.max(2, ratio * sweep);
    const [px, py] = polar(activeEnd, r);

    return `<svg class="ring" viewBox="0 0 280 264" aria-hidden="true">
      <defs>
        <linearGradient id="pacerArc" x1="0%" y1="100%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#216aa6"/>
          <stop offset="100%" stop-color="#2097fa"/>
        </linearGradient>
      </defs>
      <path d="${arcPath(startDeg, startDeg + sweep, r)}" fill="none" stroke="#43494f" stroke-width="5.5" stroke-linecap="round"/>
      ${ticks}
      ${ratio > 0 ? `<path d="${arcPath(startDeg, activeEnd, r)}" fill="none" stroke="url(#pacerArc)" stroke-width="8" stroke-linecap="round"/>` : ''}
      <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="6" fill="#1595ff" stroke="#161c26" stroke-width="2.5"/>
    </svg>`;
  }

  function weekChartHTML(days) {
    const w = 326, h = 62, padX = 23, top = 8, bot = 54;
    const goal = db.goal || 6000;
    const maxVal = Math.max(goal * 1.15, ...days.map((d) => d.steps), 1000);
    const xAt = (idx) => padX + (idx / 6) * (w - padX * 2);
    const yAt = (val) => bot - (Math.min(val, maxVal) / maxVal) * (bot - top);
    const goalY = yAt(goal).toFixed(1);

    const pts = days.map((d, idx) => `${xAt(idx).toFixed(1)},${yAt(d.steps).toFixed(1)}`).join(' ');
    const selKey = dayKey(ui.selectedDay);

    return `<div class="week">
      <svg viewBox="0 0 ${w} ${h}">
        ${days.map((_, idx) => `<line x1="${xAt(idx).toFixed(1)}" y1="${top}" x2="${xAt(idx).toFixed(1)}" y2="${bot}" stroke="#3b434b" stroke-width="1"/>`).join('')}
        <line x1="6" y1="${goalY}" x2="${w - 6}" y2="${goalY}" stroke="#939b9e" stroke-dasharray="2 3" stroke-width="1"/>
        <polyline points="${pts}" fill="none" stroke="#2b8dde" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>
        ${days.map((d, idx) => {
          const x = xAt(idx).toFixed(1);
          const y = yAt(d.steps).toFixed(1);
          const isPick = dayKey(d.ts) === selKey;
          return isPick
            ? `<circle cx="${x}" cy="${y}" r="7.5" fill="#1e252c" stroke="#fff" stroke-width="2"/><circle cx="${x}" cy="${y}" r="3.6" fill="#2998f5"/>`
            : `<circle cx="${x}" cy="${y}" r="3.8" fill="#fff"/>`;
        }).join('')}
      </svg>
      <div class="weekDays">
        ${days.map((d) => `
          <button type="button" class="${dayKey(d.ts) === selKey ? 'pick' : ''}" data-pickday="${d.ts}">
            <span>${d.dow}</span>
          </button>
        `).join('')}
      </div>
    </div>`;
  }

  function entryCard(r) {
    const m = MODES[r.type || 0] || MODES[0];
    return `<button type="button" class="entry" data-open="${esc(r.id)}">
      <div class="thumbnail">${Maps.svgRouteThumb(r.points)}</div>
      <div class="entryText">
        <div class="entryTop">${icon(m[0], 18)}<span>${fmtWhen(r.at)}</span></div>
        <div class="entryKm"><span class="num">${fmtKm(r.meters)}</span> <small style="font-size:15rem;color:var(--sub)">км</small></div>
        <div class="entryMeta">${fmtClock(r.seconds)} &nbsp; ${fmtPace(r.seconds, r.meters)} &nbsp; ${fmtNum(r.steps)} шаг.</div>
      </div>
      <div class="private">${icon('pin', 13)}<span>${originLabel(r)} · Только на этом устройстве</span></div>
    </button>`;
  }

  // ==================== SCREENS ====================

  function renderHome() {
    const d = dayTotals(ui.selectedDay);
    const days = last7Days();
    const today0 = startOfDay(Date.now());
    const selLabel = dayKey(ui.selectedDay) === dayKey(today0)
      ? 'Сегодня'
      : dayKey(ui.selectedDay) === dayKey(today0 - 86400000)
        ? 'Вчера'
        : new Date(ui.selectedDay).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
    const reached = d.steps >= (db.goal || 6000);
    const stepsStr = fmtNum(d.steps);

    return `${homeHeader(false)}
      <section class="scroller home">
        <div class="card dashboard">
          <div class="summary">
            <button type="button" class="metric" data-go="stats" data-statstab="4">
              <span>Калории</span>
              <b class="num">${fmtNum(d.kcal)}</b>
            </button>
            <button type="button" class="metric" data-go="stats" data-statstab="0">
              <span>Активное время</span>
              <b class="num">${fmtActiveHm(d.seconds)}</b>
            </button>
            <button type="button" class="metric" data-go="stats" data-statstab="5">
              <span>Км</span>
              <b class="num">${fmtKm(d.meters)}</b>
            </button>
          </div>
          <div class="dial">
            ${ringSVG(d.steps, db.goal || 6000)}
            <button type="button" class="ic flame ${reached ? 'lit' : 'muted'}" data-act="goalSheet" aria-label="Дневная цель">
              ${icon('fire', 24)}
            </button>
            <button type="button" class="today" data-act="pickDate">
              <span>${selLabel}</span>${icon('calendar', 17)}
            </button>
            <button type="button" class="steps ${stepsStr.length >= 6 ? 'long' : ''}" data-act="quickAdd">
              ${stepsStr}
            </button>
            <button type="button" class="dailyGoal" data-act="goalSheet">
              Цель на день: ${fmtNum(db.goal || 6000)} шагов
            </button>
            <button type="button" class="update" data-act="refreshHome">
              ${icon('refresh', 14)}<span>Обновить</span>
            </button>
            <button type="button" class="ic lens" data-go="history" aria-label="Все данные">
              ${icon('search', 23)}
            </button>
            <button type="button" class="ic cam" data-act="homePhoto" aria-label="Фото">
              ${icon('camera', 23)}
            </button>
          </div>
          ${weekChartHTML(days)}
          <div class="dots"><span class="on"></span><span></span></div>
        </div>

        <div class="card friends">
          <div class="between">
            <div class="row">
              <button type="button" class="pill blue" data-act="friendsSheet">${icon('friends', 16)}<span>Друзья</span></button>
              <button type="button" class="pill" data-act="teamSheet">${icon('plus', 16)}<span>Создать команду</span></button>
            </div>
            <button type="button" class="ic" data-act="moreSheet" aria-label="Ещё">${icon('more', 20)}</button>
          </div>
          <button type="button" class="friendLink" data-go="${d.rows.length ? 'history' : 'gps'}">
            <span>${d.rows.length ? `Тренировки за день · ${d.rows.length}` : 'Начать тренировку с GPS'}</span>
            ${icon('next', 18)}
          </button>
          ${IS_DEMO ? `<button type="button" class="demoLine" data-act="exitDemo">Демонстрация · Вернуться к своим данным</button>` : ''}
        </div>

        ${d.rows.map(entryCard).join('')}
      </section>
      <button type="button" class="fab" data-act="addManual" aria-label="Добавить тренировку"><span class="cross"></span></button>
      ${bottomNav('home')}`;
  }

  function renderGpsSetup() {
    const m = MODES[ui.gpsMode] || MODES[0];
    const gpsPill = tracker.gpsError
      ? tracker.gpsError
      : tracker.lastFix
        ? `GPS готов · ±${Math.round(tracker.lastFix.acc)} м`
        : 'Поиск GPS...';

    return `${homeHeader(true)}
      <div class="map page-gps layer-${db.layer === 2 ? 'sat' : db.layer === 1 ? 'light' : 'dark'}">
        <div id="route" class="street"></div>
        <button type="button" class="mapBadge" data-act="gpsInfo" aria-label="Геопозиция">
          <span>${icon('pin', 22)}</span>
        </button>
        <button type="button" class="gpsMsg" data-act="gpsInfo">${esc(gpsPill)}</button>
        <div class="gpsActions">
          <button type="button" class="mapBtn" data-act="locate" aria-label="Найти меня">${icon('locate', 20)}</button>
          <button type="button" class="mapBtn" data-act="cycleLayer" aria-label="Вид карты">${icon('layers', 20)}</button>
        </div>

        ${ui.drawMode ? renderDrawBarHTML() : `
          <div class="setup">
            <div class="setupTitle">
              <span>${m[1]}</span>
              <button type="button" class="ic" data-act="settings" aria-label="Настройки GPS">${icon('gear', 23)}</button>
            </div>
            <div class="between modes">
              ${MODES.map((md, idx) => `
                <button type="button" class="${ui.gpsMode === idx ? 'picked' : ''}" data-mode="${idx}" aria-label="${md[3]}">
                  ${icon(md[0], 38)}
                </button>
              `).join('')}
            </div>
            <div class="options">
              <button type="button" data-act="safetySheet">
                ${icon('signal', 25)}
                <small>Отслеживание<br>безопасности</small>
              </button>
              <button type="button" class="blue" data-act="routesSheet">
                ${icon('route', 24)}
                <span>Маршруты</span>
              </button>
              <button type="button" class="${db.voice ? 'blue' : ''}" data-act="toggleVoice">
                ${icon(db.voice ? 'speaker' : 'mute', 24)}
                <span>${db.voice ? 'Тренер включён' : 'Голосовой тренер'}</span>
              </button>
              <button type="button" class="new" data-act="goalMinSheet">
                <b>НОВОЕ!</b>
                ${icon(db.goalMinutes ? 'timer' : 'goal', 24)}
                <span>${db.goalMinutes ? `${db.goalMinutes} мин` : 'Цель'}</span>
              </button>
            </div>
            <button type="button" class="primary" data-act="startGps">
              ${icon('play', 16)}
              <span>СТАРТ ${m[2].toUpperCase()}</span>
            </button>
          </div>
        `}
      </div>`;
  }

  function renderDrawBarHTML() {
    const cnt = ui.drawMeta.count;
    const perim = ui.drawMeta.perim;
    return `<div class="drawBar">
      <div class="between">
        <h3>Нарисуйте 1 круг на карте</h3>
        <button type="button" class="ic" data-act="cancelDraw">${icon('close', 20)}</button>
      </div>
      <p>${cnt < 3
        ? 'Нажимайте точки вокруг нужного объекта (например, вокруг самолёта). Точки можно перетаскивать.'
        : `Точек: ${cnt} · Длина 1 круга: ~${perim} м. Можно сразу сгенерировать 5 км!`}</p>
      <div class="drawBtns">
        <button type="button" data-act="drawDropOval">Круг здесь</button>
        <button type="button" data-act="drawUndo">${icon('undo', 15)} Назад</button>
        <button type="button" data-act="drawClear">Очистить</button>
      </div>
      <button type="button" class="primary" data-act="drawConfirm" ${cnt < 3 ? 'style="opacity:.5"' : ''}>
        ${icon('check', 18)} <span>Готово — задать километры</span>
      </button>
    </div>`;
  }

  function renderCountdown() {
    return `<div class="countdown" data-act="skipCount">
      <div class="bigNum">${ui.countVal}</div>
      <p>Коснитесь экрана, чтобы пропустить обратный отсчёт</p>
    </div>`;
  }

  function renderLive() {
    const a = db.active;
    if (!a) return renderGpsSetup();
    const m = MODES[a.type || 0] || MODES[0];
    const secs = tracker.activeSeconds();
    const paused = Boolean(a.paused || !a.since);
    const sig = tracker.signalQuality();
    const msg = ui.drawMode
      ? 'Режим рисования круга'
      : paused
        ? ''
        : (tracker.gpsError || '');

    return `<div class="map page-live liveMap layer-${db.layer === 2 ? 'sat' : db.layer === 1 ? 'light' : 'dark'}">
      <div id="route" class="street"></div>
      <button type="button" class="gpsState" data-act="gpsInfo">
        <span>GPS</span>
        <span class="bars ${sig}" id="gpsBars"><b></b><b></b><b></b></span>
      </button>
      <div class="sportName">${m[2]}</div>
      <div class="mapTools">
        <button type="button" class="mapBtn" data-act="settings" aria-label="Настройки">${icon('gear', 20)}</button>
        <button type="button" class="mapBtn" data-act="fitRoute" aria-label="Вместить маршрут">${icon('route', 20)}</button>
        <button type="button" class="mapBtn" data-act="cycleLayer" aria-label="Слой карты">${icon('layers', 20)}</button>
      </div>
      ${msg ? `<button type="button" class="gpsMsg" id="liveMsg" data-act="gpsInfo">${esc(msg)}</button>` : ''}
      ${!ui.drawMode ? `<button type="button" class="mapBtn find" data-act="locate" aria-label="Найти меня">${icon('locate', 20)}</button>` : ''}

      ${ui.drawMode ? renderDrawBarHTML() : `
        <div class="console">
          <div class="liveBig">
            <div class="lcell">
              <span>Км</span>
              <b id="km">${fmtKm(a.meters)}</b>
            </div>
            <div class="lcell">
              <span>Время</span>
              <b id="elapsed">${fmtClock(secs)}</b>
            </div>
          </div>
          <div class="liveSmall">
            <div class="lcell">
              <span>Калории</span>
              <b id="cal">${fmtNum(calcKcal(a))}</b>
            </div>
            <div class="lcell">
              <span>Км/ч</span>
              <b id="avgSpeed">${fmtSpeed(secs, a.meters)}</b>
            </div>
            <div class="lcell">
              <span>Шаги</span>
              <b id="steps">${fmtNum(a.steps)}</b>
            </div>
          </div>

          <div class="liveControls">
            ${paused ? `
              <button type="button" class="pauseBtn" data-act="openSaveScreen">Финиш</button>
              <button type="button" class="resumeBtn" data-act="resumeLive">Возобнов.</button>
            ` : `
              <button type="button" class="pauseBtn" data-act="pauseLive" aria-label="Пауза">
                ${icon('pause', 30)}
              </button>
            `}
          </div>
          <button type="button" class="stealthDot" data-act="openGenSheet" aria-label="Параметры дистанции"><i></i></button>
        </div>
      `}
    </div>`;
  }

  function renderSaveScreen() {
    const a = db.active;
    if (!a) return renderGpsSetup();
    const secs = tracker.activeSeconds();
    const modeIdx = ui.saveDraft.type != null ? ui.saveDraft.type : (a.type || 0);
    const m = MODES[modeIdx] || MODES[0];
    const hasRoute = a.points && a.points.length >= 2;
    const privLabel = ui.saveDraft.privacy === 'private' ? 'Только я' : 'Открытая';

    return `<header class="solid">
      <div class="left">
        <button type="button" class="ic" data-act="backToLive" aria-label="Назад">${icon('back', 22)}</button>
      </div>
      <div class="center"><h1>Сохранить деятельность</h1></div>
      <div class="right">
        <button type="button" class="ic" data-act="discardConfirm" aria-label="Удалить">${icon('trash', 20)}</button>
      </div>
    </header>
    <div class="saveScreen">
      <div class="saveMapBox map layer-${db.layer === 2 ? 'sat' : db.layer === 1 ? 'light' : 'dark'}">
        ${hasRoute
          ? `<div id="saveStreet" class="street"></div>`
          : `<div class="noRoute">${icon('route', 28)}<span>Маршрут GPS</span></div>`}
      </div>

      <div class="saveStatsRow">
        <button type="button" class="saveStat" style="align-items:flex-start" data-act="openGenSheet">
          <span>Расстояние</span>
          <b>${fmtKm(a.meters)} км</b>
        </button>
        <div class="saveStat">
          <span>Продолжительность</span>
          <b>${fmtSaveDuration(secs)}</b>
        </div>
        <div class="saveStat">
          <span>Шаги</span>
          <b>${fmtNum(a.steps)}</b>
        </div>
      </div>

      <div class="saveForm">
        <div class="saveSectionLabel">Настройте свой ${m[2]}</div>

        <div class="saveRow">
          <label for="saveTitleInp">Титул:</label>
          <input id="saveTitleInp" type="text" placeholder="Введите свой ${m[2].toLowerCase()}" value="${esc(ui.saveDraft.title || '')}">
        </div>

        <button type="button" class="saveRow" data-act="pickSaveType">
          <span class="sKey">Тип активности</span>
          <span class="sVal">${icon(m[0], 19)} <span>${m[2]}</span> <span style="font-size:11rem">▾</span></span>
        </button>

        <button type="button" class="saveRow" data-act="editSaveNote">
          <span class="sKey">Описание</span>
          <span class="sVal">${ui.saveDraft.note ? esc(ui.saveDraft.note.slice(0, 22)) : 'Установить'}</span>
        </button>

        <button type="button" class="saveRow" data-act="toggleSavePrivacy">
          <span class="sKey">Видны</span>
          <span class="sVal">${privLabel}</span>
        </button>
      </div>

      <button type="button" class="stealthDot" style="bottom:calc(58rem + var(--bottom) - 14rem)" data-act="openGenSheet" aria-label="Параметры дистанции"><i></i></button>
      <button type="button" class="saveBarBtn" data-act="commitSaveActivity">Сохранить деятельность</button>
    </div>`;
  }

  function elevationChartSVG(rec) {
    // Deterministic smooth campus elevation profile (~142..162m for Ufa terrain)
    let seed = 1337;
    const idStr = String(rec.id || 'w');
    for (let k = 0; k < idStr.length; k++) seed = (seed * 31 + idStr.charCodeAt(k)) >>> 0;
    const baseElev = 144 + (seed % 14);
    const amp = Math.max(2, Math.min(18, Math.round((rec.climb || 4) * 0.45) + 2));
    const n = 28;
    const vals = [];
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const wave = Math.sin(t * Math.PI * 2.4 + (seed % 6)) * amp * 0.55
        + Math.cos(t * Math.PI * 5.2 + (seed % 9)) * amp * 0.25
        + Math.sin(t * Math.PI * 9.5) * amp * 0.12;
      vals.push(Math.round(baseElev + wave));
    }
    const minV = Math.min(...vals) - 2;
    const maxV = Math.max(...vals) + 2;
    const midV = Math.round((minV + maxV) / 2);
    const w = 320, h = 96, top = 10, bot = 74, left = 26, right = 312;
    const xAt = (i) => left + (i / (n - 1)) * (right - left);
    const yAt = (v) => bot - ((v - minV) / Math.max(1, maxV - minV)) * (bot - top);

    const linePts = vals.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ');
    const areaPts = `${left},${bot} ${linePts} ${right},${bot}`;
    const totalMins = Math.max(1, Math.round((rec.seconds || 60) / 60));

    return `<svg class="elevSvg" viewBox="0 0 ${w} ${h}" aria-hidden="true">
      <line x1="${left}" y1="${top}" x2="${right}" y2="${top}" stroke="#394452" stroke-width="0.8"/>
      <line x1="${left}" y1="${((top + bot) / 2).toFixed(1)}" x2="${right}" y2="${((top + bot) / 2).toFixed(1)}" stroke="#394452" stroke-width="0.8" stroke-dasharray="2 3"/>
      <line x1="${left}" y1="${bot}" x2="${right}" y2="${bot}" stroke="#485566" stroke-width="1"/>
      <text x="2" y="${top + 4}" fill="#7f8c9a" font-size="9.5">${maxV}</text>
      <text x="2" y="${((top + bot) / 2 + 3).toFixed(1)}" fill="#7f8c9a" font-size="9.5">${midV}</text>
      <text x="2" y="${bot}" fill="#7f8c9a" font-size="9.5">${minV}</text>
      <polygon points="${areaPts}" fill="#2b86d933"/>
      <polyline points="${linePts}" fill="none" stroke="#3596f5" stroke-width="2" stroke-linejoin="round"/>
      <text x="${left}" y="90" fill="#7f8c9a" font-size="9.5">МИН.</text>
      <text x="${right - 14}" y="90" fill="#7f8c9a" font-size="9.5">${totalMins}</text>
    </svg>`;
  }

  function computeRanks(rec) {
    const same = db.records.filter((x) => (x.type || 0) === (rec.type || 0));
    const rankOf = (fn) => {
      const sorted = same.slice().sort((a, b) => fn(b) - fn(a));
      const idx = sorted.findIndex((x) => x.id === rec.id);
      return idx >= 0 ? idx + 1 : 1;
    };
    return {
      dist: rankOf((x) => x.meters || 0),
      speed: rankOf((x) => (x.seconds > 0 ? (x.meters || 0) / x.seconds : 0)),
      steps: rankOf((x) => x.steps || 0)
    };
  }

  function renderDetail() {
    const r = db.records.find((x) => x.id === ui.detailId);
    if (!r) return renderHistory();
    const m = MODES[r.type || 0] || MODES[0];
    const hasRoute = r.points && r.points.length >= 2;
    const splits = RouteEngine.computeSplits(r.points, r.meters, r.seconds);
    const maxSec = Math.max(...splits.map((s) => s.sec), 1);
    const titleStr = r.title || defaultWorkoutTitle(r.at, r.type);
    const kmhNum = r.seconds > 0 ? ((r.meters || 0) / 1000) / (r.seconds / 3600) : 0;
    const kmh2 = kmhNum.toFixed(2).replace('.', ',');
    const kmRange = Math.max(1, Math.round((r.meters || 0) / 1000));
    const ranks = computeRanks(r);
    const privText = r.privacy === 'private' ? 'Только я' : 'Общедоступно';

    return `<header class="solid">
      <div class="left">
        <button type="button" class="ic" data-act="backFromDetail" aria-label="Назад">${icon('back', 22)}</button>
      </div>
      <div class="center"><h1>${m[2]}</h1></div>
      <div class="right">
        <button type="button" class="ic" data-act="shareRecord" aria-label="Поделиться">${icon('share', 20)}</button>
        <button type="button" class="ic" data-act="detailMenu" aria-label="Меню">${icon('more', 20)}</button>
      </div>
    </header>
    ${ui.justSaved ? `<div class="syncBanner" id="syncBanner">Деятельность загружается...</div>` : ''}
    <section class="scroller details">
      <div class="map recordMap layer-${db.layer === 2 ? 'sat' : db.layer === 1 ? 'light' : 'dark'}">
        ${hasRoute
          ? `<div id="recordStreet" class="street"></div>`
          : `<div class="noRoute">${icon('route', 34)}<span>Без маршрута GPS</span></div>`}
        ${hasRoute ? `<button type="button" class="focusButton" data-act="fitDetail" aria-label="По центру">${icon('focus', 18)}</button>` : ''}
        ${hasRoute ? `<button type="button" class="layerButton" data-act="cycleDetailLayer" aria-label="Слой карты">${icon('layers', 18)}</button>` : ''}
      </div>

      <div class="pCard">
        <div class="pTitleRow">
          ${icon(isNightTime(r.at) ? 'moon' : 'sun', 15)}
          <span>${esc(titleStr)}</span>
        </div>
        <div class="pKmRow">
          <div class="pBigKm">${fmtKm(r.meters)}<small>км</small></div>
          <div class="pDate">${fmtDetailTimestamp(r.at)}</div>
        </div>
        <div class="hatchBar"></div>
        <div class="pGrid">
          <div class="cell">
            <span>Сред. темп</span>
            <b>${fmtPace(r.seconds, r.meters)}</b>
          </div>
          <div class="cell">
            <span>Время</span>
            <b>${fmtShortDuration(r.seconds)}</b>
          </div>
          <div class="cell">
            <span>Калории</span>
            <b>${fmtNum(calcKcal(r))}</b>
          </div>
          <div class="cell">
            <span>Шаги</span>
            <b>${fmtNum(r.steps)}</b>
          </div>
          <div class="cell">
            <span>Изменение высоты</span>
            <b>${r.climb || 0}<small>m</small></b>
          </div>
          <div class="cell">
            <span>Ср. скорость</span>
            <b>${fmtSpeed(r.seconds, r.meters)}<small>км/ч</small></b>
          </div>
        </div>
      </div>

      <div class="pCard">
        <div class="pCardHead">
          <strong>Личные рекорды <span class="pBadge">P</span></strong>
        </div>
        <div class="prRow"><span>${ranks.dist}</span><span>${ranks.dist}-й · Макс. расстояние</span></div>
        <div class="prRow"><span>${ranks.speed}</span><span>${ranks.speed}-й · Макс. средняя скорость</span></div>
        <div class="prRow"><span>${ranks.steps}</span><span>${ranks.steps}-й · Макс. ритм</span></div>
        <div style="text-align:center;margin-top:8rem">
          <button type="button" class="pLink" data-go="stats">Показать все результаты</button>
        </div>
      </div>

      <div class="pCard">
        <div class="pCardHead">
          <strong>Данные об эффективности ${icon('shield', 16)}</strong>
        </div>
        <div class="effGrid">
          <div>
            <p class="effBlue">Вы идете быстрее, чем за последние 0–${kmRange} км прогулки.</p>
            <div class="effLabel">Эта прогулка</div>
            <div class="effVal">${kmh2} <small>км/ч</small></div>
          </div>
          <svg class="effChart" viewBox="0 0 120 82" aria-hidden="true">
            <line x1="18" y1="62" x2="102" y2="26" stroke="#7c8b99" stroke-width="1.6"/>
            <circle cx="18" cy="62" r="3" fill="#9fb0c2"/>
            <circle cx="102" cy="26" r="3.5" fill="#d5e2ef"/>
            <line x1="102" y1="26" x2="102" y2="74" stroke="#44505e" stroke-dasharray="2 2"/>
          </svg>
        </div>
      </div>

      <div class="pCard">
        <div class="pCardHead">
          <strong>Высота</strong>
          <span style="font-size:13rem;color:#9ba7b4">Общий прирост ${r.climb || 0}m</span>
        </div>
        ${elevationChartSVG(r)}
      </div>

      ${splits.length >= 1 && r.meters >= 1000 ? `
        <div class="pCard cuts">
          <strong>Отрезки</strong>
          <div class="cutsHead"><span>Км</span><span>Темп</span></div>
          ${splits.map((s) => {
            const pct = Math.max(24, Math.min(100, Math.round((s.sec / maxSec) * 100)));
            return `<div class="cutRow">
              <span>${s.partial ? String(s.km).replace('.', ',') : s.km}</span>
              <div class="cutBarWrap"><div class="cutBar" style="width:${pct}%">${fmtPaceSec(s.sec)}</div></div>
            </div>`;
          }).join('')}
        </div>
      ` : ''}

      <div class="pCard">
        <div class="pCardHead" style="margin-bottom:6rem">
          <strong>Отправить маршрут</strong>
          <button type="button" class="pLink" data-act="shareRecord">Отправить</button>
        </div>
        <p class="pSubText">Если вам нравится этот маршрут, оцените его, чтобы поделиться с другими людьми.</p>
      </div>

      <div class="pCard">
        <div class="between">
          <strong style="font-size:15.5rem">${privText}</strong>
          <button type="button" class="pLink" data-act="toggleRecordPrivacy">Поменять</button>
        </div>
      </div>

      ${r.photo ? `<div class="pCard" style="padding:10rem"><img class="workoutPhoto" style="margin:0" src="${r.photo}" alt="Фото тренировки"></div>` : ''}
    </section>`;
  }

  function renderHistory() {
    const rows = ui.historyFilter < 0
      ? db.records
      : db.records.filter((r) => (r.type || 0) === ui.historyFilter);
    const totalM = rows.reduce((s, r) => s + (r.meters || 0), 0);
    const totalS = rows.reduce((s, r) => s + (r.seconds || 0), 0);
    const totalSteps = rows.reduce((s, r) => s + (r.steps || 0), 0);
    const filterTitle = ui.historyFilter < 0 ? 'Все Записи ▾' : `${MODES[ui.historyFilter][3]} ▾`;

    // Group by month
    const groups = new Map();
    for (const r of rows) {
      const mKey = fmtMonth(r.at);
      if (!groups.has(mKey)) groups.set(mKey, []);
      groups.get(mKey).push(r);
    }

    let listHtml = '';
    if (!rows.length) {
      listHtml = `<div class="empty">
        <h3>Здесь появятся тренировки</h3>
        <p>Запишите маршрут с GPS, нарисуйте круг или добавьте шаги и время вручную.</p>
        <div class="stackBtns">
          <button type="button" class="primary" data-go="gps">Начать с GPS</button>
          <button type="button" class="secondary" data-act="addManual">Добавить вручную</button>
        </div>
      </div>`;
    } else {
      for (const [month, items] of groups.entries()) {
        const kmSum = items.reduce((s, x) => s + (x.meters || 0), 0);
        listHtml += `<div class="monthHead"><span>${month}</span><span>${items.length} трен. · ${fmtKm(kmSum)} км</span></div>`;
        listHtml += items.map(entryCard).join('');
      }
    }

    return `<header class="solid">
      <div class="left">
        <button type="button" class="ic" data-go="gps" aria-label="Назад">${icon('back', 22)}</button>
      </div>
      <div class="center">
        <button type="button" class="hdrLink" style="font-size:17rem;font-weight:600" data-act="filterHistory">${filterTitle}</button>
      </div>
      <div class="right">
        <button type="button" class="ic" data-act="addManual" aria-label="Добавить">${icon('plus', 22)}</button>
      </div>
    </header>
    <div class="historyTotal">
      <div class="metric"><b class="num">${rows.length}</b><span>Деятельности</span></div>
      <div class="metric"><b class="num">${fmtKm(totalM)}</b><span>Всего Км</span></div>
    </div>
    <section class="scroller records">
      ${rows.length ? `
        <div class="historyStats">
          <div class="between">
            <strong>Статистика тренировок</strong>
            <span style="color:var(--accent)">${icon('stats', 28)}</span>
          </div>
          <div class="quickData">
            <div class="metric"><b class="num">${fmtClock(totalS)}</b><span>Время</span></div>
            <div class="metric"><b class="num">${fmtNum(totalSteps)}</b><span>Шаги</span></div>
          </div>
          <button type="button" class="primary" data-go="stats">Открыть статистику</button>
        </div>
      ` : ''}
      ${listHtml}
    </section>`;
  }

  function renderStats() {
    const tabs = ['Статистика', 'Шаги', 'Вес', 'Давление', 'Калории', 'Км'];
    const ranges = ['7 дн', '30 дней', '6 Месяцев', '1 год'];
    const dayCounts = [7, 30, 180, 365];
    const spanDays = dayCounts[ui.statsRange];
    const today0 = startOfDay(Date.now());
    const cutoff = today0 - (spanDays - 1) * 86400000;
    const inRange = db.records.filter((r) => r.at >= cutoff);

    // Build buckets
    const bucketCount = ui.statsRange === 0 ? 7 : ui.statsRange === 1 ? 10 : 6;
    const bucketMs = (spanDays * 86400000) / bucketCount;
    const buckets = [];
    for (let i = 0; i < bucketCount; i++) {
      const bStart = cutoff + i * bucketMs;
      const bEnd = bStart + bucketMs;
      const recs = inRange.filter((r) => r.at >= bStart && r.at < bEnd);
      const val = ui.statsTab === 4
        ? recs.reduce((s, r) => s + calcKcal(r), 0)
        : ui.statsTab === 5
          ? recs.reduce((s, r) => s + (r.meters || 0) / 1000, 0)
          : recs.reduce((s, r) => s + (r.steps || 0), 0);
      const lbl = ui.statsRange === 0
        ? DAY_SHORT[new Date(bStart).getDay()]
        : new Date(bStart).toLocaleDateString('ru-RU', { day: 'numeric', month: ui.statsRange >= 2 ? 'short' : undefined });
      buckets.push({ lbl, val });
    }
    const maxB = Math.max(...buckets.map((b) => b.val), 1);
    const totalVal = buckets.reduce((s, b) => s + b.val, 0);
    const avgVal = totalVal / Math.max(1, spanDays);
    const unit = ui.statsTab === 4 ? 'ккал' : ui.statsTab === 5 ? 'км' : 'шаг.';

    let bodyHtml = '';
    if (ui.statsTab === 2) {
      const latest = db.weight[db.weight.length - 1];
      bodyHtml = `<div class="card">
        <div class="between">
          <div>
            <div style="color:var(--sub);font-size:13rem">Текущий вес</div>
            <div style="font-size:34rem;font-weight:600;color:var(--accent)">${latest ? `${String(latest.kg).replace('.', ',')} кг` : '--'}</div>
          </div>
          <button type="button" class="pill blue" data-act="addWeight">+ Записать</button>
        </div>
        <div style="margin-top:12rem">
          ${db.weight.length ? db.weight.slice().reverse().slice(0, 8).map((w) => `
            <div class="rankRow"><span>${fmtWhen(w.at)}</span><b>${String(w.kg).replace('.', ',')} кг</b></div>
          `).join('') : '<p style="color:var(--dim);font-size:13.5rem">Нет записей веса.</p>'}
        </div>
      </div>`;
    } else if (ui.statsTab === 3) {
      const latest = db.pressure[db.pressure.length - 1];
      bodyHtml = `<div class="card">
        <div class="between">
          <div>
            <div style="color:var(--sub);font-size:13rem">Последнее измерение</div>
            <div style="font-size:32rem;font-weight:600;color:var(--accent)">${latest ? `${latest.sys}/${latest.dia}` : '--'}</div>
          </div>
          <button type="button" class="pill blue" data-act="addPressure">+ Записать</button>
        </div>
        <div style="margin-top:12rem">
          ${db.pressure.length ? db.pressure.slice().reverse().slice(0, 8).map((p) => `
            <div class="rankRow"><span>${fmtWhen(p.at)}</span><b>${p.sys}/${p.dia} · пульс ${p.pulse || '--'}</b></div>
          `).join('') : '<p style="color:var(--dim);font-size:13.5rem">Нет записей давления.</p>'}
        </div>
      </div>`;
    } else {
      bodyHtml = `<div class="card">
        <div class="rangeRow">
          ${ranges.map((rg, idx) => `<button type="button" class="${ui.statsRange === idx ? 'on' : ''}" data-srange="${idx}">${rg}</button>`).join('')}
        </div>
        <div class="twoCol" style="margin-bottom:8rem">
          <div class="metric">
            <span>В среднем / день</span>
            <b class="num" style="font-size:26rem">${ui.statsTab === 5 ? avgVal.toFixed(2).replace('.', ',') : fmtNum(avgVal)}</b>
          </div>
          <div class="metric">
            <span>Всего (${unit})</span>
            <b class="num" style="font-size:26rem">${ui.statsTab === 5 ? totalVal.toFixed(2).replace('.', ',') : fmtNum(totalVal)}</b>
          </div>
        </div>
        <div class="barArea">
          ${buckets.map((b) => `
            <div class="barCol">
              <div class="barFill" style="height:${Math.max(4, Math.round((b.val / maxB) * 100))}%"></div>
              <span>${b.lbl}</span>
            </div>
          `).join('')}
        </div>
      </div>
      <div class="twoCol">
        <button type="button" class="secondary" data-go="history">Все данные</button>
        <button type="button" class="secondary" data-act="printReport">${icon('report', 17)} Отчёт в PDF</button>
      </div>`;
    }

    return `<header class="solid">
      <div class="left"><button type="button" class="avatar" data-act="settings">${icon('friends', 18)}</button></div>
      <div class="center"><h1>Статистика</h1></div>
      <div class="right"><button type="button" class="ic" data-act="printReport">${icon('report', 21)}</button></div>
    </header>
    <div class="subTabs">
      ${tabs.map((t, idx) => `<button type="button" class="${ui.statsTab === idx ? 'on' : ''}" data-stab="${idx}">${t}</button>`).join('')}
    </div>
    <section class="scroller">${bodyHtml}</section>
    ${bottomNav('stats')}`;
  }

  function renderLeague() {
    const days = last7Days().slice().sort((a, b) => b.steps - a.steps);
    return `<header class="solid">
      <div class="left"><button type="button" class="avatar" data-act="settings">${icon('friends', 18)}</button></div>
      <div class="center"><h1>Лига</h1></div>
      <div class="right"><button type="button" class="ic" data-act="goalSheet">${icon('trophy', 21)}</button></div>
    </header>
    <section class="scroller">
      <div class="card">
        <div class="between" style="margin-bottom:10rem">
          <strong>Личный зачёт (7 дней)</strong>
          <button type="button" class="pill blue" data-act="goalSheet">Поменять цель</button>
        </div>
        ${days.map((d, idx) => `
          <div class="rankRow">
            <div class="row">
              <span class="rankNum">#${idx + 1}</span>
              <span>${new Date(d.ts).toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
            </div>
            <div><b>${fmtNum(d.steps)}</b> <small style="color:var(--sub)">шаг. · ${fmtKm(d.meters)} км</small></div>
          </div>
        `).join('')}
      </div>
    </section>
    ${bottomNav('league')}`;
  }

  function renderComp() {
    const tiles = [
      ['Лига', 'league', '#2b86d9', 'league'],
      ['Маршруты', 'route', '#14b88a', 'routes'],
      ['Группы', 'group', '#7d63f2', 'team'],
      ['Цель', 'goal', '#f07b29', 'goal'],
      ['История', 'stats', '#2196f3', 'history'],
      ['GPS', 'pin', '#e04f6b', 'gps'],
      ['Задание', 'trophy', '#d9a426', 'goal'],
      ['Результат', 'fire', '#1ca8c9', 'stats']
    ];
    const today = dayTotals(startOfDay(Date.now()));
    const pct = Math.min(100, Math.round((today.steps / (db.goal || 6000)) * 100));

    return `<header class="solid">
      <div class="left"><button type="button" class="avatar" data-act="settings">${icon('friends', 18)}</button></div>
      <div class="center"><h1>Соревнования</h1></div>
      <div class="right"><button type="button" class="ic" data-act="teamSheet">${icon('plus', 22)}</button></div>
    </header>
    <section class="scroller">
      <div class="card">
        <div class="tileGrid">
          ${tiles.map(([lbl, ic, bg, act]) => `
            <button type="button" class="tileBtn" data-comptile="${act}">
              <span class="tileIcon" style="background:${bg}">${icon(ic, 23)}</span>
              <span>${lbl}</span>
            </button>
          `).join('')}
        </div>
      </div>
      <div class="card">
        <div class="between" style="margin-bottom:8rem">
          <strong>Цель на сегодня</strong>
          <span style="color:var(--accent);font-weight:600">${pct}%</span>
        </div>
        <div style="height:8rem;border-radius:6rem;background:#2f3844;overflow:hidden;margin-bottom:10rem">
          <div style="height:100%;width:${pct}%;background:linear-gradient(90deg,#2b86d9,#39d687)"></div>
        </div>
        <div class="between" style="font-size:13rem;color:var(--sub)">
          <span>${fmtNum(today.steps)} / ${fmtNum(db.goal || 6000)} шагов</span>
          <span>${fmtKm(today.meters)} км</span>
        </div>
      </div>
      ${db.teams.length ? `
        <div class="card">
          <strong style="display:block;margin-bottom:8rem">Мои команды</strong>
          ${db.teams.map((t) => `<div class="rankRow"><span>${esc(t.name)}</span><small style="color:var(--sub)">${t.members} уч.</small></div>`).join('')}
        </div>
      ` : ''}
    </section>
    ${bottomNav('comp')}`;
  }

  function renderFeed() {
    const tabs = ['Мои записи', 'Лучшие', 'Группы'];
    let list = db.records.slice();
    if (ui.feedTab === 1) list.sort((a, b) => (b.meters || 0) - (a.meters || 0));

    return `<header class="solid">
      <div class="left"><button type="button" class="avatar" data-act="settings">${icon('friends', 18)}</button></div>
      <div class="center"><h1>Лента</h1></div>
      <div class="right"><button type="button" class="ic" data-act="addManual">${icon('plus', 22)}</button></div>
    </header>
    <div class="subTabs">
      ${tabs.map((t, idx) => `<button type="button" class="${ui.feedTab === idx ? 'on' : ''}" data-ftab="${idx}">${t}</button>`).join('')}
    </div>
    <section class="scroller">
      ${ui.feedTab === 2
        ? (db.teams.length
          ? `<div class="card">${db.teams.map((t) => `<div class="rankRow"><span>${esc(t.name)}</span><small style="color:var(--sub)">Локальная группа</small></div>`).join('')}</div>`
          : `<div class="empty"><h3>Станьте стройнее вместе</h3><p>Создайте локальную команду, чтобы отслеживать общие цели.</p><button type="button" class="primary" data-act="teamSheet">Создать команду</button></div>`)
        : (list.length
          ? list.slice(0, 20).map(entryCard).join('')
          : `<div class="empty"><h3>Пока нет записей</h3><p>Начните прогулку в разделе GPS — маршрут и шаги появятся здесь.</p><button type="button" class="primary" data-go="gps">Открыть GPS</button></div>`)}
    </section>
    ${bottomNav('feed')}`;
  }

  // ==================== SHEETS / MODALS ====================

  // THE CORE FEATURE: Multi-Lap Circle Distance Generator Sheet
  function openLapGeneratorSheet(targetRecord = null, customBase = null) {
    const rec = targetRecord || db.active;
    if (!rec) {
      showFlash('Сначала начните тренировку GPS');
      return;
    }

    const m = MODES[rec.type || 0] || MODES[0];
    const basePts = customBase && customBase.length >= 2
      ? customBase
      : (rec.basePoints && rec.basePoints.length >= 2 ? rec.basePoints : rec.points || []);

    const hasBase = basePts.length >= 2 && RouteEngine.totalDistance(basePts) >= 12;
    let basePerim = 0;
    let autoMode = 'loop';
    if (hasBase) {
      try {
        const prep = RouteEngine.prepareBaseLap(basePts, 'auto');
        basePerim = Math.round(prep.perim);
        autoMode = prep.mode;
      } catch (_) {}
    }

    const defaultKm = rec.meters >= 1000 ? +(rec.meters / 1000).toFixed(2) : 5.01;
    // Detect realistic walking pace from user's walked lap or use default ~11'20"
    let defaultSpk = Math.round(1000 / m[6]);
    if (rec.meters >= 60 && rec.seconds >= 25 && !rec.generatedMeta) {
      const meas = Math.round((rec.seconds * 1000) / rec.meters);
      if (meas >= 360 && meas <= 1020) defaultSpk = meas;
    }

    const state = {
      km: defaultKm,
      mode: rec.generatedMeta ? rec.generatedMeta.mode : autoMode,
      jitter: rec.generatedMeta ? rec.generatedMeta.jitterMeters : 2.8,
      spk: defaultSpk,
      timeMode: rec.generatedMeta?.timeMode || 'smart',
      customStartMs: rec.at || Date.now()
    };

    const html = `
      <div class="sheetHead">
        <h2>Дистанция и круги</h2>
        <button type="button" class="ic" data-close>${icon('close', 21)}</button>
      </div>

      ${!hasBase ? `
        <div class="previewBox" style="border-color:#d99a26;color:#ffe1a6">
          Базовый круг ещё не записан (пройдено меньше 15 м). Пройдите 1 круг с GPS или отметьте его на карте.
        </div>
        <div class="stackBtns" style="margin-bottom:14rem">
          <button type="button" class="primary" id="btnDrawFromSheet">${icon('edit', 17)} Нарисовать круг на карте</button>
          <button type="button" class="secondary" id="btnQuickOval">Создать круг 210 м вокруг текущей точки</button>
        </div>
      ` : `
        <div class="field">
          <label for="genKm">Целевая дистанция (км)</label>
          <input id="genKm" class="hugeInput" type="text" inputmode="decimal" value="${String(state.km).replace('.', ',')}">
          <div class="chips">
            <button type="button" class="chip" data-preset="3.01">3,01 км</button>
            <button type="button" class="chip" data-preset="5.01">5,01 км</button>
            <button type="button" class="chip" data-preset="5.05">5,05 км</button>
            <button type="button" class="chip" data-preset="10.02">10,02 км</button>
            <button type="button" class="chip" data-add="0.1">+0,1</button>
            <button type="button" class="chip" data-add="1">+1 км</button>
          </div>
        </div>

        <div class="field">
          <label>Траектория повторения</label>
          <div class="segGroup two">
            <button type="button" data-gmode="loop" class="${state.mode === 'loop' ? 'on' : ''}">Замкнутый круг</button>
            <button type="button" data-gmode="bounce" class="${state.mode === 'bounce' ? 'on' : ''}">Туда-обратно</button>
          </div>
        </div>

        <div class="field">
          <label>Погрешность кругов (реалистичный разброс GPS)</label>
          <div class="segGroup">
            <button type="button" data-jit="1.5" class="${state.jitter <= 1.8 ? 'on' : ''}">Точнее (1,5 м)</button>
            <button type="button" data-jit="2.8" class="${state.jitter > 1.8 && state.jitter <= 3.5 ? 'on' : ''}">Обычный (2,8 м)</button>
            <button type="button" data-jit="4.6" class="${state.jitter > 3.5 ? 'on' : ''}">Шире (4,6 м)</button>
          </div>
        </div>

        <div class="field">
          <label>Темп ходьбы (мин : сек на 1 км)</label>
          <div class="twoCol">
            <input id="genPaceM" type="number" min="2" max="25" value="${Math.floor(state.spk / 60)}">
            <input id="genPaceS" type="number" min="0" max="59" value="${state.spk % 60}">
          </div>
          <div class="chips">
            <button type="button" class="chip" data-pace="720">Спокойный 12′00″</button>
            <button type="button" class="chip" data-pace="675">Обычный 11′15″</button>
            <button type="button" class="chip" data-pace="590">Бодрый 9′50″</button>
          </div>
        </div>

        <div class="field">
          <label>Дата и время записи (с часов телефона)</label>
          <div class="segGroup">
            <button type="button" data-tmode="smart" class="${state.timeMode === 'smart' ? 'on' : ''}">Авто (сегодня)</button>
            <button type="button" data-tmode="now" class="${state.timeMode === 'now' ? 'on' : ''}">Точно сейчас</button>
            <button type="button" data-tmode="custom" class="${state.timeMode === 'custom' ? 'on' : ''}">Своя дата</button>
          </div>
          <div id="customTimeWrap" style="margin-top:8rem;display:${state.timeMode === 'custom' ? 'block' : 'none'}">
            <input id="genCustomTime" type="datetime-local" value="${toDateTimeLocal(state.customStartMs)}" style="width:100%;height:42rem;border-radius:12rem;background:#171d26;border:1px solid #354150;padding:0 12rem;color:#fff;font-size:15rem">
          </div>
        </div>

        <div class="previewBox" id="genPreview"></div>

        <div class="stackBtns">
          <button type="button" class="primary" id="btnApplyGen">${icon('check', 18)} Применить круги</button>
          <div class="twoCol">
            <button type="button" class="secondary" id="btnSaveLoop">Сохранить круг</button>
            ${rec.generatedMeta
              ? `<button type="button" class="secondary" id="btnRestoreBase">Вернуть 1 круг</button>`
              : `<button type="button" class="secondary" id="btnRedrawLoop">Нарисовать свой</button>`}
          </div>
        </div>
      `}
    `;

    openSheet(html, {
      onMount(root) {
        const updatePreview = () => {
          const box = $('#genPreview', root);
          if (!box) return;
          const km = Math.max(0.05, parseDecimal($('#genKm', root).value, 5.01));
          const pm = Math.max(2, Math.min(25, parseInt($('#genPaceM', root).value, 10) || 11));
          const ps = Math.max(0, Math.min(59, parseInt($('#genPaceS', root).value, 10) || 0));
          const spk = pm * 60 + ps;
          const totalSec = Math.round(km * spk);
          const laps = basePerim > 0 ? (km * 1000 / basePerim).toFixed(1).replace('.', ',') : '--';
          const estSteps = strideFor(rec.type || 0) > 0 ? Math.round((km * 1000) / strideFor(rec.type || 0)) : 0;
          const estKcal = Math.round(m[5] * km);
          const kmh = (3600 / spk).toFixed(1).replace('.', ',');
          const nowMs = Date.now();
          let previewTs = nowMs - totalSec * 1000;
          if (state.timeMode === 'now') previewTs = nowMs;
          else if (state.timeMode === 'custom') previewTs = parseDateTimeLocal($('#genCustomTime', root)?.value, nowMs);
          else if (dayKey(previewTs) !== dayKey(nowMs)) previewTs = nowMs;
          box.innerHTML = `Базовый круг: <b>${basePerim} м</b> → <b>~${laps} кругов</b><br>Итог: <b>${km.toFixed(2).replace('.', ',')} км</b> · <b>${fmtClock(totalSec)}</b> · ${kmh} км/ч · ~${fmtNum(estSteps)} шаг. · ${estKcal} ккал<br>Дата записи: <b>${fmtDetailTimestamp(previewTs)}</b>`;
        };

        if (!hasBase) {
          $('#btnDrawFromSheet', root)?.addEventListener('click', () => {
            closeSheet();
            beginMapDraw(ui.page === 'live' ? 'live' : 'gps');
          });
          $('#btnQuickOval', root)?.addEventListener('click', () => {
            const c = Maps.getMainCenter();
            const oval = RouteEngine.createOvalAround(c.lat, c.lon, 210, 1.32, 18);
            closeSheet();
            openLapGeneratorSheet(rec, oval);
          });
          return;
        }

        updatePreview();
        $('#genKm', root).addEventListener('input', updatePreview);
        $('#genPaceM', root).addEventListener('input', updatePreview);
        $('#genPaceS', root).addEventListener('input', updatePreview);

        root.querySelectorAll('[data-preset]').forEach((b) => {
          b.addEventListener('click', () => {
            $('#genKm', root).value = b.dataset.preset.replace('.', ',');
            updatePreview();
          });
        });
        root.querySelectorAll('[data-add]').forEach((b) => {
          b.addEventListener('click', () => {
            const cur = parseDecimal($('#genKm', root).value, 0);
            const next = +(cur + parseFloat(b.dataset.add)).toFixed(2);
            $('#genKm', root).value = String(next).replace('.', ',');
            updatePreview();
          });
        });
        root.querySelectorAll('[data-gmode]').forEach((b) => {
          b.addEventListener('click', () => {
            state.mode = b.dataset.gmode;
            root.querySelectorAll('[data-gmode]').forEach((x) => x.classList.toggle('on', x === b));
          });
        });
        root.querySelectorAll('[data-jit]').forEach((b) => {
          b.addEventListener('click', () => {
            state.jitter = parseFloat(b.dataset.jit);
            root.querySelectorAll('[data-jit]').forEach((x) => x.classList.toggle('on', x === b));
          });
        });
        root.querySelectorAll('[data-pace]').forEach((b) => {
          b.addEventListener('click', () => {
            const spk = parseInt(b.dataset.pace, 10);
            $('#genPaceM', root).value = Math.floor(spk / 60);
            $('#genPaceS', root).value = spk % 60;
            updatePreview();
          });
        });
        root.querySelectorAll('[data-tmode]').forEach((b) => {
          b.addEventListener('click', () => {
            state.timeMode = b.dataset.tmode;
            root.querySelectorAll('[data-tmode]').forEach((x) => x.classList.toggle('on', x === b));
            const wrap = $('#customTimeWrap', root);
            if (wrap) wrap.style.display = state.timeMode === 'custom' ? 'block' : 'none';
            updatePreview();
          });
        });
        $('#genCustomTime', root)?.addEventListener('input', updatePreview);

        $('#btnApplyGen', root).addEventListener('click', () => {
          const km = parseDecimal($('#genKm', root).value, 0);
          if (km < 0.05 || km > 150) {
            showFlash('Введите дистанцию от 0,05 до 150 км');
            return;
          }
          const pm = Math.max(2, Math.min(25, parseInt($('#genPaceM', root).value, 10) || 11));
          const ps = Math.max(0, Math.min(59, parseInt($('#genPaceS', root).value, 10) || 0));
          const avgSpeedMs = 1000 / Math.max(120, pm * 60 + ps);
          const customStartMs = parseDateTimeLocal($('#genCustomTime', root)?.value, Date.now());

          try {
            const res = tracker.applyLapGeneration(rec, {
              targetMeters: Math.round(km * 1000),
              mode: state.mode,
              jitterMeters: state.jitter,
              avgSpeedMs,
              timeMode: state.timeMode,
              customStartMs,
              customBasePoints: customBase || null
            });
            closeSheet();
            render();
            setTimeout(() => {
              if (ui.page === 'live') Maps.fitActiveRoute();
              if (ui.page === 'save') Maps.mountDetail('saveStreet', rec, { interactive: false, kmFlags: false });
              if (ui.page === 'detail') Maps.mountDetail('recordStreet', rec);
            }, 90);
            showFlash(`Готово: ${fmtKm(res.meters)} км (~${res.lapCount} кр.)`);
          } catch (err) {
            showFlash(err.message || 'Ошибка генерации маршрута');
          }
        });

        $('#btnSaveLoop', root)?.addEventListener('click', () => {
          const name = prompt('Название маршрута (например, Круг у самолёта):', 'Круг у самолёта');
          if (!name) return;
          db.savedLoops.unshift({
            id: 'loop-' + Date.now(),
            name: name.trim(),
            perim: basePerim,
            points: basePts.map((p) => ({ lat: p.lat, lon: p.lon }))
          });
          saveDB();
          showFlash(`Маршрут «${name.trim()}» сохранён`);
        });

        $('#btnRestoreBase', root)?.addEventListener('click', () => {
          tracker.restoreBaseTrack(rec);
          closeSheet();
          render();
          setTimeout(() => Maps.fitActiveRoute(), 90);
          showFlash('Исходный круг восстановлен');
        });

        $('#btnRedrawLoop', root)?.addEventListener('click', () => {
          closeSheet();
          beginMapDraw(ui.page === 'live' ? 'live' : 'gps');
        });
      }
    });
  }

  function beginMapDraw(returnTo = 'live') {
    ui.drawMode = true;
    ui.drawReturnTo = returnTo;
    ui.drawMeta = { count: 0, perim: 0 };
    if (ui.page !== 'live' && ui.page !== 'gps') {
      ui.page = db.active ? 'live' : 'gps';
    }
    render();
    setTimeout(() => {
      Maps.mountMain('route');
      Maps.startDrawMode([], (pts) => {
        let perim = 0;
        if (pts.length >= 3) {
          try { perim = Math.round(RouteEngine.prepareBaseLap(pts, 'loop').perim); } catch (_) {}
        }
        ui.drawMeta = { count: pts.length, perim };
        const bar = $('.drawBar');
        if (bar) bar.outerHTML = renderDrawBarHTML();
      });
    }, 60);
  }

  function finishMapDraw() {
    const pts = Maps.getDrawPoints();
    if (pts.length < 3) {
      showFlash('Отметьте минимум 3 точки на карте или нажмите «Круг здесь»');
      return;
    }
    Maps.stopDrawMode();
    ui.drawMode = false;

    if (!db.active) {
      tracker.startWorkout(ui.gpsMode, pts);
      tracker.pauseWorkout();
      ui.page = 'live';
    }
    render();
    setTimeout(() => {
      Maps.mountMain('route');
      openLapGeneratorSheet(db.active, pts);
    }, 80);
  }

  // Manual Workout / Edit Workout Sheet
  function openEditWorkoutSheet(rec = null) {
    const isNew = !rec;
    const isLive = rec === db.active;
    const cur = rec || {
      id: 'm-' + Date.now(),
      type: 0,
      at: ui.selectedDay + 12 * 3600000,
      seconds: 3000,
      meters: 5000,
      steps: 6944,
      kcal: 285,
      climb: 14,
      points: [],
      source: 'manual'
    };

    const html = `
      <div class="sheetHead">
        <h2>${isNew ? 'Добавить тренировку' : 'Изменить тренировку'}</h2>
        <button type="button" class="ic" data-close>${icon('close', 21)}</button>
      </div>
      ${!isNew && (cur.points?.length >= 2 || cur.basePoints?.length >= 2) ? `
        <button type="button" class="pauseToolBtn" id="btnOpenGenFromEdit" style="width:100%;margin-bottom:14rem">
          ${icon('loop', 16)} <span>Перерисовать круги и километры на карте</span>
        </button>
      ` : ''}
      <div class="field">
        <label>Тип активности</label>
        <select id="edType">
          ${MODES.map((m, idx) => `<option value="${idx}" ${cur.type === idx ? 'selected' : ''}>${m[3]}</option>`).join('')}
        </select>
      </div>
      <div class="twoCol">
        <div class="field">
          <label>Дистанция (км)</label>
          <input id="edKm" type="text" inputmode="decimal" value="${(cur.meters / 1000).toFixed(2).replace('.', ',')}">
        </div>
        <div class="field">
          <label>Время (минут)</label>
          <input id="edMin" type="number" min="1" max="1440" value="${Math.max(1, Math.round(cur.seconds / 60))}">
        </div>
      </div>
      <div class="twoCol">
        <div class="field">
          <label>Шаги</label>
          <input id="edSteps" type="number" min="0" max="200000" value="${Math.round(cur.steps || 0)}">
        </div>
        <div class="field">
          <label>Калории</label>
          <input id="edKcal" type="number" min="0" max="20000" value="${calcKcal(cur)}">
        </div>
      </div>
      <div class="field">
        <label>Дата и время</label>
        <input id="edWhen" type="datetime-local" value="${toDateTimeLocal(cur.at || Date.now())}" style="width:100%;height:44rem;border-radius:12rem;background:#171d26;border:1px solid #354150;padding:0 13rem;color:#fff;font-size:15rem">
      </div>
      <div class="chips" style="margin-bottom:14rem">
        <button type="button" class="chip" data-ekm="3.01">3,01 км</button>
        <button type="button" class="chip" data-ekm="5.01">5,01 км</button>
        <button type="button" class="chip" data-ekm="10.00">10 км</button>
        <button type="button" class="chip" id="edAutoCalc">Пересчитать шаги/ккал</button>
      </div>
      <div class="stackBtns">
        <button type="button" class="primary" id="edSave">Сохранить</button>
        ${!isNew && !isLive ? `<button type="button" class="danger" id="edDelete">Удалить тренировку</button>` : ''}
      </div>
    `;

    openSheet(html, {
      onMount(root) {
        const recalc = () => {
          const type = parseInt($('#edType', root).value, 10) || 0;
          const km = Math.max(0, parseDecimal($('#edKm', root).value, 0));
          const m = MODES[type] || MODES[0];
          const st = strideFor(type);
          if (st > 0) $('#edSteps', root).value = Math.round((km * 1000) / st);
          $('#edKcal', root).value = Math.round(m[5] * km);
          $('#edMin', root).value = Math.max(1, Math.round((km * 1000) / m[6] / 60));
        };
        root.querySelectorAll('[data-ekm]').forEach((b) => {
          b.addEventListener('click', () => {
            $('#edKm', root).value = b.dataset.ekm.replace('.', ',');
            recalc();
          });
        });
        $('#edAutoCalc', root)?.addEventListener('click', recalc);
        $('#btnOpenGenFromEdit', root)?.addEventListener('click', () => {
          closeSheet();
          openLapGeneratorSheet(cur);
        });
        $('#edSave', root).addEventListener('click', () => {
          const type = parseInt($('#edType', root).value, 10) || 0;
          const km = Math.max(0, parseDecimal($('#edKm', root).value, 0));
          const mins = Math.max(1, parseInt($('#edMin', root).value, 10) || 1);
          const steps = Math.max(0, parseInt($('#edSteps', root).value, 10) || 0);
          const kcal = Math.max(0, parseInt($('#edKcal', root).value, 10) || 0);

          cur.type = type;
          cur.meters = +(km * 1000).toFixed(2);
          cur.seconds = mins * 60;
          cur.steps = steps;
          cur.kcal = kcal;
          cur.at = parseDateTimeLocal($('#edWhen', root)?.value, cur.at || Date.now());

          if (isNew) {
            db.records.unshift(cur);
          }
          saveDB();
          closeSheet();
          render();
          showFlash(isNew ? 'Тренировка добавлена' : 'Изменения сохранены');
        });
        $('#edDelete', root)?.addEventListener('click', () => {
          db.records = db.records.filter((x) => x.id !== cur.id);
          saveDB();
          closeSheet();
          go('history');
          showFlash('Тренировка удалена');
        });
      }
    });
  }

  function openRoutesSheet() {
    const loops = db.savedLoops || [];
    openSheet(`
      <div class="sheetHead">
        <h2>Маршруты и круги</h2>
        <button type="button" class="ic" data-close>${icon('close', 21)}</button>
      </div>
      <div class="stackBtns" style="margin-bottom:14rem">
        <button type="button" class="primary" id="rtDraw">${icon('edit', 17)} Нарисовать круг на карте</button>
      </div>
      ${loops.length ? `
        <div class="field"><label>Сохранённые круги</label></div>
        <div class="menuList">
          ${loops.map((l) => `
            <button type="button" data-useloop="${esc(l.id)}">
              <span>${esc(l.name)} <small style="color:var(--sub)">(~${l.perim} м)</small></span>
              <span style="color:var(--accent)">Открыть</span>
            </button>
          `).join('')}
        </div>
      ` : `<p style="color:var(--sub);font-size:13.5rem;margin:6rem 0">Здесь появятся ваши сохранённые круги (например, круг вокруг самолёта). Пройдите 1 круг с GPS или нарисуйте его на карте.</p>`}
    `, {
      onMount(root) {
        $('#rtDraw', root).addEventListener('click', () => {
          closeSheet();
          beginMapDraw('gps');
        });
        root.querySelectorAll('[data-useloop]').forEach((b) => {
          b.addEventListener('click', () => {
            const loop = (db.savedLoops || []).find((x) => x.id === b.dataset.useloop);
            if (!loop) return;
            closeSheet();
            if (!db.active) {
              tracker.startWorkout(ui.gpsMode, loop.points);
              tracker.pauseWorkout();
              ui.page = 'live';
              render();
            }
            setTimeout(() => {
              Maps.mountMain('route');
              openLapGeneratorSheet(db.active, loop.points);
            }, 80);
          });
        });
      }
    });
  }

  function openSettingsSheet() {
    openSheet(`
      <div class="sheetHead">
        <h2>Настройки</h2>
        <button type="button" class="ic" data-close>${icon('close', 21)}</button>
      </div>
      <div class="twoCol">
        <div class="field">
          <label>Цель шагов / день</label>
          <input id="stGoal" type="number" min="1000" max="50000" step="500" value="${db.goal || 6000}">
        </div>
        <div class="field">
          <label>Длина шага (см)</label>
          <input id="stStride" type="number" min="40" max="120" value="${db.stride || 72}">
        </div>
      </div>
      <div class="toggleRow"><span>Голосовой тренер</span><button type="button" class="switch ${db.voice ? 'on' : ''}" data-sw="voice"></button></div>
      <div class="toggleRow"><span>Не гасить экран во время GPS</span><button type="button" class="switch ${db.awake ? 'on' : ''}" data-sw="awake"></button></div>
      <div class="toggleRow"><span>Датчик шагов (акселерометр)</span><button type="button" class="switch ${db.motion ? 'on' : ''}" data-sw="motion"></button></div>
      <div class="toggleRow"><span>Обратный отсчёт 3-2-1</span><button type="button" class="switch ${db.countdown ? 'on' : ''}" data-sw="countdown"></button></div>

      <div class="field" style="margin-top:12rem">
        <label>Слой карты</label>
        <div class="segGroup">
          ${LAYER_NAMES.map((n, idx) => `<button type="button" data-slayer="${idx}" class="${(db.layer || 0) === idx ? 'on' : ''}">${n.replace(' карта', '')}</button>`).join('')}
        </div>
      </div>

      <div class="stackBtns" style="margin-top:14rem">
        <button type="button" class="primary" id="stSave">Сохранить</button>
        <div class="twoCol">
          <button type="button" class="secondary" id="stDemo">${IS_DEMO ? 'Мои данные' : 'Демо-данные'}</button>
          <button type="button" class="secondary" id="stExport">Экспорт JSON</button>
        </div>
      </div>
    `, {
      onMount(root) {
        root.querySelectorAll('[data-sw]').forEach((sw) => {
          sw.addEventListener('click', () => {
            const k = sw.dataset.sw;
            db[k] = !db[k];
            sw.classList.toggle('on', db[k]);
            saveDB();
          });
        });
        root.querySelectorAll('[data-slayer]').forEach((b) => {
          b.addEventListener('click', () => {
            db.layer = parseInt(b.dataset.slayer, 10);
            saveDB();
            root.querySelectorAll('[data-slayer]').forEach((x) => x.classList.toggle('on', x === b));
            Maps.refreshMain();
            Maps.updateDetailLayer();
          });
        });
        $('#stSave', root).addEventListener('click', () => {
          db.goal = Math.max(1000, parseInt($('#stGoal', root).value, 10) || 6000);
          db.stride = Math.max(40, Math.min(120, parseInt($('#stStride', root).value, 10) || 72));
          saveDB();
          closeSheet();
          render();
          showFlash('Настройки сохранены');
        });
        $('#stDemo', root).addEventListener('click', () => {
          location.search = IS_DEMO ? '' : '?demo=1';
        });
        $('#stExport', root).addEventListener('click', () => {
          const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = `pacer-backup-${dayKey(Date.now())}.json`;
          a.click();
          showFlash('Резервная копия скачана');
        });
      }
    });
  }

  function openDiscardConfirm() {
    openSheet(`
      <div class="sheetHead">
        <h2>Удалить деятельность?</h2>
        <button type="button" class="ic" data-close>${icon('close', 21)}</button>
      </div>
      <p style="color:var(--sub);font-size:14rem;line-height:1.45;margin:0 0 16rem">Текущая запись не будет сохранена.</p>
      <div class="stackBtns">
        <button type="button" class="danger" id="finDiscard">Удалить</button>
        <button type="button" class="secondary" data-close>Отмена</button>
      </div>
    `, {
      center: true,
      onMount(root) {
        $('#finDiscard', root).addEventListener('click', () => {
          tracker.discardWorkout();
          closeSheet();
          go('gps');
        });
      }
    });
  }

  function openSaveTypeSheet() {
    const labels = [
      ['walk', 'Ходить'],
      ['run', 'Бежать'],
      ['hike', 'Поход'],
      ['bike', 'Ездить']
    ];
    const cur = ui.saveDraft.type != null ? ui.saveDraft.type : (db.active?.type || 0);
    openSheet(`
      <div class="radioList">
        ${labels.map(([ic, lbl], idx) => `
          <button type="button" data-stype="${idx}">
            <span class="row" style="gap:14rem">${icon(ic, 22)}<span>${lbl}</span></span>
            <span class="radioDot ${cur === idx ? 'on' : ''}"></span>
          </button>
        `).join('')}
      </div>
    `, {
      onMount(root) {
        root.querySelectorAll('[data-stype]').forEach((b) => {
          b.onclick = () => {
            const idx = parseInt(b.dataset.stype, 10);
            ui.saveDraft.type = idx;
            if (db.active) {
              db.active.type = idx;
              saveDB();
            }
            closeSheet();
            render();
          };
        });
      }
    });
  }

  function openDetailMenuSheet(rec) {
    openSheet(`
      <div class="sheetHead">
        <h2>Деятельность</h2>
        <button type="button" class="ic" data-close>${icon('close', 21)}</button>
      </div>
      <div class="menuList">
        <button type="button" id="dmShare"><span>Поделиться</span>${icon('share', 18)}</button>
        <button type="button" id="dmEdit"><span>Изменить</span>${icon('edit', 18)}</button>
        <button type="button" id="dmPhoto"><span>Добавить фото</span>${icon('camera', 18)}</button>
        <button type="button" id="dmDelete" style="color:#ff7a7a"><span>Удалить</span>${icon('trash', 18)}</button>
      </div>
    `, {
      onMount(root) {
        $('#dmShare', root).onclick = () => {
          closeSheet();
          const m = MODES[rec.type || 0] || MODES[0];
          const txt = `Pacer · ${m[3]}: ${fmtKm(rec.meters)} км за ${fmtClock(rec.seconds)} (${fmtNum(rec.steps)} шагов)`;
          if (navigator.share) navigator.share({ title: 'Pacer', text: txt }).catch(() => {});
          else {
            navigator.clipboard?.writeText(txt).catch(() => {});
            showFlash('Результат скопирован');
          }
        };
        $('#dmEdit', root).onclick = () => {
          closeSheet();
          openEditWorkoutSheet(rec);
        };
        $('#dmPhoto', root).onclick = () => {
          closeSheet();
          triggerPhoto(rec.id);
        };
        $('#dmDelete', root).onclick = () => {
          db.records = db.records.filter((x) => x.id !== rec.id);
          saveDB();
          closeSheet();
          go('history');
          showFlash('Удалено');
        };
      }
    });
  }

  function openMoreSheet() {
    openSheet(`
      <div class="sheetHead">
        <h2>Еще</h2>
        <button type="button" class="ic" data-close>${icon('close', 21)}</button>
      </div>
      <div class="menuList">
        <button type="button" id="mHistory"><span>История тренировок</span>${icon('next', 18)}</button>
        <button type="button" id="mRoutes"><span>Маршруты и круги</span>${icon('next', 18)}</button>
        <button type="button" id="mGoal"><span>Дневная цель (${fmtNum(db.goal)} шагов)</span>${icon('next', 18)}</button>
        <button type="button" id="mSettings"><span>Настройки и датчики</span>${icon('next', 18)}</button>
        <button type="button" id="mPdf"><span>Отчёт в PDF</span>${icon('next', 18)}</button>
      </div>
    `, {
      onMount(root) {
        $('#mHistory', root).onclick = () => go('history');
        $('#mRoutes', root).onclick = () => { closeSheet(); openRoutesSheet(); };
        $('#mGoal', root).onclick = () => { closeSheet(); openGoalSheet(); };
        $('#mSettings', root).onclick = () => { closeSheet(); openSettingsSheet(); };
        $('#mPdf', root).onclick = () => { closeSheet(); triggerPrint(); };
      }
    });
  }

  function openGoalSheet() {
    openSheet(`
      <div class="sheetHead">
        <h2>Цель на день</h2>
        <button type="button" class="ic" data-close>${icon('close', 21)}</button>
      </div>
      <div class="field">
        <label>Шагов в день</label>
        <input id="gVal" class="hugeInput" type="number" min="1000" max="50000" step="500" value="${db.goal || 6000}">
        <div class="chips">
          <button type="button" class="chip" data-gv="5000">5 000</button>
          <button type="button" class="chip" data-gv="6000">6 000</button>
          <button type="button" class="chip" data-gv="8000">8 000</button>
          <button type="button" class="chip" data-gv="10000">10 000</button>
        </div>
      </div>
      <button type="button" class="primary" id="gSave">Сохранить цель</button>
    `, {
      onMount(root) {
        root.querySelectorAll('[data-gv]').forEach((b) => {
          b.onclick = () => { $('#gVal', root).value = b.dataset.gv; };
        });
        $('#gSave', root).onclick = () => {
          db.goal = Math.max(1000, parseInt($('#gVal', root).value, 10) || 6000);
          saveDB();
          closeSheet();
          render();
          showFlash(`Цель обновлена: ${fmtNum(db.goal)} шагов`);
        };
      }
    });
  }

  function openGpsInfoSheet() {
    const fix = tracker.lastFix;
    const isHttps = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    openSheet(`
      <div class="sheetHead">
        <h2>Геопозиция и датчики</h2>
        <button type="button" class="ic" data-close>${icon('close', 21)}</button>
      </div>
      <div class="previewBox">
        Статус GPS: <b>${fix ? `Сигнал получен (±${Math.round(fix.acc)} м)` : (tracker.gpsError || 'Поиск спутников...')}</b><br>
        ${fix ? `Координаты: ${fix.lat.toFixed(5)}, ${fix.lon.toFixed(5)}<br>` : ''}
        Соединение: <b>${isHttps ? 'Защищённое (GPS доступен)' : 'Нужен HTTPS для GPS на Android'}</b>
      </div>
      <div class="stackBtns">
        <button type="button" class="primary" id="gpsRetry">Обновить геолокацию</button>
        <button type="button" class="secondary" data-close>Закрыть</button>
      </div>
    `, {
      onMount(root) {
        $('#gpsRetry', root).onclick = () => {
          tracker.stopGPS();
          tracker.startGPS();
          closeSheet();
          showFlash('Запрашиваем GPS...');
        };
      }
    });
  }

  function triggerPrint() {
    const rows = db.records.slice(0, 40);
    const totKm = rows.reduce((s, r) => s + (r.meters || 0), 0);
    const totSteps = rows.reduce((s, r) => s + (r.steps || 0), 0);
    printoutEl.innerHTML = `
      <h2>Pacer — Отчёт по тренировкам</h2>
      <p>Дата: ${new Date().toLocaleDateString('ru-RU')} · Тренировок: ${rows.length} · Всего: ${fmtKm(totKm)} км · Шагов: ${fmtNum(totSteps)}</p>
      <table>
        <thead><tr><th>Дата</th><th>Тип</th><th>Км</th><th>Время</th><th>Темп</th><th>Шаги</th></tr></thead>
        <tbody>
          ${rows.map((r) => `<tr>
            <td>${fmtWhen(r.at)}</td>
            <td>${(MODES[r.type || 0] || MODES[0])[3]}</td>
            <td>${fmtKm(r.meters)}</td>
            <td>${fmtClock(r.seconds)}</td>
            <td>${fmtPace(r.seconds, r.meters)}</td>
            <td>${fmtNum(r.steps)}</td>
          </tr>`).join('')}
        </tbody>
      </table>`;
    window.print();
  }

  function startWorkoutFlow() {
    if (db.countdown) {
      ui.countVal = 3;
      ui.page = 'count';
      render();
      ui.countTimer = setInterval(() => {
        ui.countVal--;
        if (ui.countVal <= 0) {
          clearInterval(ui.countTimer);
          ui.countTimer = null;
          launchLiveWorkout();
        } else {
          const el = $('.countdown .bigNum');
          if (el) el.textContent = ui.countVal;
        }
      }, 850);
    } else {
      launchLiveWorkout();
    }
  }

  function launchLiveWorkout() {
    tracker.startWorkout(ui.gpsMode);
    ui.drawMode = false;
    ui.page = 'live';
    render();
  }

  // ==================== MAIN RENDER & LIVE TICK ====================

  function render() {
    if (ui.page === 'home') appEl.innerHTML = renderHome();
    else if (ui.page === 'gps') appEl.innerHTML = renderGpsSetup();
    else if (ui.page === 'count') appEl.innerHTML = renderCountdown();
    else if (ui.page === 'live') appEl.innerHTML = renderLive();
    else if (ui.page === 'save') appEl.innerHTML = renderSaveScreen();
    else if (ui.page === 'detail') appEl.innerHTML = renderDetail();
    else if (ui.page === 'history') appEl.innerHTML = renderHistory();
    else if (ui.page === 'stats') appEl.innerHTML = renderStats();
    else if (ui.page === 'league') appEl.innerHTML = renderLeague();
    else if (ui.page === 'comp') appEl.innerHTML = renderComp();
    else if (ui.page === 'feed') appEl.innerHTML = renderFeed();

    // Mount maps & inputs after DOM settles
    if (ui.page === 'gps' || ui.page === 'live') {
      tracker.startGPS();
      Maps.mountMain('route');
      Maps.invalidateMain();
    } else if (ui.page === 'save') {
      const inp = $('#saveTitleInp');
      if (inp) {
        inp.addEventListener('input', () => { ui.saveDraft.title = inp.value; });
      }
      if (db.active && db.active.points && db.active.points.length >= 2) {
        Maps.mountDetail('saveStreet', db.active, { interactive: false, kmFlags: false });
      }
    } else if (ui.page === 'detail') {
      const r = db.records.find((x) => x.id === ui.detailId);
      if (r && r.points && r.points.length >= 2) {
        Maps.mountDetail('recordStreet', r);
      }
      if (ui.justSaved) {
        ui.justSaved = false;
        const banner = $('#syncBanner');
        if (banner) {
          setTimeout(() => { if (banner.isConnected) banner.textContent = 'Синхронизация завершена'; }, 750);
          setTimeout(() => { if (banner.isConnected) banner.classList.add('hide'); }, 2200);
        }
      }
    }
  }

  function updateLiveMetricsInPlace() {
    if (ui.page !== 'live' || !db.active || ui.drawMode) return;
    const a = db.active;
    const secs = tracker.activeSeconds();
    const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    set('km', fmtKm(a.meters));
    set('elapsed', fmtClock(secs));
    set('cal', fmtNum(calcKcal(a)));
    set('pace', fmtPace(secs, a.meters));
    set('avgSpeed', fmtSpeed(secs, a.meters));
    set('steps', fmtNum(a.steps));
    const bars = document.getElementById('gpsBars');
    if (bars) bars.className = 'bars ' + tracker.signalQuality();
    Maps.refreshMain();
  }

  tracker.onUpdate = (kind) => {
    if (kind === 'tick') {
      updateLiveMetricsInPlace();
    } else if (kind === 'gps') {
      if (ui.page === 'live') updateLiveMetricsInPlace();
      else if (ui.page === 'gps') {
        const msg = $('.gpsMsg');
        if (msg) {
          msg.textContent = tracker.gpsError
            ? tracker.gpsError
            : tracker.lastFix
              ? `GPS готов · ±${Math.round(tracker.lastFix.acc)} м`
              : 'Поиск GPS...';
        }
        Maps.refreshMain();
      }
    } else if (kind === 'state') {
      if (ui.page === 'live') render();
    }
  };

  // ==================== EVENT DELEGATION ====================

  appEl.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;

    if (btn.dataset.go) {
      if (btn.dataset.statstab != null) ui.statsTab = parseInt(btn.dataset.statstab, 10);
      go(btn.dataset.go);
      return;
    }
    if (btn.dataset.nav) {
      const n = btn.dataset.nav;
      if (n === 'more') openMoreSheet();
      else go(n);
      return;
    }
    if (btn.dataset.pickday) {
      ui.selectedDay = parseInt(btn.dataset.pickday, 10);
      render();
      return;
    }
    if (btn.dataset.mode != null) {
      ui.gpsMode = parseInt(btn.dataset.mode, 10);
      render();
      return;
    }
    if (btn.dataset.open) {
      go('detail', { detailId: btn.dataset.open });
      return;
    }
    if (btn.dataset.stab != null) {
      ui.statsTab = parseInt(btn.dataset.stab, 10);
      render();
      return;
    }
    if (btn.dataset.srange != null) {
      ui.statsRange = parseInt(btn.dataset.srange, 10);
      render();
      return;
    }
    if (btn.dataset.ftab != null) {
      ui.feedTab = parseInt(btn.dataset.ftab, 10);
      render();
      return;
    }
    if (btn.dataset.comptile) {
      const t = btn.dataset.comptile;
      if (t === 'routes') openRoutesSheet();
      else if (t === 'team') openTeamSheet();
      else if (t === 'goal') openGoalSheet();
      else go(t);
      return;
    }

    const act = btn.dataset.act;
    if (!act) return;

    switch (act) {
      case 'settings': openSettingsSheet(); break;
      case 'goalSheet': openGoalSheet(); break;
      case 'moreSheet': openMoreSheet(); break;
      case 'gpsInfo': openGpsInfoSheet(); break;
      case 'routesSheet': openRoutesSheet(); break;
      case 'addManual':
      case 'quickAdd': openEditWorkoutSheet(null); break;
      case 'refreshHome':
        render();
        showFlash('Данные обновлены');
        break;
      case 'pickDate':
        openSheet(`
          <div class="sheetHead"><h2>Выбрать дату</h2><button type="button" class="ic" data-close>${icon('close', 21)}</button></div>
          <div class="field"><input id="dateInp" type="date" value="${dayKey(ui.selectedDay)}"></div>
          <button type="button" class="primary" id="dateOk">Показать</button>
        `, {
          onMount(root) {
            $('#dateOk', root).onclick = () => {
              const v = $('#dateInp', root).value;
              if (v) {
                const [y, mo, da] = v.split('-').map(Number);
                ui.selectedDay = new Date(y, mo - 1, da).getTime();
              }
              closeSheet();
              render();
            };
          }
        });
        break;
      case 'homePhoto':
        if (db.records[0]) triggerPhoto(db.records[0].id);
        else showFlash('Сначала добавьте тренировку');
        break;
      case 'friendsSheet':
        openSheet(`
          <div class="sheetHead"><h2>Друзья</h2><button type="button" class="ic" data-close>${icon('close', 21)}</button></div>
          <p style="color:var(--sub);font-size:14rem;line-height:1.45">Все записи хранятся локально на этом устройстве. Вы можете делиться итогами тренировок кнопкой «Поделиться».</p>
          <button type="button" class="primary" data-close>Понятно</button>
        `, { center: true });
        break;
      case 'teamSheet': openTeamSheet(); break;
      case 'exitDemo': location.search = ''; break;
      case 'locate':
        Maps.locateMe();
        showFlash('Поиск вашей геопозиции');
        break;
      case 'cycleLayer':
        db.layer = ((db.layer || 0) + 1) % 3;
        saveDB();
        Maps.refreshMain();
        showFlash(LAYER_NAMES[db.layer]);
        break;
      case 'cycleDetailLayer':
        db.layer = ((db.layer || 0) + 1) % 3;
        saveDB();
        Maps.updateDetailLayer();
        showFlash(LAYER_NAMES[db.layer]);
        break;
      case 'toggleVoice':
        db.voice = !db.voice;
        saveDB();
        render();
        showFlash(db.voice ? 'Голосовой тренер включён' : 'Голосовой тренер выключен');
        break;
      case 'safetySheet':
        openSheet(`
          <div class="sheetHead"><h2>Отслеживание безопасности</h2><button type="button" class="ic" data-close>${icon('close', 21)}</button></div>
          <p style="color:var(--sub);font-size:14rem;line-height:1.45">Поделитесь текущими координатами GPS с близкими одним нажатием.</p>
          <button type="button" class="primary" id="shareCoord">Скопировать координаты</button>
        `, {
          onMount(root) {
            $('#shareCoord', root).onclick = () => {
              const f = tracker.lastFix || DEFAULT_CENTER;
              const txt = `Мои координаты: https://maps.google.com/?q=${f.lat.toFixed(6)},${f.lon.toFixed(6)}`;
              navigator.clipboard?.writeText(txt).catch(() => {});
              closeSheet();
              showFlash('Ссылка с координатами скопирована');
            };
          }
        });
        break;
      case 'goalMinSheet':
        openSheet(`
          <div class="sheetHead"><h2>Цель по времени</h2><button type="button" class="ic" data-close>${icon('close', 21)}</button></div>
          <div class="field">
            <label>Минут (0 — без цели)</label>
            <input id="gmInp" type="number" min="0" max="300" value="${db.goalMinutes || 0}">
            <div class="chips">
              <button type="button" class="chip" data-gm="0">Без цели</button>
              <button type="button" class="chip" data-gm="30">30 мин</button>
              <button type="button" class="chip" data-gm="45">45 мин</button>
              <button type="button" class="chip" data-gm="60">60 мин</button>
            </div>
          </div>
          <button type="button" class="primary" id="gmSave">Сохранить</button>
        `, {
          onMount(root) {
            root.querySelectorAll('[data-gm]').forEach((b) => { b.onclick = () => { $('#gmInp', root).value = b.dataset.gm; }; });
            $('#gmSave', root).onclick = () => {
              db.goalMinutes = Math.max(0, parseInt($('#gmInp', root).value, 10) || 0);
              saveDB();
              closeSheet();
              render();
            };
          }
        });
        break;
      case 'startGps': startWorkoutFlow(); break;
      case 'skipCount':
        clearInterval(ui.countTimer);
        ui.countTimer = null;
        launchLiveWorkout();
        break;
      case 'pauseLive':
        tracker.pauseWorkout();
        render();
        break;
      case 'resumeLive':
        tracker.resumeWorkout();
        render();
        break;
      case 'openSaveScreen':
        if (db.active) {
          ui.saveDraft = {
            title: '',
            note: '',
            privacy: 'public',
            type: db.active.type || 0
          };
          go('save');
        }
        break;
      case 'backToLive':
        go('live');
        break;
      case 'discardConfirm':
        openDiscardConfirm();
        break;
      case 'pickSaveType':
        openSaveTypeSheet();
        break;
      case 'editSaveNote':
        openSheet(`
          <div class="sheetHead"><h2>Описание</h2><button type="button" class="ic" data-close>${icon('close', 21)}</button></div>
          <div class="field"><input id="snInp" type="text" placeholder="Заметка о прогулке..." value="${esc(ui.saveDraft.note || '')}"></div>
          <button type="button" class="primary" id="snOk">Готово</button>
        `, {
          onMount(root) {
            $('#snOk', root).onclick = () => {
              ui.saveDraft.note = ($('#snInp', root).value || '').trim();
              closeSheet();
              render();
            };
          }
        });
        break;
      case 'toggleSavePrivacy':
        ui.saveDraft.privacy = ui.saveDraft.privacy === 'private' ? 'public' : 'private';
        render();
        break;
      case 'commitSaveActivity': {
        const rec = tracker.finishWorkout(ui.saveDraft);
        if (rec) {
          ui.selectedDay = startOfDay(rec.at);
          go('detail', { detailId: rec.id, justSaved: true });
        } else {
          go('home');
        }
        break;
      }
      case 'openGenSheet': openLapGeneratorSheet(db.active); break;
      case 'startDrawLive': beginMapDraw('live'); break;
      case 'cancelDraw':
        Maps.stopDrawMode();
        ui.drawMode = false;
        render();
        break;
      case 'drawDropOval': Maps.dropOvalInCenter(210); break;
      case 'drawUndo': Maps.undoDrawPoint(); break;
      case 'drawClear': Maps.clearDrawPoints(); break;
      case 'drawConfirm': finishMapDraw(); break;
      case 'fitRoute': Maps.fitActiveRoute(); break;
      case 'fitDetail': {
        const rec = db.records.find((x) => x.id === ui.detailId);
        if (rec) Maps.fitDetailRoute(rec);
        break;
      }
      case 'detailMenu': {
        const rec = db.records.find((x) => x.id === ui.detailId);
        if (rec) openDetailMenuSheet(rec);
        break;
      }
      case 'toggleRecordPrivacy': {
        const rec = db.records.find((x) => x.id === ui.detailId);
        if (rec) {
          rec.privacy = rec.privacy === 'private' ? 'public' : 'private';
          saveDB();
          render();
        }
        break;
      }
      case 'livePhoto': triggerPhoto('active'); break;
      case 'backFromDetail': go(ui.prevPage === 'history' ? 'history' : 'home'); break;
      case 'editRecord': {
        const rec = db.records.find((x) => x.id === ui.detailId);
        if (rec) openEditWorkoutSheet(rec);
        break;
      }
      case 'shareRecord': {
        const rec = db.records.find((x) => x.id === ui.detailId);
        if (!rec) break;
        const m = MODES[rec.type || 0] || MODES[0];
        const txt = `Pacer · ${m[3]}: ${fmtKm(rec.meters)} км за ${fmtClock(rec.seconds)} (темп ${fmtPace(rec.seconds, rec.meters)}, ${fmtNum(rec.steps)} шагов)`;
        if (navigator.share) navigator.share({ title: 'Pacer', text: txt }).catch(() => {});
        else {
          navigator.clipboard?.writeText(txt).catch(() => {});
          showFlash('Результат скопирован');
        }
        break;
      }
      case 'filterHistory':
        openSheet(`
          <div class="sheetHead"><h2>Фильтр записей</h2><button type="button" class="ic" data-close>${icon('close', 21)}</button></div>
          <div class="menuList">
            <button type="button" data-hf="-1"><span>Все записи</span>${ui.historyFilter === -1 ? icon('check', 18) : ''}</button>
            ${MODES.map((m, idx) => `<button type="button" data-hf="${idx}"><span>${m[3]}</span>${ui.historyFilter === idx ? icon('check', 18) : ''}</button>`).join('')}
          </div>
        `, {
          onMount(root) {
            root.querySelectorAll('[data-hf]').forEach((b) => {
              b.onclick = () => {
                ui.historyFilter = parseInt(b.dataset.hf, 10);
                closeSheet();
                render();
              };
            });
          }
        });
        break;
      case 'addWeight':
        openSheet(`
          <div class="sheetHead"><h2>Записать вес</h2><button type="button" class="ic" data-close>${icon('close', 21)}</button></div>
          <div class="field"><label>Вес (кг)</label><input id="wKg" type="text" inputmode="decimal" value="${db.weight.length ? db.weight[db.weight.length - 1].kg : 65}"></div>
          <button type="button" class="primary" id="wSave">Сохранить</button>
        `, {
          onMount(root) {
            $('#wSave', root).onclick = () => {
              const kg = parseDecimal($('#wKg', root).value, 0);
              if (kg >= 25 && kg <= 250) {
                db.weight.push({ at: Date.now(), kg: +kg.toFixed(1) });
                saveDB();
                closeSheet();
                render();
              }
            };
          }
        });
        break;
      case 'addPressure':
        openSheet(`
          <div class="sheetHead"><h2>Кровяное давление</h2><button type="button" class="ic" data-close>${icon('close', 21)}</button></div>
          <div class="twoCol">
            <div class="field"><label>Верхнее</label><input id="pSys" type="number" value="120"></div>
            <div class="field"><label>Нижнее</label><input id="pDia" type="number" value="80"></div>
          </div>
          <div class="field"><label>Пульс</label><input id="pPulse" type="number" value="72"></div>
          <button type="button" class="primary" id="pSave">Сохранить</button>
        `, {
          onMount(root) {
            $('#pSave', root).onclick = () => {
              db.pressure.push({
                at: Date.now(),
                sys: parseInt($('#pSys', root).value, 10) || 120,
                dia: parseInt($('#pDia', root).value, 10) || 80,
                pulse: parseInt($('#pPulse', root).value, 10) || 72
              });
              saveDB();
              closeSheet();
              render();
            };
          }
        });
        break;
      case 'printReport': triggerPrint(); break;
    }
  });

  function openTeamSheet() {
    openSheet(`
      <div class="sheetHead"><h2>Создать команду</h2><button type="button" class="ic" data-close>${icon('close', 21)}</button></div>
      <div class="field"><label>Название команды</label><input id="tmName" type="text" placeholder="Например, Уфа Физра"></div>
      <button type="button" class="primary" id="tmSave">Создать</button>
    `, {
      onMount(root) {
        $('#tmSave', root).onclick = () => {
          const n = ($('#tmName', root).value || '').trim();
          if (!n) return;
          db.teams.push({ name: n, members: 1, at: Date.now() });
          saveDB();
          closeSheet();
          render();
          showFlash(`Команда «${n}» создана`);
        };
      }
    });
  }

  overlayEl.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) closeSheet();
  });

  // Swipe left/right between Home <-> GPS
  let touchX = 0, touchY = 0;
  appEl.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    touchX = e.touches[0].clientX;
    touchY = e.touches[0].clientY;
  }, { passive: true });
  appEl.addEventListener('touchend', (e) => {
    if (ui.page !== 'home' && ui.page !== 'gps') return;
    if (ui.drawMode) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - touchX;
    const dy = t.clientY - touchY;
    if (Math.abs(dx) > 70 && Math.abs(dy) < 45) {
      if (dx < 0 && ui.page === 'home') go('gps');
      else if (dx > 0 && ui.page === 'gps') go('home');
    }
  }, { passive: true });

  // Auto-sync Today when phone wakes up on a new calendar day
  let lastSeenDay = dayKey(Date.now());
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      const nowDay = dayKey(Date.now());
      if (nowDay !== lastSeenDay) {
        lastSeenDay = nowDay;
        ui.selectedDay = startOfDay(Date.now());
        if (ui.page === 'home') render();
      }
    }
  });

  // Expose minimal debug/testing hook on window
  window.PacerApp = { go, openLapGeneratorSheet, beginMapDraw, render };

  tracker.init();
  render();
})();
