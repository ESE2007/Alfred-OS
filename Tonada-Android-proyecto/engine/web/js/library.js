'use strict';
/* Tonada – library indexes, sorting and search */

const Lib = {
  albums: [], artists: [], albumartists: [], genres: [], composers: [], folderRoots: [], folderList: [],
  visible: [], gen: 0,
};

function artistName(tr) { return tr.ar || t('Unknown artist'); }
function albumName(tr) { return tr.al || t('Unknown album'); }
/** cover size to request for something shown `css` px wide: the screen's pixel density counts (a 48 px row on a 2.6x phone needs ~125 px) */
function artPx(css) {
  const d = Math.min(window.devicePixelRatio || 1, (typeof isLite === 'function' && isLite()) ? 2 : 3);
  return Math.max(64, Math.min(1200, Math.ceil(css * d / 32) * 32));
}
function artUrl(tr, size) {
  if (!tr || !S.set.loadArt) return null;
  const hasArt = tr.art === 1 || S.set.folderArt;
  if (!hasArt) return null;
  const names = encodeURIComponent((S.set.folderArtNames || '').split(',').map(s => s.trim()).filter(Boolean).join(','));
  return `/art/${tr.id}?s=${size || 0}&f=${S.set.folderArt ? 1 : 0}&n=${names}&v=${tr.mt}`;
}

function splitRegexFor(seps) {
  const toks = (seps || '').split(/\s+/).filter(Boolean);
  if (!toks.length) return null;
  const parts = toks.map(x => {
    const e = x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return /^[a-z]/i.test(x) ? `\\s+${e}\\s+|\\s+${e}(?=\\s)` : `\\s*${e}\\s*`;
  });
  return new RegExp(parts.join('|'), 'i');
}
let _sepCache = {};
function multi(val, kind) {
  if (!val) return [];
  const flag = { artist: 'multiArtist', albumartist: 'multiAlbumArtist', composer: 'multiComposer', genre: 'multiGenre' }[kind];
  const key = { artist: 'sepArtist', albumartist: 'sepAlbumArtist', composer: 'sepComposer', genre: 'sepGenre' }[kind];
  if (!S.set[flag]) return [val];
  const sig = S.set[key];
  if (!_sepCache[kind] || _sepCache[kind].sig !== sig) _sepCache[kind] = { sig, re: splitRegexFor(sig) };
  const re = _sepCache[kind].re;
  if (!re) return [val];
  const out = val.split(re).map(s => s.trim()).filter(Boolean);
  return out.length ? out : [val];
}

