'use strict';
const IS_ELECTRON = /Electron\//.test(navigator.userAgent);
/* Tonada – core utilities, API, persistence and global state */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && k !== 'list' && k !== 'form') { try { el[k] = v; } catch { el.setAttribute(k, v); } }
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(c));
  }
  return el;
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const sleep = ms => new Promise(r => setTimeout(r, ms));
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
function norm(s) { return (s || '').toString().normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
function pad(n) { return n < 10 ? '0' + n : '' + n; }
function fmtTime(s) {
  if (!isFinite(s) || s < 0) s = 0;
  s = Math.floor(s);
  const hh = Math.floor(s / 3600), mm = Math.floor(s / 60) % 60, ss = s % 60;
  return hh ? `${hh}:${pad(mm)}:${pad(ss)}` : `${mm}:${pad(ss)}`;
}
function fmtLong(s) {
  s = Math.round(s || 0);
  const d = Math.floor(s / 86400), hh = Math.floor(s / 3600) % 24, mm = Math.floor(s / 60) % 60;
  if (d) return `${d} ${t('d')} ${hh} ${t('h')}`;
  if (hh) return `${hh} ${t('h')} ${mm} ${t('min')}`;
  if (mm) return `${mm} ${t('min')}`;
  return `${s} ${t('s')}`;
}
function fmtSize(b) {
  if (b < 1024) return b + ' B';
  const u = ['KB', 'MB', 'GB']; let i = -1;
  do { b /= 1024; i++; } while (b >= 1024 && i < 2);
  return b.toFixed(b < 10 ? 1 : 0) + ' ' + u[i];
}
function fmtDate(ts) { return ts ? new Date(ts * 1000).toLocaleDateString(LANG) : '—'; }
function fmtDateTime(ts) { return ts ? new Date(ts * 1000).toLocaleString(LANG) : '—'; }
function baseName(p) { return (p || '').split(/[\\/]/).pop(); }
function dirName(p) { const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')); if (i < 0) return p; const d = p.slice(0, i); return /^[A-Za-z]:$/.test(d) ? d + p[i] : (i === 0 ? p[0] : d); }
function joinPath(d, n) { const sep = d.includes('\\') ? '\\' : '/'; return d.replace(/[\\/]+$/, '') + sep + n; }
function sameDir(a, b) { return norm(a).replace(/[\\/]+$/, '') === norm(b).replace(/[\\/]+$/, ''); }
function isUnder(p, dir) { const a = p.toLowerCase().replace(/\\/g, '/'), d = dir.toLowerCase().replace(/\\/g, '/').replace(/\/+$/, ''); return a === d || a.startsWith(d + '/'); }
function shuffleArr(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0;[a[i], a[j]] = [a[j], a[i]]; } return a; }
function download(name, text, type = 'text/plain') {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }); a.click();
}

/* ---------- API ---------- */
const api = {
  async req(method, url, body, raw) {
    const opt = { method, headers: {} };
    if (body !== undefined) {
      if (raw) { opt.body = body; } else { opt.body = JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; }
    }
    let r;
    try { r = await fetch(url, opt); } catch (e) { if (window._netFail && !(e && e.name === 'AbortError')) window._netFail(); throw e; }
    let j = null; try { j = await r.json(); } catch { }
    if (!r.ok) throw new Error((j && j.error) || r.statusText);
    return j;
  },
  get: u => api.req('GET', u),
  post: (u, b) => api.req('POST', u, b),
  put: (u, b) => api.req('PUT', u, b),
};

/* ---------- event bus ---------- */
const bus = (() => {
  const m = {};
  return {
    on(e, f) { (m[e] ||= []).push(f); return () => { m[e] = m[e].filter(x => x !== f); }; },
    emit(e, ...a) { (m[e] || []).slice().forEach(f => { try { f(...a); } catch (err) { console.error(err); } }); },
  };
})();

