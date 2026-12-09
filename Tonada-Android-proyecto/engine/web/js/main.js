'use strict';
/* Tonada – startup, keyboard, drag & drop, lifecycle */

async function boot() {
  document.title = 'Tonada';
  const [set, pls, favs, hist, prefs, eq, rg, misc, queues, caps] = await Promise.all([
    KV.load('settings', null), KV.load('playlists', []), KV.load('favorites', []), KV.load('history', []), KV.load('prefs', {}),
    KV.load('eq', null), KV.load('rgcache', {}), KV.load('misc', {}), KV.load('queues', null), api.get('/api/caps').catch(() => ({})),
  ]);
  S.caps = caps;
  S.set = { ...DEFAULTS, ...(set || {}) };
  // sanitize list-typed settings
  for (const k of ['tabOrder', 'tabsHidden', 'folders', 'excluded', 'quick', 'alnumTags']) if (!Array.isArray(S.set[k])) S.set[k] = DEFAULTS[k].slice();
  for (const k of Object.keys(TABS)) if (!S.set.tabOrder.includes(k)) S.set.tabOrder.push(k);
  if (!S.set.sortDir || typeof S.set.sortDir !== 'object') S.set.sortDir = {};
  S.playlists = Array.isArray(pls) ? pls : [];
  S.favorites = new Set(Array.isArray(favs) ? favs : []);
  S.history = Array.isArray(hist) ? hist : [];
  S.prefs = prefs && typeof prefs === 'object' ? prefs : {};
  S.eq = eq && eq.base ? eq : { base: newEqProfile(), devices: {}, presets: [], sink: 'default' };
  S.eq.devices ||= {}; S.eq.presets ||= []; S.eq.sink ||= 'default';
  S.rgcache = rg && typeof rg === 'object' ? rg : {};
  S.misc = misc && typeof misc === 'object' ? misc : {};
  if (IS_PHONE) {
    if (!S.misc.musV1) {                       // one-time move to the new phone layout: tab order like Musicolet, cover opens lyrics
      S.misc.musV1 = 1;
      if (set && set.tabOrder) S.set.tabOrder = DEFAULTS.tabOrder.slice();
      if (S.set.artTap === 'viewer') S.set.artTap = 'lyrics';
      saveSettings(); saveMisc();
    }
  } else if (!S.misc.musRevert) {              // PC: 1.3.0 briefly changed the look; put the classic defaults back once
    S.misc.musRevert = 1;
    if (S.misc.musV1) { S.set.tabOrder = TAB_ORDER_PC.slice(); if (S.set.artTap === 'lyrics') S.set.artTap = 'viewer'; saveSettings(); }
    saveMisc();
  }
  S.queues = queues && Array.isArray(queues.list) ? queues : { list: [], cur: 0 };
  if (S.queues.cur >= S.queues.list.length) S.queues.cur = 0;
  if (S.misc.vol != null) P.vol = S.misc.vol;
  if (S.set.alwaysPrev && S.set.prevMode === 'restart') S.set.prevMode = 'always';
  rebuildStats();
  applyTheme(); applyUiPrefs();
  if (S.set.rememberTabs && S.misc.tab && TABS[S.misc.tab]) Nav.tab = S.misc.tab;

  try { await loadLibrary(); } catch (e) { console.warn(e); }
  buildBar(); renderAll();
  P.setupSession(); initMiniBridge();
  initKeys(); initDrop(); initLifecycle(); initAutoRescan(); initSwipeTabs();

  // restore last queue
  const q = P.q;
  if (q && q.curId && S.byId.has(q.curId) && S.set.resumeOnStart !== 'none') {
    const play = S.set.resumeOnStart === 'resume' || S.set.autoPlayOnStart;
    try { await P.loadCurrent(play, q.time || 0); } catch (e) { console.warn(e); }
  }
  // first run / scan on start
  if (!S.set.folders.length && !S.misc.welcomed && !Lib.visible.length) openWelcome();
  else if (S.set.scanOnStart && S.set.folders.length) rescan(false);
  runAutoBackup(); runAutoExports();
  Remote.init().catch(e => console.warn('remote', e));
}

