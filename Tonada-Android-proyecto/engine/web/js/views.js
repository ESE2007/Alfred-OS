'use strict';
/* Tonada – navigation, library views, song lists, selection, queues and playlists */

const TABS = {
  playlists: { icon: 'playlist', label: () => t('Playlists') },
  queues: { icon: 'queue', label: () => t('Queues') },
  albums: { icon: 'disc', label: () => t('Albums') },
  artists: { icon: 'user', label: () => t('Artists') },
  albumartists: { icon: 'users', label: () => t('Album artists') },
  genres: { icon: 'tag', label: () => t('Genres') },
  composers: { icon: 'composer', label: () => t('Composers') },
  folders: { icon: 'folder', label: () => t('Folders') },
};
const Nav = { tab: 'playlists', stack: [], search: '', cleanup: null, history: [] };

function curView() { return Nav.stack[Nav.stack.length - 1] || null; }
function openTab(tab, keepSearch) {
  if (!keepSearch) Nav.search = '';
  Nav.tab = tab; Nav.stack = []; S.misc.tab = tab; saveMisc(); closeNowPlaying(); renderAll();
}
function pushView(v) { closeNowPlaying(); Nav.stack.push(v); renderAll(); }
function backView() { if (Nav.search) { Nav.search = ''; renderAll(); return; } Nav.stack.pop(); renderAll(); }
function visibleTabs() { return S.set.tabOrder.filter(k => TABS[k] && (k === 'playlists' || !S.set.tabsHidden.includes(k))); }

/* ---------- shell ---------- */
function renderSide() {
  const side = $('#side'); side.replaceChildren();
  side.append(h('div', { class: 'brand' }, h('img', { src: 'icon.png', alt: '' }), h('span', null, 'Tonada')));
  for (const k of visibleTabs()) {
    const tb = TABS[k];
    side.append(h('button', { class: 'nav' + (Nav.tab === k && !Nav.search ? ' on' : ''), onclick: () => openTab(k), title: tb.label() }, ic(tb.icon), h('span', null, tb.label()),
      k === 'queues' ? h('span', { class: 'cnt' }, S.queues.list.length || '') : null));
  }
  side.append(h('div', { class: 'spacer' }));
  side.append(h('div', { class: 'scanbar', id: 'scanbar' }, `${Lib.visible.length} ${t('songs')}`));
  side.append(h('button', { class: 'nav', onclick: () => openMostPlayed(), title: t('Most played') }, ic('star'), h('span', null, t('Most played'))));
  side.append(h('button', { class: 'nav', onclick: () => openMiniPlayer(), title: t('Mini player') }, ic('pip'), h('span', null, t('Mini player'))));
  side.append(h('button', { class: 'nav', onclick: () => openSettings(), title: t('Settings') }, ic('gear'), h('span', null, t('Settings'))));
}

function renderTop(v) {
  const top = $('#top'); top.replaceChildren();
  const showBack = Nav.stack.length || Nav.search;
  if (showBack) top.append(ib('left', t('Back'), backView));
  top.append(h('h1', { class: 'title' }, Nav.search ? t('Search') : v.title));
  top.append(h('div', { class: 'spacer' }));
  const inp = h('input', { type: 'text', placeholder: t('Search by title, album, artist') + '…', value: Nav.search, id: 'gsearch', oninput: debounce(e => { Nav.search = e.target.value; renderContent(); renderTopTitleOnly(); }, 160), onkeydown: e => { if (e.key === 'Escape') { Nav.search = ''; e.target.value = ''; renderAll(); } } });
  top.append(searchBox(inp));
  if (v.topActions && !Nav.search) top.append(...v.topActions());
  top.append(ib('more', t('More'), e => menuAt(e.currentTarget, globalMenu())));
}
function renderTopTitleOnly() { const t1 = $('#top h1.title'); if (t1) t1.textContent = Nav.search ? t('Search') : (curRoot().title); }
function globalMenu() {
  return [
    { icon: 'ul', label: t('Open files…'), run: () => openFilesDialog() },
    { icon: 'folder', label: t('Open folder…'), run: () => openFolderDialog() },
    { icon: 'rot', label: t('Rescan library'), run: () => rescan(true) },
    { sep: true },
    { icon: 'star', label: t('Most played'), run: openMostPlayed },
    { icon: 'sliders', label: t('Equalizer'), run: openEqualizer },
    { icon: 'restore', label: t('Backup / Restore'), run: openBackup },
    { icon: 'trash', label: t('Clean library database'), run: openDbClean },
    { icon: 'info', label: t('Library information'), run: openLibraryInfo },
    { icon: 'x', label: t('Clear search history'), run: clearSearchHistory },
    { sep: true },
    { icon: 'help', label: t('Help and FAQ'), run: openFAQ },
    { icon: 'info', label: t('About'), run: openAbout },
    { icon: 'x', label: t('Exit'), run: () => exitApp() },
  ];
}
async function exitApp() {
  if (S.set.confirmExit && !(await confirmBox(t('Do you want to exit Tonada?'), t('Exit')))) return;
  P.saveProgress(); KV.flushAll(); try { await api.post('/api/quit'); } catch { } window.close();
}

function curRoot() {
  const v = curView(); if (v) return v;
  return ROOTS[Nav.tab]();
}
let _cleanup = null;
function renderContent() {
  if (_cleanup) { try { _cleanup(); } catch { } _cleanup = null; }
  const c = $('#content'); c.replaceChildren();
  if (Nav.search) { _cleanup = buildSearch(c); return; }
  const v = curRoot();
  _cleanup = v.build(c) || null;
}
function renderAll() {
  if (musOn()) { renderTabs(); document.documentElement.classList.toggle('in-search', Nav.tab === 'search' || !!Nav.search); } else renderSide();
  const v = Nav.search ? { title: t('Search') } : curRoot();
  renderTop(v); renderContent();
  const s = $('#gsearch'); if (s && (Nav.search || (musOn() && Nav.tab === 'search'))) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); }
}
bus.on('library', () => { if ($('#content')) { renderAll(); } });
bus.on('queue', () => { const k = $('.nav .cnt'); if (k) { const q = $$('.nav').find(n => n.title === t('Queues')); if (q) { const c = q.querySelector('.cnt'); if (c) c.textContent = S.queues.list.length || ''; } } });

/* ---------- selection + song list ---------- */
function selectionBar(sel, ctx, list) {
  const bar = h('div', { class: 'selbar', hidden: true });
  const upd = () => {
    bar.hidden = sel.size === 0;
    if (!sel.size) return;
    const trs = ctx.tracks.filter(x => sel.has(x.id));
    bar.replaceChildren(h('span', { class: 'cnt' }, `${sel.size} ${t('selected')} · ${fmtLong(sumDur(trs))}`),
      ib('play', t('Play'), () => { P.playTracks(trs, trs[0].id, { name: t('Selection'), key: 'sel:' + uid() }); }),
      ib('shuffle', t('Shuffle and play'), () => { P.playTracks(shuffleArr(trs), null, { name: t('Selection'), key: 'sel:' + uid(), shuffle: false }); }),
      ib('movedn', t('Play next'), () => { P.addToQueue(trs, 'next'); toast(`${trs.length} ${t('songs added after current song')}`); }),
      ib('queue', t('Add to queue'), () => { P.addToQueue(trs, 'end'); toast(`${trs.length} ${t('songs added to current queue')}`); }),
      ib('playlist', t('Add to playlists'), () => addToPlaylists(trs)),
      ib('heart', t('Add to favorites'), () => { trs.forEach(x => S.favorites.add(x.id)); saveFavs(); bus.emit('fav'); toast(`${trs.length} ${t('songs added to favorites')}`); }),
      ib('more', t('More'), e => menuAt(e.currentTarget, songMenu(trs, ctx))),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn sm flat', onclick: e => menuAt(e.currentTarget, selectionMenuItems(sel, ctx)) }, t('Select'), ic('down', 'sm')),
      ib('x', t('Close'), () => { sel.clear(); ctx.changed(); }));
    if (S.set.selAutoClose) [...bar.querySelectorAll('button.ib')].slice(0, 6).forEach(b => b.addEventListener('click', () => setTimeout(() => { sel.clear(); ctx.changed(); }, 0)));
  };
  bar.update = upd; return bar;
}