/* ---------- persistent KV (server side) ---------- */
const KV = {
  cache: {}, timers: {},
  async load(name, def) {
    try { const v = await api.get('/api/kv/' + name); KV.cache[name] = v ?? def; } catch { KV.cache[name] = def; }
    return KV.cache[name];
  },
  set(name, value, delay = 600) {
    KV.cache[name] = value;
    clearTimeout(KV.timers[name]);
    KV.timers[name] = setTimeout(() => KV.flush(name), delay);
  },
  async flush(name) {
    clearTimeout(KV.timers[name]); delete KV.timers[name];
    try { await api.put('/api/kv/' + name, KV.cache[name]); } catch (e) { console.warn('kv save failed', name, e); }
  },
  flushAll() { Object.keys(KV.timers).forEach(n => { clearTimeout(KV.timers[n]); try { navigator.sendBeacon && 0; } catch { } fetch('/api/kv/' + n, { method: 'PUT', body: JSON.stringify(KV.cache[n]), keepalive: true }); }); KV.timers = {}; },
};
window.addEventListener('pagehide', () => KV.flushAll());

/* ---------- settings ---------- */
const IS_PHONE = document.documentElement.classList.contains('android');   // the Android app: Musicolet-style interface; the PC keeps the classic one
const TAB_ORDER_PC = ['playlists', 'queues', 'albums', 'artists', 'albumartists', 'genres', 'composers', 'folders'];
const DEFAULTS = {
  lang: 'auto', theme: 'dark', dayStart: '07:00', nightStart: '19:00', accent: 'indigo', accentArt: false, colorize: false, fontScale: 100,
  layout: 'auto', tabOrder: IS_PHONE ? ['folders', 'albums', 'artists', 'genres', 'playlists', 'albumartists', 'composers', 'queues'] : TAB_ORDER_PC.slice(), tabsHidden: [],
  albumView: 'grid', gridSize: 170, loadArt: true, folderArt: true, folderArtNames: 'cover, folder, front',
  perf: 'auto', blur: 2, vizOn: true, centerInfo: false, ffButtons: 'long', seekThumbOnly: false, keepAwakeNP: true, keepAwakeLyrics: true,
  quick: ['fav', 'playlist', 'sleep', 'eq', 'speed', 'lyrics', 'bookmark'],
  lyricsSize: 24, lyricsAlign: 'center', lyricsSrc: 'auto',
  confirmExit: false,
  folders: [], excluded: [], minDuration: 0, skipNomedia: true, skipDot: true, scanOnStart: true, autoRescan: true,
  multiArtist: false, multiAlbumArtist: false, multiComposer: false, multiGenre: false,
  sepArtist: ', & ; / feat. ft.', sepAlbumArtist: ', & ; / feat.', sepComposer: ', & ; /', sepGenre: ', ; /',
  ignoreWordsOn: false, ignoreWords: 'a, an, the', alnumSort: true, alnumTags: ['title', 'album', 'artist', 'albumartist', 'genre', 'composer', 'folder'],
  albumMergeAA: true, albumMergeYear: false, albumMergeFolder: false,
  folderMode: 'hier', recentDays: 30, useAlbumArtistFallback: false,
  crossfade: 0, gapless: true, fadeIn: 0, fadeOut: 0,
  rgMode: 'off', rgPreamp: 0, rgNoClip: true, rgPreferTags: true, rgAuto: false,
  perSongSpeed: true, endOfQueue: 'stop', nextPrevFF: false, ffSec: 10, rwSec: 10, alwaysPrev: false,
  resumeOnStart: 'ask', autoPlayOnStart: false,
  pauseOnMute: false, resumeOnUnmute: false, noPlayAtZero: false,
  pauseOnDisconnect: true, resumeOnConnect: false,
  playedMode: 'percent', playedValue: 30,
  multiPress: false, multiPressDelay: 400, pressDouble: 'next', pressTriple: 'prev',
  queueConflict: 'replace', confirmRemoveQueue: true,
  autoBackup: 'off', backupDir: '', autoCSV: 'off', csvDir: '',
  sleepFade: false, closeIdleMin: 0,
  noSwipeRemove: false, rememberTabs: true,
  searchEngine: 'https://www.google.com/search?q=', artQuery: '<ar> <al> album art', lyricsQuery: '<ar> <t> lyrics',
  sortSongs: 'title', sortAlbums: 'album', sortArtists: 'name', sortAA: 'name', sortGenres: 'name', sortComposers: 'name', sortFolders: 'name', sortFolderSongs: 'filename', sortSubfolders: 'name', foldersFirst: true, sortPlaylists: 'manual',
  sortDir: {},
  mono: false, balance: 0,
  mainFolder: '', maxDuration: 0, prevMode: 'restart', rgPreampNoRG: 0, speedLongOnly: false,
  rememberPos: true, rememberPosMin: 10, resumePosMode: 'ask', notifyTrack: false, ignoreMediaSession: false,
  artFit: 'cover', showVolume: true, scrollText: false, iconsBefore: false, showRemaining: false, showFileNames: false,
  artTap: IS_PHONE ? 'lyrics' : 'viewer', selAutoClose: false, viewModes: {}, groupExtra: true, plConflict: 'merge',
};
const ACCENTS = {
  indigo: '#6c7bff', blue: '#3b82f6', lightblue: '#38bdf8', cyan: '#22d3ee', teal: '#2dd4bf', green: '#34d399', lightgreen: '#86d957', lime: '#c6e03a',
  amber: '#fbbf24', orange: '#fb923c', deeporange: '#ff6a3d', red: '#f4525e', pink: '#f472b6', purple: '#b06cf0', deeppurple: '#8b5cf6', white: '#e8eaf0',
};