/* ---------- auto backup ---------- */
async function runAutoBackup() {
  const mode = S.set.autoBackup; if (mode === 'off' || !S.set.backupDir) return;
  const days = { day: 1, week: 7, month: 30 }[mode] || 7, last = S.misc.lastBackup || 0;
  if (Date.now() - last < days * 86400e3 - 3600e3) return;
  try {
    await Promise.all(Object.keys(KV.timers).map(n => KV.flush(n)));
    const stamp = new Date().toISOString().slice(0, 10);
    await api.post('/api/backup/create', { path: joinPath(S.set.backupDir, `Tonada-auto-backup-${stamp}.zip`) });
    S.misc.lastBackup = Date.now(); saveMisc(); toast(t('Backup created successfully.'));
  } catch (e) { console.warn(e); }
}

/* ---------- keyboard ---------- */
function initKeys() {
  const typing = e => { const el = e.target; return el && (el.tagName === 'INPUT' && !['checkbox', 'range', 'button'].includes(el.type) || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable); };
  document.addEventListener('keydown', e => {
    idleAt = Date.now();
    if (e.key === 'Escape') {
      if (dialogs.length) { dialogs[dialogs.length - 1].close(); return; }
      if (NP.open) { if (!musBack()) closeNowPlaying(); return; }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); if (NP.open) closeNowPlaying(); if (musOn() && Nav.tab !== 'search' && !Nav.search && innerWidth < 720) openTab('search'); const s = $('#gsearch'); if (s) { s.focus(); s.select(); } return; }
    if (typing(e) || dialogs.length || e.altKey) return;
    const k = e.key;
    if (e.ctrlKey || e.metaKey) {
      if (k === 'ArrowRight') { e.preventDefault(); P.next(); } else if (k === 'ArrowLeft') { e.preventDefault(); P.prev(); }
      return;
    }
    switch (k) {
      case ' ': if (e.target.tagName === 'BUTTON') return; e.preventDefault(); P.toggle(); break;
      case 'ArrowRight': if (e.target.type === 'range') return; e.preventDefault(); P.seekBy(5); break;
      case 'ArrowLeft': if (e.target.type === 'range') return; e.preventDefault(); P.seekBy(-5); break;
      case 'ArrowUp': if (e.target.type === 'range') return; e.preventDefault(); P.setVolume(P.vol + 0.05); break;
      case 'ArrowDown': if (e.target.type === 'range') return; e.preventDefault(); P.setVolume(P.vol - 0.05); break;
      case 'm': case 'M': P.toggleMute(); break;
      case 's': case 'S': P.setShuffle(!P.shuffle); break;
      case 'r': case 'R': P.cycleRepeat(); break;
      case 'f': case 'F': toggleFavCur(); break;
      case 'l': case 'L': if (NP.open && NP.mus) { MN.mode === 'lyrics' ? musShowArt() : musShowLyrics(); } else NP.open && NP.tab === 'lyrics' ? closeNowPlaying() : openNowPlaying('lyrics'); break;
      case 'q': case 'Q': if (musOn()) { Nav.tab === 'nowq' && !NP.open ? openNowPlaying() : openTab('nowq'); } else NP.open && NP.tab === 'queue' ? closeNowPlaying() : openNowPlaying('queue'); break;
      case 'n': case 'N': toggleNowPlaying(); break;
      case 'MediaPlayPause': P.toggle(); break;
      default: return;
    }
  });
  document.addEventListener('contextmenu', e => { if (!e.target.closest('input,textarea')) e.preventDefault(); });
}

/* ---------- drag & drop ---------- */
function initDrop() {
  const dz = $('#dropzone'); let depth = 0;
  const has = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  window.addEventListener('dragenter', e => { if (!has(e)) return; depth++; dz.hidden = false; });
  window.addEventListener('dragleave', e => { if (!has(e)) return; depth = Math.max(0, depth - 1); if (!depth) dz.hidden = true; });
  window.addEventListener('dragover', e => { if (has(e)) e.preventDefault(); });
  window.addEventListener('drop', e => { if (!has(e)) return; e.preventDefault(); depth = 0; dz.hidden = true; handleDrop(e.dataTransfer.files); });
}

/* ---------- lost connection: the program stopped while the window stayed open ----------
 * A failed request is NOT enough to scare the person: the page first keeps probing the program in silence (a sleep/resume,
 * a network hiccup or a cancelled request recovers by itself in a second or two). The message only appears when the program
 * has really not answered for 20 s, and it disappears by itself the moment it answers again (reloading only if it was restarted). */