function songRow(tr, i, ctx) {
  const rv = typeof RV !== 'undefined' && RV.active();   // another device is the player: highlight ITS song
  const cur = rv ? !ctx.isQueue && RV.match(tr) : P.track && P.track.id === tr.id && (!ctx.isQueue || ctx.queue === P.q);
  const row = h('div', { class: 'row' + (ctx.sel.has(tr.id) ? ' sel' : '') + (cur ? ' cur' : ''), draggable: !!ctx.reorder, tabindex: -1 });
  const selecting = ctx.sel.size > 0;
  if (selecting) row.append(h('input', { type: 'checkbox', class: 'chk', checked: ctx.sel.has(tr.id), onclick: e => { e.stopPropagation(); toggleSel(ctx, tr, i, e); }, }));
  if (ctx.showIndex) row.append(h('span', { class: 'meta', style: { minWidth: '30px' } }, tr.tn || i + 1));
  else row.append(thumb(tr, 96));
  const sub = ctx.sub ? ctx.sub(tr) : `${artistName(tr)}${tr.al && !ctx.hideAlbum ? ' · ' + tr.al : ''}`;
  row.append(h('div', { class: 'txt' }, h('div', { class: 't1' }, tr.t), songSubEl(tr, sub, !!ctx.sub)));
  if (cur) row.append(h('span', { class: 'eqbars' + ((rv ? RV.get().playing : P.playing) ? '' : ' paused') }, h('i'), h('i'), h('i')));
  if (ctx.extra) row.append(h('span', { class: 'meta' }, ctx.extra(tr)));
  if (S.favorites.has(tr.id)) row.append(h('span', { style: { color: 'var(--accent)' } }, ic('heartf', 'sm')));
  row.append(h('span', { class: 'meta' }, fmtTime(tr.d)));
  row.append(h('button', { class: 'ib more', onclick: e => { e.stopPropagation(); menuAt(e.currentTarget, songMenu(selTracksFor(ctx, tr), ctx)); } }, ic('more', 'sm')));
  row.addEventListener('click', e => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || ctx.sel.size) { toggleSel(ctx, tr, i, e); return; }
    ctx.play(tr, i);
  });
  row.addEventListener('contextmenu', e => { if (!ctx.sel.has(tr.id)) { ctx.sel.clear(); } ctxMenu(e, songMenu(selTracksFor(ctx, tr), ctx)); });
  if (ctx.reorder) {
    row.addEventListener('dragstart', e => { const ids = ctx.sel.has(tr.id) ? ctx.tracks.filter(x => ctx.sel.has(x.id)).map(x => x.id) : [tr.id]; e.dataTransfer.setData('text/x-tonada', JSON.stringify(ids)); e.dataTransfer.effectAllowed = 'move'; ctx._drag = ids; });
    row.addEventListener('dragover', e => { if (!ctx._drag) return; e.preventDefault(); const r = row.getBoundingClientRect(); const below = e.clientY > r.top + r.height / 2; row.classList.toggle('drop-below', below); row.classList.toggle('drop-above', !below); row._below = below; });
    row.addEventListener('dragleave', () => row.classList.remove('drop-above', 'drop-below'));
    row.addEventListener('drop', e => { e.preventDefault(); row.classList.remove('drop-above', 'drop-below'); if (!ctx._drag) return; const to = i + (row._below ? 1 : 0); const ids = ctx._drag; ctx._drag = null; ctx.reorder(ids, to); });
    row.addEventListener('dragend', () => { ctx._drag = null; });
  }
  return row;
}
function selTracksFor(ctx, tr) { return ctx.sel.has(tr.id) && ctx.sel.size > 1 ? ctx.tracks.filter(x => ctx.sel.has(x.id)) : [tr]; }
function toggleSel(ctx, tr, i, e) {
  if (e.shiftKey && ctx.lastSel != null) {
    const [a, b] = [Math.min(ctx.lastSel, i), Math.max(ctx.lastSel, i)];
    for (let k = a; k <= b; k++) ctx.sel.add(ctx.tracks[k].id);
  } else { ctx.sel.has(tr.id) ? ctx.sel.delete(tr.id) : ctx.sel.add(tr.id); ctx.lastSel = i; }
  ctx.changed();
}

/* Builds a song list inside `host`; returns {el, update(tracks), cleanup} */
function songList(host, tracks, o = {}) {
  const ctx = { tracks, sel: new Set(), name: o.name, key: o.key, isQueue: o.isQueue, queue: o.queue, reorder: null, showIndex: o.showIndex, sub: o.sub, hideAlbum: o.hideAlbum, extra: o.extra, onRemove: o.onRemove, playlist: o.playlist };
  ctx.play = o.play || ((tr) => P.playTracks(ctx.tracks, tr.id, { name: o.name, key: o.key }));
  if (o.onMove) ctx.reorder = o.onMove;
  const list = vlist({ items: tracks, rowH: 58, render: (tr, i) => songRow(tr, i, ctx) });
  const sb = selectionBar(ctx.sel, ctx, list);
  ctx.changed = () => { sb.update(); list.refresh(); };
  const wrap = h('div', { style: { display: 'flex', flexDirection: 'column', position: 'absolute', inset: 0 } }, sb, h('div', { style: { position: 'relative', flex: 1, minHeight: 0 } }, list.el));
  host.append(wrap);
  const off = [bus.on('track', () => list.refresh()), bus.on('state', () => list.refresh()), bus.on('fav', () => list.refresh()), bus.on('rview', () => list.refresh())];
  list.el.addEventListener('dragover', e => { if (!ctx._drag) return; const r = list.el.getBoundingClientRect(); if (e.clientY < r.top + 50) list.el.scrollTop -= 14; else if (e.clientY > r.bottom - 50) list.el.scrollTop += 14; });
  return {
    el: wrap, ctx, list, selbar: sb,
    update(nt) { ctx.tracks = nt; list.set(nt); ctx.sel.forEach(id => { if (!nt.find(x => x.id === id)) ctx.sel.delete(id); }); sb.update(); },
    cleanup() { off.forEach(f => f()); },
  };
}