const collator = () => new Intl.Collator(LANG, { numeric: !!S.set.alnumSort, sensitivity: 'base' });
let _col = null;
function cmpStr(a, b) { return (_col ||= collator()).compare(a, b); }
function sortKey(s, tag) {
  s = s || '';
  if (S.set.ignoreWordsOn && (!S.set.alnumTags || true)) {
    const words = (S.set.ignoreWords || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
    const low = s.toLowerCase();
    for (const w of words) if (low.startsWith(w + ' ')) { s = s.slice(w.length + 1); break; }
  }
  return s;
}

const SORT_SONGS = {
  title: [t('Title'), (a, b) => cmpStr(sortKey(a.t), sortKey(b.t))],
  album: [t('Album'), (a, b) => cmpStr(sortKey(a.al), sortKey(b.al)) || (a.dn || 0) - (b.dn || 0) || (a.tn || 0) - (b.tn || 0)],
  artist: [t('Artist'), (a, b) => cmpStr(sortKey(a.ar), sortKey(b.ar)) || cmpStr(a.al, b.al) || (a.tn || 0) - (b.tn || 0)],
  albumartist: [t('Album artist'), (a, b) => cmpStr(sortKey(a.aa || a.ar), sortKey(b.aa || b.ar))],
  composer: [t('Composer'), (a, b) => cmpStr(a.c, b.c)],
  genre: [t('Genre'), (a, b) => cmpStr(a.g, b.g)],
  year: [t('Year'), (a, b) => (a.y || 0) - (b.y || 0)],
  duration: [t('Duration'), (a, b) => a.d - b.d],
  added: [t('Date added to library'), (a, b) => a.ad - b.ad],
  modified: [t('Date modified'), (a, b) => a.mt - b.mt],
  played: [t('Date last played'), (a, b) => (S.lastPlayed.get(a.id) || 0) - (S.lastPlayed.get(b.id) || 0)],
  plays: [t('Play count'), (a, b) => playCount(a.id) - playCount(b.id)],
  filename: [t('File name'), (a, b) => cmpStr(baseName(a.p), baseName(b.p))],
  folder: [t('Folder address'), (a, b) => cmpStr(dirName(a.p), dirName(b.p)) || cmpStr(baseName(a.p), baseName(b.p))],
  tracknum: [t('Disc / track number'), (a, b) => (a.dn || 0) - (b.dn || 0) || (a.tn || 0) - (b.tn || 0)],
  size: [t('File size'), (a, b) => a.sz - b.sz],
};
const DESC_DEFAULT = { added: 1, modified: 1, played: 1, plays: 1 };
function sortTracks(list, mode, dir) {
  const f = (SORT_SONGS[mode] || SORT_SONGS.title)[1];
  const d = dir == null ? (DESC_DEFAULT[mode] ? -1 : 1) : dir;
  return list.slice().sort((a, b) => d * f(a, b) || cmpStr(a.t, b.t));
}

function playCount(id) { return S.plays.get(id) || 0; }

/* ---------- loading ---------- */
async function loadLibrary() {
  const r = await api.get('/api/lib');
  S.tracks = r.tracks || [];
  rebuildIndex();
  return r.status;
}

function isExcluded(p) { return (S.set.excluded || []).some(d => isUnder(p, d)); }

function rebuildIndex() {
  _sepCache = {}; _col = null;
  S.byId = new Map();
  for (const tr of S.adhoc.values()) S.byId.set(tr.id, tr);
  const ex = S.set.excluded || [], md = S.set.minDuration || 0, xd = S.set.maxDuration || 0, fn = !!S.set.showFileNames;
  const vis = [];
  for (const tr of S.tracks) {
    S.byId.set(tr.id, tr);
    tr._s = norm(`${tr.t} ${tr.ar || ''} ${tr.al || ''} ${tr.aa || ''} ${tr.c || ''} ${tr.g || ''} ${baseName(tr.p)}`);
    if (fn) { if (tr.t0 == null) tr.t0 = tr.t; tr.t = baseName(tr.p).replace(/\.[^.]+$/, ''); } else if (tr.t0 != null) { tr.t = tr.t0; tr.t0 = null; }
    if (md && tr.d < md) continue;
    if (xd && tr.d > xd) continue;
    if (ex.length && ex.some(d => isUnder(tr.p, d))) continue;
    vis.push(tr);
  }
  Lib.visible = vis;
  // groups
  const mk = () => new Map();
  const albums = mk(), artists = mk(), aas = mk(), genres = mk(), comps = mk();
  const add = (m, name, tr, extra) => {
    const key = norm(name);
    let g = m.get(key);
    if (!g) { g = { key, name, tracks: [], dur: 0, art: tr, ...extra }; m.set(key, g); }
    g.tracks.push(tr); g.dur += tr.d;
    if (!g.art.art && tr.art) g.art = tr;
    return g;
  };
  for (const tr of vis) {
    // album
    let ak = norm(tr.al || '');
    if (S.set.albumMergeAA) ak += '|' + norm(tr.aa || '');
    if (S.set.albumMergeYear) ak += '|' + (tr.y || '');
    if (S.set.albumMergeFolder) ak += '|' + norm(dirName(tr.p));
    let g = albums.get(ak);
    if (!g) { g = { key: ak, name: albumName(tr), tracks: [], dur: 0, art: tr, artist: tr.aa || tr.ar || '', year: tr.y || 0, added: 0 }; albums.set(ak, g); }
    g.tracks.push(tr); g.dur += tr.d; if (!g.art.art && tr.art) g.art = tr; if (tr.ad > g.added) g.added = tr.ad;
    if (!g.year && tr.y) g.year = tr.y;
    const arts = multi(tr.ar, 'artist'); if (!arts.length) arts.push(t('Unknown artist'));
    arts.forEach(n => add(artists, n, tr));
    const aarr = multi(tr.aa || (S.set.useAlbumArtistFallback ? tr.ar : ''), 'albumartist');
    if (!aarr.length) aarr.push(t('Unknown album artist'));
    aarr.forEach(n => add(aas, n, tr));
    const gens = multi(tr.g, 'genre'); if (!gens.length) gens.push(t('Unknown genre'));
    gens.forEach(n => add(genres, n, tr));
    const cs = multi(tr.c, 'composer'); if (!cs.length) cs.push(t('Unknown composer'));
    cs.forEach(n => add(comps, n, tr));
  }
  Lib.albums = [...albums.values()]; Lib.artists = [...artists.values()]; Lib.albumartists = [...aas.values()];
  Lib.genres = [...genres.values()]; Lib.composers = [...comps.values()];
  // folders
  buildFolders(vis);
  Lib.gen++;
  bus.emit('library');
}

function buildFolders(vis) {
  const byDir = new Map();
  for (const tr of vis) { const d = dirName(tr.p); (byDir.get(d) || byDir.set(d, []).get(d)).push(tr); }
  Lib.folderList = [...byDir.entries()].map(([path, tracks]) => ({ path, name: baseName(path) || path, tracks, dur: tracks.reduce((s, x) => s + x.d, 0), art: tracks.find(x => x.art) || tracks[0] }));
  // tree
  const roots = (S.set.folders || []).slice();
  const mkNode = (path, name) => ({ path, name, children: new Map(), tracks: [] });
  const rootNodes = [];
  const sep = p => p.includes('\\') ? '\\' : '/';
  const nodeFor = new Map();
  for (const r of roots) { const n = mkNode(r, baseName(r) || r); n.root = true; nodeFor.set(r.toLowerCase(), n); rootNodes.push(n); }
  const orphans = mkNode('', t('Other locations'));
  for (const [dir, tracks] of byDir) {
    const root = roots.filter(r => isUnder(dir, r)).sort((a, b) => b.length - a.length)[0];
    if (!root) { let n = orphans.children.get(dir); if (!n) orphans.children.set(dir, n = mkNode(dir, dir)); n.tracks.push(...tracks); continue; }
    let node = nodeFor.get(root.toLowerCase());
    const rel = dir.slice(root.length).split(/[\\/]/).filter(Boolean);
    let cur = root;
    for (const part of rel) {
      cur = cur.replace(/[\\/]+$/, '') + sep(root) + part;
      let ch = node.children.get(part.toLowerCase());
      if (!ch) { ch = mkNode(cur, part); node.children.set(part.toLowerCase(), ch); }
      node = ch;
    }
    node.tracks.push(...tracks);
  }
  if (orphans.children.size) rootNodes.push(orphans);
  const tally = n => { n.all = n.tracks.slice(); n.children.forEach(c => { tally(c); n.all.push(...c.all); }); n.dur = n.all.reduce((s, x) => s + x.d, 0); n.art = n.all.find(x => x.art) || n.all[0]; };
  rootNodes.forEach(tally);
  Lib.folderRoots = rootNodes;
}

/* ---------- search ---------- */
function searchLib(q) {
  const toks = norm(q).split(/\s+/).filter(Boolean);
  if (!toks.length) return null;
  const hit = s => toks.every(w => s.includes(w));
  const songs = Lib.visible.filter(tr => hit(tr._s));
  const grp = arr => arr.filter(g => hit(norm(g.name + ' ' + (g.artist || ''))));
  return {
    songs, albums: grp(Lib.albums), artists: grp(Lib.artists), albumartists: grp(Lib.albumartists),
    genres: grp(Lib.genres), composers: grp(Lib.composers),
    folders: Lib.folderList.filter(f => hit(norm(f.path))),
    playlists: S.playlists.filter(p => hit(norm(p.name))),
  };
}

/* ---------- history / stats ---------- */
function rebuildStats() {
  S.plays = new Map(); S.lastPlayed = new Map();
  for (const [id, ts] of S.history) {
    S.plays.set(id, (S.plays.get(id) || 0) + 1);
    if (ts > (S.lastPlayed.get(id) || 0)) S.lastPlayed.set(id, ts);
  }
}
function recordPlay(id) {
  const ts = Math.floor(Date.now() / 1000);
  S.history.push([id, ts]);
  S.plays.set(id, (S.plays.get(id) || 0) + 1); S.lastPlayed.set(id, ts);
  KV.set('history', S.history, 3000);
}
function clearHistory(ids) {
  const set = ids ? new Set(ids) : null;
  S.history = set ? S.history.filter(([id]) => !set.has(id)) : [];
  rebuildStats(); KV.set('history', S.history, 100);
}
const PERIODS = {
  week: [t('Past week'), () => Date.now() / 1000 - 7 * 86400],
  month: [t('Past month'), () => Date.now() / 1000 - 30 * 86400],
  months3: [t('Past 3 months'), () => Date.now() / 1000 - 90 * 86400],
  year12: [t('Past 12 months'), () => Date.now() / 1000 - 365 * 86400],
  thisyear: [t('This year'), () => new Date(new Date().getFullYear(), 0, 1) / 1000],
  years5: [t('Past 5 years'), () => Date.now() / 1000 - 5 * 365 * 86400],
  all: [t('All time'), () => 0],
};
function mostPlayed(period, from, to) {
  const start = from != null ? from : PERIODS[period][1]();
  const counts = new Map();
  for (const [id, ts] of S.history) if (ts >= start && (to == null || ts < to)) counts.set(id, (counts.get(id) || 0) + 1);
  const rows = [];
  for (const [id, c] of counts) { const tr = S.byId.get(id); if (tr) rows.push({ tr, count: c }); }
  rows.sort((a, b) => b.count - a.count || cmpStr(a.tr.t, b.tr.t));
  return rows;
}
function mostPlayedArtists(rows) {
  const m = new Map(); let total = 0;
  for (const { tr, count } of rows) for (const n of (multi(tr.ar, 'artist').length ? multi(tr.ar, 'artist') : [t('Unknown artist')])) { m.set(n, (m.get(n) || 0) + count); }
  total = rows.reduce((s, r) => s + r.count, 0);
  return [...m.entries()].map(([name, count]) => ({ name, count, pct: total ? count / total * 100 : 0 })).sort((a, b) => b.count - a.count);
}

/* ---------- system playlists ---------- */
function systemLists() {
  const v = Lib.visible;
  const now = Date.now() / 1000;
  return [
    { id: 'all', name: t('All songs'), icon: 'music', get: () => sortTracks(v, S.set.sortSongs, (S.set.sortDir || {}).songs) },
    { id: 'fav', name: t('Favorites'), icon: 'heart', get: () => v.filter(x => S.favorites.has(x.id)) },
    { id: 'recent', name: t('Recently added'), icon: 'plus', get: () => v.filter(x => now - x.ad < S.set.recentDays * 86400).sort((a, b) => b.ad - a.ad) },
    { id: 'played', name: t('Recently played'), icon: 'clock', get: () => v.filter(x => S.lastPlayed.has(x.id)).sort((a, b) => S.lastPlayed.get(b.id) - S.lastPlayed.get(a.id)).slice(0, 500) },
    { id: 'most', name: t('Most played'), icon: 'star', get: () => mostPlayed('all').map(r => r.tr).filter(x => !isExcluded(x.p)).slice(0, 500) },
    { id: 'never', name: t('Never played'), icon: 'minus', get: () => v.filter(x => !S.plays.has(x.id)) },
  ];
}
function userPlaylistTracks(pl) { return pl.ids.map(id => S.byId.get(id)).filter(Boolean); }
function sumDur(list) { return list.reduce((s, x) => s + (x.d || 0), 0); }