const S = {
  set: { ...DEFAULTS },
  tracks: [], byId: new Map(), adhoc: new Map(),
  playlists: [], favorites: new Set(), history: [], plays: new Map(), lastPlayed: new Map(),
  queues: { list: [], cur: 0 }, prefs: {}, eq: null, rgcache: {}, misc: {}, caps: {},
};
function setting(k) { return S.set[k]; }
function saveSettings() { KV.set('settings', S.set); }
function setSetting(k, v) { S.set[k] = v; saveSettings(); bus.emit('setting', k, v); }
function savePlaylists() { KV.set('playlists', S.playlists); }
function saveFavs() { KV.set('favorites', [...S.favorites]); }
function saveMisc() { KV.set('misc', S.misc); }
function savePrefs() { KV.set('prefs', S.prefs); }
function trackPref(id) { return S.prefs[id] || (S.prefs[id] = {}); }

const toastBox = () => $('#toasts');
function toast(msg, err) {
  const el = h('div', { class: 'toast' + (err ? ' err' : '') }, msg);
  toastBox().append(el);
  setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = 0; setTimeout(() => el.remove(), 320); }, err ? 4200 : 2200);
}

/* ---------- icons ---------- */
const ICONS = {
  phone: 'M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM11 18.5h2',
  play: ['fill', 'M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z'],
  pause: ['fill', 'M7 4h3.5v16H7zM13.5 4H17v16h-3.5z'],
  next: ['fill', 'M6 4.5v15a1 1 0 0 0 1.5.86l10-7.5a1 1 0 0 0 0-1.72l-10-7.5A1 1 0 0 0 6 4.5zM18 4h2.5v16H18z'],
  prev: ['fill', 'M18 4.5v15a1 1 0 0 1-1.5.86l-10-7.5a1 1 0 0 1 0-1.72l10-7.5A1 1 0 0 1 18 4.5zM6 4H3.5v16H6z'],
  shuffle: 'M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22M18 2l4 4-4 4M2 6h1.9c1.5 0 2.9.9 3.6 2.2M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8M18 14l4 4-4 4',
  repeat: 'M17 2l4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3',
  repeat1: 'M17 2l4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3M11 10h1v4',
  rewind: 'M11 19L2 12l9-7zM22 19l-9-7 9-7z', ff: 'M13 19l9-7-9-7zM2 19l9-7-9-7z',
  vol: 'M11 5L6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14', volx: 'M11 5L6 9H2v6h4l5 4zM23 9l-6 6M17 9l6 6', vol1: 'M11 5L6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7',
  heart: 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21.2l7.8-7.7 1-1.1a5.5 5.5 0 0 0 0-7.8z',
  heartf: ['fill', 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21.2l7.8-7.7 1-1.1a5.5 5.5 0 0 0 0-7.8z'],
  search: 'M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM21 21l-4.3-4.3', menu: 'M3 12h18M3 6h18M3 18h18', more: ['fill', 'M12 6.5a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2zM12 13.6a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2zM12 20.7a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2z'],
  queue: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01', playlist: 'M3 6h13M3 12h13M3 18h8M19 15v6M16 18h6',
  music: 'M9 18V5l12-2v13M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  disc: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  users: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
  folder: 'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z', folderplus: 'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2zM12 11v6M9 14h6',
  tag: 'M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8zM7 7h.01',
  pen: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z', composer: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z',
  sliders: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6', gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  x: 'M18 6L6 18M6 6l12 12', check: 'M20 6L9 17l-5-5', plus: 'M12 5v14M5 12h14', minus: 'M5 12h14',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9.5a1 1 0 1 0 .01 0', mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  down: 'M6 9l6 6 6-6', up: 'M18 15l-6-6-6 6', left: 'M15 18l-6-6 6-6', right: 'M9 18l6-6-6-6',
  trash: 'M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2', moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  lyrics: 'M17 10H3M21 6H3M21 14H3M17 18H3', cut: 'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12',
  dl: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3', ul: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12',
  bookmark: 'M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z', info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01',
  pip: 'M3 5h18v14H3zM12 12h8v6h-8z', ext: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14L21 3',
  copy: 'M9 9h11v11H9zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1', sort: 'M11 5h10M11 9h7M11 13h4M3 17l3 3 3-3M6 18V4',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z', list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  speed: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 12l4-4M12 7v1M7 12H6M17 12h1', rot: 'M23 4v6h-6M1 20v-6h6M3.5 9a9 9 0 0 1 14.9-3.4L23 10M1 14l4.6 4.4A9 9 0 0 0 20.5 15',
  ab: 'M2.5 19L6.5 6l4 13M4 14.5h5M14.5 6h3a3 3 0 0 1 0 6.2h-3M14.5 12.2h3.5a3.2 3.2 0 0 1 0 6.4h-3.5V6', home: 'M3 12l9-9 9 9M5 10v10h5v-6h4v6h5V10',
  star: 'M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z', wave: 'M2 12h2l2-7 3 14 3-10 2 6 2-3h6', shuf1: 'M3 3l18 18',
  eq: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6', cast: 'M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6M2 12a9 9 0 0 1 8 8M2 16a5 5 0 0 1 4 4M2 20h.01',
  restore: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2', help: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01',
  moveup: 'M12 19V5M5 12l7-7 7 7', movedn: 'M12 5v14M19 12l-7 7-7-7', stopn: 'M5 5h14v14H5z', clear: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14',
  external: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14L21 3', sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  mic: 'M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v4M8 23h8',
  dots: ['fill', 'M5 10.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2zM12 10.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2zM19 10.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2z'],
  bars: ['fill', 'M4 12h3.6v8H4zM10.2 4h3.6v16h-3.6zM16.4 9H20v11h-3.6z'],
  npc: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM10 8.2v7.6l6-3.8z',
  npcf: ['fill', 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM10 8.2l6 3.8-6 3.8z'],
  qnote: 'M3 6h11M3 11h8M3 16h6M18 18V5l3 1.5M18 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  checkc: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM8 12.5l3 3 5-6',
  tsize: 'M3 8V5h11v3M8.5 5v13M6 18h5M14 12v-1.5h7V12M17.5 10.5V18M16 18h3',
};
function ic(name, cls = '') {
  let d = ICONS[name] || ICONS.music, fill = false;
  if (Array.isArray(d)) { fill = true; d = d[1]; }
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'ic ' + (fill ? 'fill ' : '') + cls);
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); svg.append(p);
  return svg;
}
function ib(icon, title, onclick, cls = '') { return h('button', { class: 'ib ' + cls, title: title || '', onclick }, ic(icon)); }