/* ---------- song context menu ---------- */
function queueSubmenu(trs) {
  const items = S.queues.list.map((q, i) => ({ label: `${i + 1}. ${q.name}`, run: () => { P.addToQueue(trs, 'end', i); toast(`${t('Added to')} ${q.name}`); } }));
  items.push({ sep: true }, { icon: 'plus', label: t('New queue'), run: async () => { const q = P.newQueueWith(trs); toast(`${t('Added to')} ${q.name}`); } });
  return items;
}
function songMenu(trs, ctx = {}) {
  const one = trs.length === 1 ? trs[0] : null;
  const allFav = trs.every(x => S.favorites.has(x.id));
  const items = [
    { icon: 'play', label: t('Play'), run: () => { if (one && ctx.play) ctx.play(one, 0); else P.playTracks(trs, trs[0].id, { name: t('Selection'), key: 'sel:' + uid() }); } },
    { icon: 'movedn', label: t('Play next'), run: () => { P.addToQueue(trs, 'next'); toast(t('Added after current song')); } },
    { icon: 'queue', label: t('Add to current queue'), run: () => { P.addToQueue(trs, 'end'); toast(t('Added to current queue')); } },
    { icon: 'plus', label: t('Add to a queue'), sub: queueSubmenu(trs) },
    { icon: 'playlist', label: t('Add to playlists…'), run: () => addToPlaylists(trs) },
    { icon: allFav ? 'heart' : 'heartf', label: allFav ? t('Remove from favorites') : t('Add to favorites'), run: () => { trs.forEach(x => allFav ? S.favorites.delete(x.id) : S.favorites.add(x.id)); saveFavs(); bus.emit('fav'); } },
  ];
  if (ctx.onRemove) items.push({ icon: 'minus', label: ctx.removeLabel || t('Remove from this list'), run: () => ctx.onRemove(trs) });
  items.push({ sep: true });
  if (one) {
    items.push({ icon: 'disc', label: t('Go to album'), run: () => goToGroup('albums', one) });
    items.push({ icon: 'user', label: t('Go to artist'), run: () => goToGroup('artists', one) });
    items.push({ icon: 'folder', label: t('Go to folder'), run: () => goToFolder(dirName(one.p)) });
    items.push({ icon: 'info', label: t('Song info'), run: () => songInfo(one) });
    items.push({ icon: 'pen', label: t('Edit tags'), run: () => openTagEditor([one]) });
    items.push({ icon: 'lyrics', label: t('Lyrics…'), run: () => { if (P.track && P.track.id === one.id) openNowPlaying('lyrics'); else openLyricsEditor(one); } });
    items.push({ icon: 'cut', label: t('Audio cutter'), run: () => openCutter(one) });
    items.push({ icon: 'speed', label: t('Play speed for this song'), run: () => openSpeedDialog(one) });
    items.push({ icon: 'wave', label: t('Read/Calculate RG'), run: () => openRGTool([one]) });
  } else items.push({ icon: 'pen', label: t('Edit tags'), run: () => openTagEditor(trs) });
  items.push({ icon: 'rot', label: t('Clear playback history'), run: () => { clearHistory(trs.map(x => x.id)); toast(t('Playback history cleared')); bus.emit('fav'); } });
  items.push({ sep: true });
  items.push({ icon: 'ext', label: t('Share') + '…', run: () => openShare(trs) });
  if (one) items.push({ icon: 'ext', label: t('Show in file explorer'), run: () => api.post('/api/reveal', { path: one.p }) });
  items.push({ icon: 'copy', label: t('Copy to a folder…'), run: () => fileOpToFolder('copy', trs) });
  items.push({ icon: 'movedn', label: t('Move to a folder…'), run: () => fileOpToFolder('move', trs) });
  items.push({ icon: 'trash', label: t('Delete permanently…'), danger: true, run: () => deleteFiles(trs) });
  return items;
}
function goToGroup(kind, tr) {
  const list = kind === 'albums' ? Lib.albums : Lib.artists;
  let g;
  if (kind === 'albums') g = list.find(x => x.tracks.includes(tr)); else g = list.find(x => x.tracks.includes(tr));
  if (!g) return;
  Nav.tab = kind; Nav.stack = []; Nav.search = ''; pushView(groupView(kind, g));
}
function goToFolder(dir) {
  Nav.tab = 'folders'; Nav.stack = []; Nav.search = '';
  const f = Lib.folderList.find(x => sameDir(x.path, dir));
  if (S.set.folderMode === 'hier') { Nav.stack.push(folderView(findNode(dir) || null, true)); renderAll(); }
  else if (f) pushView(folderLinearView(f));
}
function findNode(path) {
  let found = null;
  const walk = n => { if (sameDir(n.path, path)) found = n; else n.children.forEach(walk); };
  Lib.folderRoots.forEach(walk); return found;
}

/* ---------- groups (albums, artists, ...) ---------- */
const GROUP_SORTS = {
  albums: { album: [t('Album'), (a, b) => cmpStr(sortKey(a.name), sortKey(b.name))], artist: [t('Album artist'), (a, b) => cmpStr(sortKey(a.artist), sortKey(b.artist)) || cmpStr(a.name, b.name)], year: [t('Year'), (a, b) => (a.year || 0) - (b.year || 0)], added: [t('Date added to library'), (a, b) => a.added - b.added], count: [t('Number of songs'), (a, b) => a.tracks.length - b.tracks.length], duration: [t('Duration'), (a, b) => a.dur - b.dur] },
  generic: { name: [t('Name'), (a, b) => cmpStr(sortKey(a.name), sortKey(b.name))], count: [t('Number of songs'), (a, b) => a.tracks.length - b.tracks.length], duration: [t('Duration'), (a, b) => a.dur - b.dur] },
};
const GROUP_KEYS = { albums: 'sortAlbums', artists: 'sortArtists', albumartists: 'sortAA', genres: 'sortGenres', composers: 'sortComposers', folders: 'sortFolders', songs: 'sortSongs' };
function dirOf(kind) { return (S.set.sortDir || {})[kind]; }
function setDir(kind, d) { S.set.sortDir = { ...(S.set.sortDir || {}), [kind]: d }; saveSettings(); }
function sortedGroups(kind, groups) {
  const set = kind === 'albums' ? GROUP_SORTS.albums : GROUP_SORTS.generic;
  const mode = S.set[GROUP_KEYS[kind]] in set ? S.set[GROUP_KEYS[kind]] : Object.keys(set)[0];
  const d = dirOf(kind) ?? (['added', 'count', 'duration'].includes(mode) ? -1 : 1);
  return groups.slice().sort((a, b) => d * set[mode][1](a, b) || cmpStr(a.name, b.name));
}
function sortButton(kind, onChange, songs) {
  return ib('sort', t('Sort'), e => {
    const set = songs ? Object.fromEntries(Object.entries(SORT_SONGS).map(([k, v]) => [k, [v[0]]])) : (kind === 'albums' ? GROUP_SORTS.albums : GROUP_SORTS.generic);
    const mode = S.set[GROUP_KEYS[kind]], dir = dirOf(kind);
    const items = [{ header: t('Sort by') }, ...Object.entries(set).map(([k, v]) => ({ label: v[0], check: mode === k, run: () => { S.set[GROUP_KEYS[kind]] = k; setDir(kind, undefined); saveSettings(); onChange(); } })), { sep: true },
    { icon: 'up', label: t('Ascending'), check: dir === 1, run: () => { setDir(kind, 1); onChange(); } }, { icon: 'down', label: t('Descending'), check: dir === -1, run: () => { setDir(kind, -1); onChange(); } }];
    menuAt(e.currentTarget, items);
  });
}
function groupActions(trs, name, key) {
  return [
    h('button', { class: 'btn primary', onclick: () => P.playTracks(trs, null, { name, key, shuffle: false }) }, ic('play', 'sm'), t('Play')),
    h('button', { class: 'btn', onclick: () => P.playTracks(shuffleArr(trs), null, { name, key, shuffle: false }) }, ic('shuffle', 'sm'), t('Shuffle')),
    h('button', { class: 'btn', onclick: () => { P.addToQueue(trs, 'end'); toast(t('Added to current queue')); } }, ic('queue', 'sm'), t('Add to queue')),
    h('button', { class: 'btn', onclick: () => addToPlaylists(trs) }, ic('playlist', 'sm'), t('Add to playlists')),
  ];
}
function groupMenu(g, kind) { return songMenu(g.tracks, {}); }