let _lost = null, _boot = null, _probing = false;
async function engineAlive() {
  try {
    const r = await fetch('/api/hello', { cache: 'no-store', signal: AbortSignal.timeout(4000) }); if (!r.ok) return false;
    const j = await r.json();
    if (_boot === null) _boot = j.boot || '';
    else if (j.boot && j.boot !== _boot) { location.reload(); return true; }   // the program was restarted: a fresh page
    return true;
  } catch { return false; }
}
function showLost() {
  if (_lost) return;
  const msg = h('div', { style: { fontSize: '13px', color: 'var(--fg2)', marginTop: '8px' } }, t('Reconnecting…'));
  _lost = h('div', { style: { position: 'fixed', inset: 0, zIndex: 99999, background: 'rgba(8,9,12,.88)', display: 'grid', placeItems: 'center', textAlign: 'center', padding: '24px' } },
    h('div', { style: { maxWidth: '420px' } },
      h('div', { style: { fontSize: '18px', fontWeight: 700 } }, t('Tonada lost its connection to the program.')), msg,
      h('div', { style: { marginTop: '18px' } }, h('button', { class: 'btn', onclick: () => { try { window.close(); } catch { } } }, t('Close window')))));
  _lost.msg = msg; document.body.append(_lost);
}
function serverLost() {
  if (_probing) return; _probing = true;
  const since = Date.now();
  (async () => {
    for (;;) {
      if (await engineAlive()) {
        try { const r = await fetch('/api/ping', { signal: AbortSignal.timeout(4000) }); if (r.ok) { _probing = false; window._lostClear && window._lostClear(); if (_lost) { _lost.remove(); _lost = null; } return; } } catch { }
      }
      const down = Date.now() - since;
      if (down > 20000) { showLost(); if (down > 100000 && _lost) _lost.msg.textContent = t('Tonada is not running. Close this window and open Tonada again from its shortcut.'); }
      await new Promise(r => setTimeout(r, 2000));
    }
  })();
}

/* ---------- lifecycle ---------- */
let idleAt = Date.now();
function initLifecycle() {
  let fails = 0; window._lostClear = () => { fails = 0; };
  engineAlive();
  const ping = () => fetch('/api/ping', { signal: AbortSignal.timeout(8000) }).then(r => { if (!r.ok) throw new Error(r.status); fails = 0; }).catch(() => { fails++; serverLost(); });
  window._netFail = () => { fails++; serverLost(); };
  ping(); setInterval(ping, 10000);
  window.addEventListener('pagehide', () => { try { P.saveProgress(); } catch { } navigator.sendBeacon && navigator.sendBeacon('/api/bye', ''); });
  ['mousedown', 'mousemove', 'wheel', 'touchstart'].forEach(ev => document.addEventListener(ev, () => { idleAt = Date.now(); }, { passive: true }));
  setInterval(() => {
    const m = S.set.closeIdleMin; if (m > 0 && !P.playing && Date.now() - idleAt > m * 60e3 && Date.now() - (P._pausedAt || 0) > m * 60e3) exitApp();
  }, 30000);
  bus.on('state', () => { if (!P.playing) P._pausedAt = Date.now(); idleAt = Date.now(); });
  bus.on('track', () => {
    const tr = P.track; document.title = tr ? `${tr.t} – Tonada` : 'Tonada';
    if (window.chrome && window.chrome.webview) setTimeout(() => api.post('/api/title', { t: document.title }).catch(() => { }), 400);   // native window caption
  });
  // server events
  try {
    const es = new EventSource('/api/events');
    es.onmessage = async ev => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'open' && m.tracks && m.tracks.length) {
        registerTracks(m.tracks);
        await P.playTracks(m.tracks, null, { name: t('Opened files'), key: 'open:' + uid() });
      } else if (m.type === 'scan-done' && !_scanning) { try { await loadLibrary(); } catch { } }
    };
  } catch { }
}

window.addEventListener('error', e => console.error(e.error || e.message));
window.addEventListener('unhandledrejection', e => console.error(e.reason));
boot().catch(e => { console.error(e); const d = document.createElement('pre'); d.style.cssText = 'padding:20px;color:#f66;white-space:pre-wrap'; d.textContent = 'Tonada failed to start:\n' + (e && e.stack || e); document.body.append(d); });
