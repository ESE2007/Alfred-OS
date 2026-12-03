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
  initKeys(); initDrop(); initLifecycle();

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
      if (NP.open) { closeNowPlaying(); return; }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); if (NP.open) closeNowPlaying(); const s = $('#gsearch'); if (s) { s.focus(); s.select(); } return; }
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
      case 'l': case 'L': NP.open && NP.tab === 'lyrics' ? closeNowPlaying() : openNowPlaying('lyrics'); break;
      case 'q': case 'Q': NP.open && NP.tab === 'queue' ? closeNowPlaying() : openNowPlaying('queue'); break;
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

/* ---------- lost connection: the program stopped while the window stayed open ---------- */
let _lost = null;
function serverLost() {
  if (_lost) return;
  const msg = h('div', { style: { fontSize: '13px', color: 'var(--fg2)', marginTop: '8px' } }, t('Reconnecting…'));
  _lost = h('div', { style: { position: 'fixed', inset: 0, zIndex: 99999, background: 'rgba(8,9,12,.88)', display: 'grid', placeItems: 'center', textAlign: 'center', padding: '24px' } },
    h('div', { style: { maxWidth: '420px' } },
      h('div', { style: { fontSize: '18px', fontWeight: 700 } }, t('Tonada lost its connection to the program.')), msg,
      h('div', { style: { marginTop: '18px' } }, h('button', { class: 'btn', onclick: () => { try { window.close(); } catch { } } }, t('Close window')))));
  document.body.append(_lost);
  let tries = 0;
  const iv = setInterval(async () => {
    tries++;
    try {
      const hello = await fetch('/api/hello'); if (!hello.ok) throw 0;
      const r = await fetch('/api/ping');
      if (r.ok) { clearInterval(iv); location.reload(); return; }
      msg.textContent = t('Restart Tonada from its shortcut to continue.');
    } catch { if (tries > 40) msg.textContent = t('Tonada is not running. Close this window and open Tonada again from its shortcut.'); }
  }, 2500);
}

/* ---------- lifecycle ---------- */
let idleAt = Date.now();
function initLifecycle() {
  let fails = 0;
  const ping = () => fetch('/api/ping').then(r => { if (!r.ok) throw new Error(r.status); fails = 0; }).catch(() => { if (++fails >= 2) serverLost(); });
  window._netFail = () => { if (++fails >= 2) serverLost(); else setTimeout(ping, 1500); };
  ping(); setInterval(ping, 10000);
  window.addEventListener('pagehide', () => { try { P.saveProgress(); } catch { } navigator.sendBeacon && navigator.sendBeacon('/api/bye', ''); });
  ['mousedown', 'mousemove', 'wheel', 'touchstart'].forEach(ev => document.addEventListener(ev, () => { idleAt = Date.now(); }, { passive: true }));
  setInterval(() => {
    const m = S.set.closeIdleMin; if (m > 0 && !P.playing && Date.now() - idleAt > m * 60e3 && Date.now() - (P._pausedAt || 0) > m * 60e3) exitApp();
  }, 30000);
  bus.on('state', () => { if (!P.playing) P._pausedAt = Date.now(); idleAt = Date.now(); });
  bus.on('track', () => { const tr = P.track; document.title = tr ? `${tr.t} – Tonada` : 'Tonada'; });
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