function groupCard(g, kind) {
  const c = h('div', { class: 'card', onclick: () => pushView(groupView(kind, g)), oncontextmenu: e => ctxMenu(e, groupMenuItems(g, kind)) },
    thumb(g.art, 320, '', kind === 'albums' ? 'disc' : 'user'),
    h('div', { class: 'c1' }, g.name), h('div', { class: 'c2' }, kind === 'albums' ? `${g.artist || t('Unknown artist')}${g.year ? ' · ' + g.year : ''}` : `${g.tracks.length} ${t('songs')}`));
  return c;
}
function groupMenuItems(g, kind) {
  const trs = sortTracks(g.tracks, kind === 'albums' ? 'tracknum' : 'album');
  return [
    { icon: 'play', label: t('Play'), run: () => P.playTracks(trs, null, { name: g.name, key: kind + ':' + g.key }) },
    { icon: 'shuffle', label: t('Shuffle and play'), run: () => P.playTracks(shuffleArr(trs), null, { name: g.name, key: kind + ':' + g.key }) },
    { icon: 'movedn', label: t('Play next'), run: () => { P.addToQueue(trs, 'next'); toast(t('Added after current song')); } },
    { icon: 'queue', label: t('Add to current queue'), run: () => { P.addToQueue(trs, 'end'); toast(t('Added to current queue')); } },
    { icon: 'plus', label: t('Add to a queue'), sub: queueSubmenu(trs) },
    { icon: 'playlist', label: t('Add to playlists…'), run: () => addToPlaylists(trs) },
    { sep: true },
    kind === 'albums' ? { icon: 'pen', label: t('Edit tags'), run: () => openTagEditor(trs) } : null,
  ];
}

function groupListRow(g, kind) {
  const albums = kind === 'albums' ? 0 : new Set(g.tracks.map(x => norm(x.al))).size;
  const row = h('div', { class: 'row', onclick: () => pushView(groupView(kind, g)), oncontextmenu: e => ctxMenu(e, groupMenuItems(g, kind)) },
    viewOf(kind) === 'listnt' ? null : thumb(g.art, 96, '', kind === 'albums' ? 'disc' : kind === 'genres' ? 'tag' : 'user'),
    h('div', { class: 'txt' }, h('div', { class: 't1' }, g.name), S.set.groupExtra === false ? null : h('div', { class: 't2' }, kind === 'albums' ? `${g.artist || t('Unknown artist')}${g.year ? ' · ' + g.year : ''} · ${g.tracks.length} ${t('songs')}` : `${albums} ${t('albums')} · ${g.tracks.length} ${t('songs')}`)),
    h('span', { class: 'meta' }, fmtLong(g.dur)), h('button', { class: 'ib more', onclick: e => { e.stopPropagation(); menuAt(e.currentTarget, groupMenuItems(g, kind)); } }, ic('more', 'sm')));
  return row;
}

function groupTab(kind, groups, o = {}) {
  return {
    title: TABS[kind].label(),
    topActions: () => [sortButton(kind, renderContent), ib('shuffle', t('Shuffle and play'), () => shuffleGroups(kind, groups)), ib(viewIcon(kind), t('View mode'), () => { cycleView(kind); renderAll(); })],
    build(c) {
      const gs = sortedGroups(kind, groups());
      if (!gs.length) { c.append(emptyState(t('Nothing here yet'), Lib.visible.length ? '' : t('Add your music folders in Settings › Library'))); return; }
      if (viewOf(kind) === 'grid') {
        const grid = h('div', { class: 'grid' }); const cards = h('div', { class: 'cards', style: { '--cw': S.set.gridSize + 'px' } });
        // lazy-render cards in chunks for large libraries
        let i = 0; const chunk = () => { const end = Math.min(gs.length, i + 120); for (; i < end; i++) cards.append(groupCard(gs[i], kind)); };
        chunk(); grid.append(cards); grid.addEventListener('scroll', () => { if (i < gs.length && grid.scrollTop + grid.clientHeight > grid.scrollHeight - 800) chunk(); }, { passive: true });
        c.append(grid);
      } else {
        const l = vlist({ items: gs, rowH: 64, render: g => groupListRow(g, kind) }); c.append(l.el);
      }
    },
  };
}

function groupView(kind, g) {
  return {
    title: g.name, kind: 'group',
    topActions: () => [sortButton('songs', () => renderContent(), true)],
    build(c) {
      const live = (kind === 'albums' ? Lib.albums : kind === 'artists' ? Lib.artists : kind === 'albumartists' ? Lib.albumartists : kind === 'genres' ? Lib.genres : Lib.composers).find(x => x.key === g.key) || g;
      const mode = kind === 'albums' ? 'tracknum' : S.set.sortSongs;
      const trs = sortTracks(live.tracks, mode, dirOf('songs'));
      const hasAlbums = kind !== 'albums' && new Set(trs.map(x => norm(x.al))).size > 1;
      let tab = 'songs';
      const hero = h('div', { class: 'hero' }, thumb(live.art, 400, '', kind === 'albums' ? 'disc' : 'user'),
        h('div', null, h('h2', null, live.name), h('div', { class: 'sub' }, `${kind === 'albums' ? (live.artist || t('Unknown artist')) + (live.year ? ' · ' + live.year + ' · ' : ' · ') : ''}${trs.length} ${t('songs')} · ${fmtLong(live.dur)}`),
          h('div', { class: 'actions' }, groupActions(trs, live.name, kind + ':' + live.key), ib('more', t('More'), e => menuAt(e.currentTarget, groupMenuItems(live, kind))))));
      const body = h('div', { style: { position: 'relative', flex: 1, minHeight: 0 } });
      const chips = h('div', { class: 'chips' });
      const wrap = h('div', { style: { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' } }, hero, hasAlbums ? chips : null, body);
      c.append(wrap);
      let sl = null;
      const show = () => {
        if (sl) sl.cleanup(); body.replaceChildren();
        chips.replaceChildren(...['songs', 'albums'].map(k => h('span', { class: 'chip' + (tab === k ? ' on' : ''), onclick: () => { tab = k; show(); } }, k === 'songs' ? t('Songs') : t('Albums'))));
        if (tab === 'albums') {
          const albs = new Map(); trs.forEach(x => { const k = norm(x.al); (albs.get(k) || albs.set(k, { key: k, name: albumName(x), tracks: [], dur: 0, art: x, artist: x.aa || x.ar, year: x.y }).get(k)).tracks.push(x); });
          const cards = h('div', { class: 'cards', style: { '--cw': '150px' } }, [...albs.values()].sort((a, b) => (a.year || 0) - (b.year || 0)).map(a => { a.dur = sumDur(a.tracks); return groupCard(a, 'albums'); }));
          body.append(h('div', { class: 'grid' }, cards)); sl = { cleanup() { } };
        } else sl = songList(body, trs, { name: live.name, key: kind + ':' + live.key, showIndex: kind === 'albums', hideAlbum: kind === 'albums' });
      };
      show();
      return () => sl && sl.cleanup();
    },
  };
}

/* ---------- roots ---------- */
const ROOTS = {
  albums: () => groupTab('albums', () => Lib.albums),
  artists: () => groupTab('artists', () => Lib.artists),
  albumartists: () => groupTab('albumartists', () => Lib.albumartists),
  genres: () => groupTab('genres', () => Lib.genres),
  composers: () => groupTab('composers', () => Lib.composers),
  folders: () => foldersRoot(),
  playlists: () => playlistsRoot(),
  queues: () => queuesRoot(),
};

/* ---------- playlists ---------- */
function playlistsRoot() {
  return {
    title: t('Playlists'),
    topActions: () => [h('button', { class: 'btn', onclick: newPlaylistDialog }, ic('plus', 'sm'), t('New playlist')), ib('ul', t('Open playlist file (.m3u)'), importPlaylistDialog)],
    build(c) {
      const grid = h('div', { class: 'grid' });
      const sys = systemLists();
      const card = (name, icon, count, art, onclick, menuItems) => h('div', { class: 'card', onclick, oncontextmenu: menuItems && (e => ctxMenu(e, menuItems)) },
        art ? thumb(art, 320, '', icon) : h('div', { class: 'thumb' }, ic(icon)), h('div', { class: 'c1' }, name), h('div', { class: 'c2' }, `${count} ${t('songs')}`));
      const cards = h('div', { class: 'cards', style: { '--cw': '170px' } });
      for (const l of sys) { const tr = l.get(); cards.append(card(l.name, l.icon, tr.length, tr[0], () => pushView(playlistView({ sys: l })), null)); }
      for (const pl of S.playlists) {
        const tr = userPlaylistTracks(pl);
        cards.append(card(pl.name, 'playlist', tr.length, tr[0], () => pushView(playlistView({ pl })), playlistMenu(pl)));
      }
      grid.append(cards); c.append(grid);
    },
  };
}
function playlistMenu(pl) {
  return [
    { icon: 'play', label: t('Play'), run: () => P.playTracks(userPlaylistTracks(pl), null, { name: pl.name, key: 'pl:' + pl.id }) },
    { icon: 'shuffle', label: t('Shuffle and play'), run: () => P.playTracks(shuffleArr(userPlaylistTracks(pl)), null, { name: pl.name, key: 'pl:' + pl.id }) },
    { icon: 'queue', label: t('Add to current queue'), run: () => { P.addToQueue(userPlaylistTracks(pl), 'end'); toast(t('Added to current queue')); } },
    { icon: 'pen', label: t('Rename playlist'), run: () => renamePlaylist(pl) },
    { icon: 'dl', label: t('Export as .m3u file'), run: () => exportPlaylist(pl.name, userPlaylistTracks(pl)) },
    { sep: true },
    { icon: 'trash', label: t('Remove playlist'), danger: true, run: () => removePlaylist(pl) },
  ];
}
async function newPlaylistDialog(tracks) {
  const name = await promptBox(t('New playlist'), '', t('Name of playlist'));
  if (!name) return null;
  if (S.playlists.some(p => norm(p.name) === norm(name))) { toast(t('Already a playlist with same name!'), true); return null; }
  const pl = { id: uid(), name, ids: (tracks || []).map(x => x.id), created: Date.now() };
  S.playlists.push(pl); savePlaylists(); toast(t('Playlist created successfully')); bus.emit('playlists'); if (Nav.tab === 'playlists' && !Nav.stack.length) renderContent();
  return pl;
}
async function renamePlaylist(pl) {
  const n = await promptBox(t('Rename playlist'), pl.name, t('Name of playlist'));
  if (!n) return; if (S.playlists.some(p => p !== pl && norm(p.name) === norm(n))) { toast(t('Already a playlist with same name!'), true); return; }
  pl.name = n; savePlaylists(); renderAll();
}
async function removePlaylist(pl) {
  if (!(await confirmBox(t('Do you want to remove this playlist?'), t('Remove'), true))) return;
  S.playlists = S.playlists.filter(p => p !== pl); savePlaylists();
  if (Nav.stack.length) Nav.stack.pop(); renderAll();
}
async function importPlaylistDialog() {
  const p = await filePicker({ mode: 'file', title: t('Select a \'.m3u\' file'), exts: 'm3u,m3u8,pls', start: S.caps.music });
  if (!p) return;
  try {
    const r = await api.get('/api/m3u?path=' + encodeURIComponent(p));
    r.tracks.forEach(x => { if (!S.byId.has(x.id)) { S.adhoc.set(x.id, x); S.byId.set(x.id, x); } });
    if (!r.tracks.length) { toast(t('Error reading playlist file'), true); return; }
    const choice = await chooseBox(t('Select the type of external playlist you want to open'), [{ value: 'save', label: t('Save as a new playlist') }, { value: 'play', label: t('Play now') }]);
    if (choice === 'play') P.playTracks(r.tracks, null, { name: r.name, key: 'm3u:' + p });
    else if (choice === 'save') { let name = r.name, n = 2; while (S.playlists.some(x => norm(x.name) === norm(name))) name = `${r.name} (${n++})`; S.playlists.push({ id: uid(), name, ids: r.tracks.map(x => x.id), created: Date.now() }); savePlaylists(); toast(t('Playlist created successfully')); renderAll(); }
  } catch (e) { toast(e.message, true); }
}
async function exportPlaylist(name, tracks) {
  const p = await filePicker({ mode: 'save', title: t('Export playlist'), start: S.caps.music, defaultName: name + '.m3u' });
  if (!p) return;
  try { await api.post('/api/m3u/export', { path: p, ids: tracks.map(x => x.id), relative: true }); toast(t('Playlist exported successfully')); } catch (e) { toast(e.message, true); }
}

function playlistView(o) {
  const pl = o.pl, sys = o.sys;
  const name = pl ? pl.name : sys.name;
  return {
    title: name, kind: 'playlist',
    topActions: () => [...(pl ? [ib('pen', t('Edit playlist'), () => renamePlaylist(pl))] : []), sortButton('songs', renderContent, true)],
    build(c) {
      let trs = pl ? userPlaylistTracks(pl) : sys.get();
      const manual = !!pl && (S.set.sortPlaylists === 'manual');
      if (pl && !manual) trs = sortTracks(trs, S.set.sortSongs, dirOf('songs'));
      const hero = h('div', { class: 'hero' }, trs[0] ? thumb(trs[0], 400) : h('div', { class: 'thumb' }, ic(pl ? 'playlist' : sys.icon)),
        h('div', null, h('h2', null, name), h('div', { class: 'sub' }, `${trs.length} ${t('songs')} · ${fmtLong(sumDur(trs))}`),
          h('div', { class: 'actions' }, groupActions(trs, name, 'pl:' + (pl ? pl.id : sys.id)), ib('more', t('More'), e => menuAt(e.currentTarget, pl ? playlistMenu(pl) : [{ icon: 'dl', label: t('Export as .m3u file'), run: () => exportPlaylist(name, trs) }, ...(sys.id === 'played' || sys.id === 'most' ? [{ icon: 'trash', label: t('Clear playback history'), danger: true, run: async () => { if (await confirmBox(t('Clear playback history'), t('Clear'), true)) { clearHistory(); renderAll(); } } }] : [])])))));
      const body = h('div', { style: { position: 'relative', flex: 1, minHeight: 0 } });
      c.append(h('div', { style: { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' } }, hero, body));
      if (!trs.length) { body.append(emptyState(t('This list is empty'))); return; }
      const sl = songList(body, trs, {
        name, key: 'pl:' + (pl ? pl.id : sys.id),
        onMove: pl && manual ? (ids, to) => { const set = new Set(ids), moving = pl.ids.filter(i => set.has(i)); const rest = pl.ids.filter(i => !set.has(i)); const before = pl.ids.slice(0, to).filter(i => !set.has(i)).length; rest.splice(before, 0, ...moving); pl.ids = rest; savePlaylists(); sl.update(userPlaylistTracks(pl)); } : null,
        onRemove: pl ? (rm) => { const set = new Set(rm.map(x => x.id)); pl.ids = pl.ids.filter(i => !set.has(i)); savePlaylists(); sl.update(userPlaylistTracks(pl)); } : (sys.id === 'fav' ? (rm) => { rm.forEach(x => S.favorites.delete(x.id)); saveFavs(); sl.update(sys.get()); } : null),
        removeLabel: pl ? t('Remove from this playlist') : t('Remove from favorites'),
        extra: sys && sys.id === 'most' ? tr => '×' + playCount(tr.id) : null,
      });
      return () => sl.cleanup();
    },
  };
}

/* add-to-playlists dialog */
function addToPlaylists(trs) {
  const checks = new Map();
  const list = h('div');
  const draw = () => {
    list.replaceChildren(...S.playlists.map(pl => {
      const have = trs.filter(x => pl.ids.includes(x.id)).length;
      const state = have === 0 ? false : have === trs.length ? true : 'mixed';
      if (!checks.has(pl.id)) checks.set(pl.id, state);
      const cb = h('input', { type: 'checkbox', checked: checks.get(pl.id) === true, indeterminate: checks.get(pl.id) === 'mixed', onchange: e => checks.set(pl.id, e.target.checked) });
      return h('label', { class: 'mi', style: { display: 'flex', gap: '12px', alignItems: 'center', padding: '9px 6px', cursor: 'pointer', borderBottom: '1px solid var(--line)' } }, cb, h('span', { style: { flex: 1 } }, pl.name), h('small', { style: { color: 'var(--fg3)' } }, `${pl.ids.length}`));
    }));
    if (!S.playlists.length) list.append(h('p', { style: { color: 'var(--fg3)', padding: '10px 0' } }, t('You have no playlists yet.')));
  };
  draw();
  dialog({
    title: t('Add to playlists'), body: list, buttons: [
      { left: h('button', { class: 'btn sm', onclick: async () => { const pl = await newPlaylistDialog([]); if (pl) { checks.set(pl.id, true); draw(); } } }, ic('plus', 'sm'), t('New playlist')) },
      { label: t('Cancel') },
      { label: t('Apply'), primary: true, run: () => { let added = 0; for (const pl of S.playlists) { const c = checks.get(pl.id); if (c === 'mixed') continue; if (c) { for (const x of trs) if (!pl.ids.includes(x.id)) { pl.ids.push(x.id); added++; } } else if (c === false) { const set = new Set(trs.map(x => x.id)); pl.ids = pl.ids.filter(i => !set.has(i)); } } savePlaylists(); toast(t('Playlists updated')); if (Nav.tab === 'playlists') renderContent(); } },
    ]
  });
}

/* ---------- folders ---------- */
function foldersRoot() {
  if (S.set.folderMode === 'hier') {
    // phone: with a single music folder (e.g. "Music") open it directly and show what is inside, not the folder itself
    if (IS_PHONE && Lib.folderRoots.length === 1 && S.set.folders && S.set.folders.length === 1) return folderView(Lib.folderRoots[0], false, true);
    return folderView(null, false);
  }
  return {
    title: t('Folders'), topActions: () => [sortButton('folders', renderContent)],
    build(c) {
      if (!Lib.folderList.length) { c.append(emptyState(t('Nothing here yet'))); return; }
      const fl = sortedGroups('folders', Lib.folderList.map(f => ({ ...f, key: f.path, name: f.name, art: f.art || f.tracks[0] })));
      const l = vlist({ items: fl, rowH: 62, render: f => folderRow({ name: f.name, sub: f.path, count: f.tracks.length, dur: f.dur, art: f.art, onclick: () => pushView(folderLinearView(f)), menu: folderMenu(f.path, f.tracks) }) });
      c.append(l.el);
    },
  };
}
function folderRow(o) {
  return h('div', { class: 'row', onclick: o.onclick, oncontextmenu: e => ctxMenu(e, o.menu) },
    h('div', { class: 'thumb', style: { color: 'var(--accent)' } }, ic('folder')),
    h('div', { class: 'txt' }, h('div', { class: 't1' }, o.name), h('div', { class: 't2' }, `${o.count} ${t('songs')}${o.sub ? ' · ' + o.sub : ''}`)),
    h('span', { class: 'meta' }, fmtLong(o.dur)), h('button', { class: 'ib more', onclick: e => { e.stopPropagation(); menuAt(e.currentTarget, o.menu); } }, ic('more', 'sm')));
}
function folderMenu(path, trs) {
  const sorted = () => sortTracks(trs, 'folder');
  return [
    { icon: 'play', label: t('Play'), run: () => P.playTracks(sorted(), null, { name: baseName(path) || path, key: 'folder:' + path }) },
    { icon: 'shuffle', label: t('Shuffle and play'), run: () => P.playTracks(shuffleArr(trs), null, { name: baseName(path) || path, key: 'folder:' + path }) },
    { icon: 'queue', label: t('Add to current queue'), run: () => { P.addToQueue(sorted(), 'end'); toast(t('Added to current queue')); } },
    { icon: 'playlist', label: t('Add to playlists…'), run: () => addToPlaylists(trs) },
    { sep: true },
    { icon: 'folderplus', label: t('New folder…'), run: async () => { const n = await promptBox(t('New folder'), '', t('Folder name')); if (n) { try { await api.post('/api/fsop', { op: 'mkdir', dest: path, name: n }); toast(t('Done')); } catch (e) { toast(e.message, true); } } } },
    { icon: 'pen', label: t('Rename this folder…'), run: async () => { const n = await promptBox(t('Rename this folder'), baseName(path)); if (n) { try { await api.post('/api/fsop', { op: 'rename', paths: [path], name: n }); toast(t('Folder renamed successfully')); rescan(true); } catch (e) { toast(e.message, true); } } } },
    { icon: 'ext', label: t('Show in file explorer'), run: () => api.post('/api/reveal', { path }) },
    { icon: 'folder', label: t('Set as main music folder'), run: () => { setSetting('mainFolder', path); toast(t('Done')); } },
    { icon: 'x', label: t('Exclude this folder from scanning'), run: async () => { if (await confirmBox(t('Songs in this folder will not be scanned.'), t('Exclude'))) { setSetting('excluded', [...(S.set.excluded || []), path]); rebuildIndex(); } } },
  ];
}

/* ---------- sorting inside folders (own settings: does not touch "All songs") ---------- */
const SUBFOLDER_SORTS = {
  name: [t('Name'), (a, b) => cmpStr(sortKey(a.name), sortKey(b.name))],
  count: [t('Number of songs'), (a, b) => a.all.length - b.all.length],
  duration: [t('Duration'), (a, b) => a.dur - b.dur],
  added: [t('Date added to library'), (a, b) => folderAdded(a) - folderAdded(b)],
  modified: [t('Date modified'), (a, b) => folderMod(a) - folderMod(b)],
};
function folderAdded(n) { let m = 0; for (const x of n.all) if (x.ad > m) m = x.ad; return m; }
function folderMod(n) { let m = 0; for (const x of n.all) if (x.mt > m) m = x.mt; return m; }
function sortSubfolders(list) {
  const mode = S.set.sortSubfolders in SUBFOLDER_SORTS ? S.set.sortSubfolders : 'name';
  const d = dirOf('subfolders') ?? (['added', 'modified', 'count', 'duration'].includes(mode) ? -1 : 1);
  return list.slice().sort((a, b) => d * SUBFOLDER_SORTS[mode][1](a, b) || cmpStr(a.name, b.name));
}
function folderSongsSorted(trs) {
  const mode = S.set.sortFolderSongs in SORT_SONGS ? S.set.sortFolderSongs : 'filename';
  return sortTracks(trs, mode, dirOf('foldersongs'));
}
function folderSortButton(onChange, withSubfolders) {
  return ib('sort', t('Sort'), e => {
    const mode = S.set.sortFolderSongs in SORT_SONGS ? S.set.sortFolderSongs : 'filename', dir = dirOf('foldersongs');
    const effDir = dir ?? (DESC_DEFAULT[mode] ? -1 : 1);
    const songsSub = [
      ...Object.entries(SORT_SONGS).map(([k, v]) => ({ label: v[0], check: mode === k, run: () => { S.set.sortFolderSongs = k; setDir('foldersongs', undefined); onChange(); } })),
      { sep: true },
      { icon: 'up', label: t('Ascending'), check: effDir === 1, run: () => { setDir('foldersongs', 1); onChange(); } },
      { icon: 'down', label: t('Descending'), check: effDir === -1, run: () => { setDir('foldersongs', -1); onChange(); } }];
    const items = [{ icon: 'music', label: t('Sort songs by') + ': ' + SORT_SONGS[mode][0], sub: songsSub }];
    if (withSubfolders) {
      const sm = S.set.sortSubfolders in SUBFOLDER_SORTS ? S.set.sortSubfolders : 'name';
      const sd = dirOf('subfolders') ?? (sm === 'name' ? 1 : -1);
      items.push({ icon: 'folder', label: t('Sort folders by') + ': ' + SUBFOLDER_SORTS[sm][0], sub: [
        ...Object.entries(SUBFOLDER_SORTS).map(([k, v]) => ({ label: v[0], check: sm === k, run: () => { S.set.sortSubfolders = k; setDir('subfolders', undefined); onChange(); } })),
        { sep: true },
        { icon: 'up', label: t('Ascending'), check: sd === 1, run: () => { setDir('subfolders', 1); onChange(); } },
        { icon: 'down', label: t('Descending'), check: sd === -1, run: () => { setDir('subfolders', -1); onChange(); } }] },
        { sep: true }, { label: t('Folders before songs'), check: S.set.foldersFirst !== false, run: () => { S.set.foldersFirst = S.set.foldersFirst === false; saveSettings(); onChange(); } });
    }
    menuAt(e.currentTarget, items);
  });
}
function folderLinearView(f) {
  return {
    title: f.name, topActions: () => [folderSortButton(renderContent, false)],
    build(c) {
      const trs = folderSongsSorted(f.tracks);
      const body = h('div', { style: { position: 'relative', flex: 1, minHeight: 0 } });
      const hero = h('div', { class: 'hero' }, h('div', { class: 'thumb', style: { color: 'var(--accent)' } }, ic('folder')), h('div', null, h('h2', null, f.name), h('div', { class: 'sub' }, `${f.path} · ${trs.length} ${t('songs')}`), h('div', { class: 'actions' }, groupActions(trs, f.name, 'folder:' + f.path), ib('more', t('More'), e => menuAt(e.currentTarget, folderMenu(f.path, trs))))));
      c.append(h('div', { style: { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' } }, hero, body));
      const sl = songList(body, trs, { name: f.name, key: 'folder:' + f.path, hideAlbum: false });
      return () => sl.cleanup();
    },
  };
}
function folderView(node, isStacked, asRoot) {
  const nodes = node ? [node] : null;
  return {
    title: node && !asRoot ? node.name : t('Folders'), kind: 'folder',
    topActions: () => [folderSortButton(renderContent, true), ib('folderplus', t('Add folder'), () => addScanFolder())],
    build(c) {
      const n = node ? (findNode(node.path) || node) : null;
      const subs = n ? [...n.children.values()] : Lib.folderRoots;
      const fold = sortSubfolders([...subs]).map(x => ({ folder: x })), songs = n ? folderSongsSorted(n.tracks).map(x => ({ tr: x })) : [];
      const items = S.set.foldersFirst === false ? [...songs, ...fold] : [...fold, ...songs];
      if (!items.length) { c.append(emptyState(t('Nothing here yet'), t('Add your music folders in Settings › Library'))); return; }
      const trsOnly = items.filter(x => x.tr).map(x => x.tr);
      const ctx = { tracks: trsOnly, sel: new Set(), name: n ? n.name : '', key: 'folder:' + (n ? n.path : ''), play: tr => P.playTracks(trsOnly, tr.id, { name: n ? n.name : t('Folders'), key: 'folder:' + (n ? n.path : '') }) };
      const hero = n ? h('div', { style: { padding: '0 18px 8px' }, class: 'actions' }, groupActions(n.all, n.name, 'folderall:' + n.path), h('small', { style: { color: 'var(--fg3)' } }, `${n.all.length} ${t('songs')} ${t('in this folder and subfolders')} · ${fmtLong(n.dur)}`), ib('more', t('More'), e => menuAt(e.currentTarget, folderMenu(n.path, n.all)))) : null;
      let list;
      const sb = selectionBar(ctx.sel, ctx);
      ctx.changed = () => { sb.update(); list.refresh(); };
      list = vlist({ items, rowH: 58, render: (it, i) => it.folder ? folderRow({ name: it.folder.name, sub: '', count: it.folder.all.length, dur: it.folder.dur, art: it.folder.art, onclick: () => { Nav.stack.push(folderView(it.folder, true)); renderAll(); }, menu: folderMenu(it.folder.path, it.folder.all) }) : songRow(it.tr, trsOnly.indexOf(it.tr), ctx) });
      c.append(h('div', { style: { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' } }, hero, sb, h('div', { style: { position: 'relative', flex: 1, minHeight: 0 } }, list.el)));
      const off = [bus.on('track', () => list.refresh()), bus.on('state', () => list.refresh()), bus.on('rview', () => list.refresh())];
      return () => off.forEach(f => f());
    },
  };
}

/* ---------- queues ---------- */
function queuesRoot() {
  return {
    title: t('Queues'),
    topActions: () => [h('button', { class: 'btn', onclick: () => { const q = P.newQueueWith([], t('New Queue')); S.queues.cur = S.queues.list.indexOf(q); renderAll(); } }, ic('plus', 'sm'), t('New queue'))],
    build(c) {
      P.ensureQueue();
      const wrap = h('div', { style: { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' } });
      const chips = h('div', { class: 'chips', style: { paddingTop: '2px' } }), head = h('div', { class: 'actions', style: { padding: '0 18px 8px' } }), body = h('div', { style: { position: 'relative', flex: 1, minHeight: 0 } });
      wrap.append(chips, head, body); c.append(wrap);
      let sl = null;
      const draw = () => {
        const q = P.q; if (!q) return;
        chips.replaceChildren(...S.queues.list.map((x, i) => h('span', { class: 'chip' + (i === S.queues.cur ? ' on' : ''), onclick: () => { S.queues.cur = i; draw(); P.selectQueue(i, false).then(() => { }); }, oncontextmenu: e => ctxMenu(e, queueMenu(i)) }, `${i + 1}. ${x.name} (${x.ids.length})`)));
        const trs = queueTracks(q);
        head.replaceChildren(
          h('span', { style: { color: 'var(--fg2)' } }, `${trs.length} ${t('songs')} · ${fmtLong(sumDur(trs))}`), h('span', { class: 'spacer' }),
          h('button', { class: 'btn sm', onclick: () => { if (trs.length) { const i = Math.max(0, orderOf(q).indexOf(q.curId)); P.jumpTo(orderOf(q)[i] || trs[0].id); } } }, ic('play', 'sm'), t('Resume this queue')),
          h('button', { class: 'btn sm', title: t('Scroll to current song'), onclick: scrollCur }, ic('disc', 'sm'), t('Locate')),
          ib('more', t('More'), e => menuAt(e.currentTarget, queueMenu(S.queues.cur))));
        if (sl) sl.cleanup(); body.replaceChildren();
        if (!trs.length) { body.append(emptyState(t('This queue is empty'), t('Play a song from any list to fill a queue'))); sl = null; return; }
        const ord = orderOf(q).map(id => S.byId.get(id)).filter(Boolean);
        sl = songList(body, ord, {
          name: q.name, isQueue: true, queue: q, play: tr => P.jumpTo(tr.id, q),
          onMove: (ids, to) => P.moveInQueue(ids, to, q),
          onRemove: rm => P.removeFromQueue(rm.map(x => x.id), q), removeLabel: t('Remove from this queue'),
        });
        setTimeout(scrollCur, 30);
      };
      const scrollCur = () => { if (!sl) return; const q = P.q; const i = sl.ctx.tracks.findIndex(x => x.id === q.curId); if (i >= 0) sl.list.scrollTo(i); };
      draw();
      const off = [bus.on('queue', () => { if ($('#content') && Nav.tab === 'queues' && !curView() && !Nav.search) { const keep = sl && sl.list.el.scrollTop; draw(); if (keep) sl && (sl.list.el.scrollTop = keep); } })];
      return () => { off.forEach(f => f()); sl && sl.cleanup(); };
    },
  };
}
function queueMenu(i) {
  const q = S.queues.list[i];
  return [
    { icon: 'play', label: t('Resume this queue'), run: () => P.selectQueue(i, true) },
    { icon: 'pen', label: t('Rename queue'), run: async () => { const n = await promptBox(t('Rename queue'), q.name); if (!n) return; if (S.queues.list.some((x, j) => j !== i && norm(x.name) === norm(n))) { toast(t('Queue name must be unique'), true); return; } q.name = n; saveQueues(); bus.emit('queue'); } },
    { icon: 'shuffle', label: t('Shuffle this queue now'), run: () => { q.ids = shuffleArr(q.ids); q.shuf = null; bus.emit('queue'); saveQueues(); } },
    { icon: 'sort', label: t('Sort songs in this queue'), sub: Object.entries(SORT_SONGS).map(([k, v]) => ({ label: v[0], run: () => { const trs = sortTracks(queueTracks(q), k); q.ids = trs.map(x => x.id); q.shuf = null; bus.emit('queue'); saveQueues(); } })) },
    { icon: 'playlist', label: t('Save as playlist'), run: async () => { const pl = await newPlaylistDialog(queueTracks(q)); } },
    { icon: 'dl', label: t('Export as .m3u file'), run: () => exportPlaylist(q.name, queueTracks(q)) },
    { icon: 'stopn', label: t('Stop after this song'), run: () => P.stopAfterThis() },
    { sep: true },
    { icon: 'clear', label: t('Clear this queue'), run: async () => { q.ids = []; q.shuf = null; q.curId = null; if (i === S.queues.cur) P.stopAndClear(); bus.emit('queue'); saveQueues(); } },
    { icon: 'trash', label: t('Remove selected queue'), danger: true, run: async () => { if (!S.set.confirmRemoveQueue || await confirmBox(t('Are you sure you want to remove this queue?'), t('Remove'), true)) P.removeQueue(i); } },
    S.queues.list.length > 1 ? { icon: 'x', label: t('Remove all other queues'), danger: true, run: async () => { if (await confirmBox(t('Remove all other queues'), t('Remove'), true)) { S.queues.list = [q]; S.queues.cur = 0; bus.emit('queue'); saveQueues(); } } } : null,
  ];
}

/* ---------- search ---------- */
function buildSearch(c) {
  const r = searchLib(Nav.search);
  if (!r) { c.append(emptyState(t('Type to search'))); return; }
  let filter = S.misc.searchFilter || 'all';
  const wrap = h('div', { style: { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' } });
  const chips = h('div', { class: 'chips' }), body = h('div', { style: { position: 'relative', flex: 1, minHeight: 0 } });
  wrap.append(chips, body); c.append(wrap);
  const kinds = [['all', t('All')], ['songs', t('Songs')], ['albums', t('Albums')], ['artists', t('Artists')], ['albumartists', t('Album artists')], ['genres', t('Genres')], ['composers', t('Composers')], ['folders', t('Folders')], ['playlists', t('Playlists')]];
  let sl = null;
  const draw = () => {
    chips.replaceChildren(...kinds.map(([k, l]) => h('span', { class: 'chip' + (filter === k ? ' on' : ''), onclick: () => { filter = k; draw(); } }, k === 'all' ? l : `${l} (${r[k].length})`)));
    if (sl) sl.cleanup(); sl = null; body.replaceChildren();
    const total = r.songs.length + r.albums.length + r.artists.length + r.genres.length + r.composers.length + r.albumartists.length + r.folders.length + r.playlists.length;
    if (!total) { body.append(emptyState(t('No results'))); return; }
    if (filter === 'songs') { sl = songList(body, sortTracks(r.songs, 'title'), { name: t('Search results'), key: 'search:' + Nav.search }); return; }
    const pane = h('div', { class: 'pane', style: { padding: 0 } }); body.append(pane);
    const section = (title, rows) => { if (!rows.length) return; pane.append(h('div', { class: 'sectionh' }, title)); rows.forEach(x => pane.append(x)); };
    const lim = filter === 'all' ? 6 : 9999;
    const rowH = el => { el.style.position = 'relative'; el.style.height = '58px'; return el; };
    if (filter === 'all' || filter === 'songs') {
      const trs = r.songs.slice(0, lim); const ctx = { tracks: r.songs, sel: new Set(), play: tr => P.playTracks(r.songs, tr.id, { name: t('Search results'), key: 'search:' + Nav.search }), changed: () => draw() };
      section(t('Songs'), trs.map((x, i) => rowH(songRow(x, i, ctx))));
      if (r.songs.length > lim) pane.append(h('div', { style: { padding: '4px 18px' } }, h('button', { class: 'btn sm', onclick: () => { filter = 'songs'; draw(); } }, `${t('Show all')} (${r.songs.length})`)));
    }
    for (const [k, label] of [['albums', t('Albums')], ['artists', t('Artists')], ['albumartists', t('Album artists')], ['genres', t('Genres')], ['composers', t('Composers')]]) {
      if (filter === 'all' || filter === k) section(label, r[k].slice(0, lim).map(g => rowH(groupListRow(g, k))));
    }
    if (filter === 'all' || filter === 'folders') section(t('Folders'), r.folders.slice(0, lim).map(f => rowH(folderRow({ name: f.name, sub: f.path, count: f.tracks.length, dur: f.dur, onclick: () => { Nav.search = ''; goToFolder(f.path); }, menu: folderMenu(f.path, f.tracks) }))));
    if (filter === 'all' || filter === 'playlists') section(t('Playlists'), r.playlists.slice(0, lim).map(pl => rowH(h('div', { class: 'row', onclick: () => { Nav.search = ''; Nav.tab = 'playlists'; pushView(playlistView({ pl })); } }, h('div', { class: 'thumb' }, ic('playlist')), h('div', { class: 'txt' }, h('div', { class: 't1' }, pl.name), h('div', { class: 't2' }, `${pl.ids.length} ${t('songs')}`))))));
  };
  draw();
  return () => sl && sl.cleanup();
}
