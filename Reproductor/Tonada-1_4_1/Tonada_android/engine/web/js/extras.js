'use strict';
/* Tonada – extra features: share, library info, long-audio position memory, selection tools,
   search history/voice, notifications, UI preferences, selective restore, ReplayGain on any file */

/* ---------- share ---------- */
function captionFor(tr) { const tag = s => '#' + (s || '').replace(/[^\p{L}\p{N}]+/gu, ''); return `Listening ${tag(tr.t)} by ${tag(artistName(tr))} in #tonada.`; }
async function copyText(s) { try { await navigator.clipboard.writeText(s); toast(t('Copied to clipboard.')); } catch { toast(t('Error'), true); } }
function openShare(trs) {
  if (!trs.length) return;
  const one = trs.length === 1 ? trs[0] : null;
  const rows = [
    one && { icon: 'image', label: t('Share image of this song'), run: () => shareImage(one) },
    one && { icon: 'copy', label: t('Copy caption'), run: () => copyText(captionFor(one)) },
    { icon: 'copy', label: t('Copy song list (Artist – Title)'), run: () => copyText(trs.map(x => `${artistName(x)} – ${x.t}`).join('\n')) },
    { icon: 'copy', label: t('Copy file paths'), run: () => copyText(trs.map(x => x.p).join('\n')) },
    { icon: 'folder', label: t('Copy files to a folder…'), run: () => fileOpToFolder('copy', trs) },
    one && { icon: 'ext', label: t('Show in file explorer'), run: () => api.post('/api/reveal', { path: one.p }) },
  ].filter(Boolean);
  const d = dialog({ title: `${t('Share')} · ${one ? one.t : trs.length + ' ' + t('songs')}`, body: h('div', null, rows.map(r => h('div', { class: 'mi', style: { display: 'flex', gap: '12px', padding: '11px 12px', borderRadius: '8px', cursor: 'pointer', alignItems: 'center' }, onclick: () => { d.close(); r.run(); } }, ic(r.icon, 'sm'), h('span', null, r.label)))), buttons: [{ label: t('Close'), primary: true }] });
}
async function shareImage(tr) {
  const W = 1080, H = 1350, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#6c7bff';
  const gr = g.createLinearGradient(0, 0, W, H); gr.addColorStop(0, '#12151d'); gr.addColorStop(1, accent);
  g.fillStyle = gr; g.fillRect(0, 0, W, H);
  const url = artUrl(tr, 800);
  const img = url ? await new Promise(r => { const i = new Image(); i.onload = () => r(i); i.onerror = () => r(null); i.src = url; }) : null;
  const S0 = 840, X = (W - S0) / 2, Y = 110;
  g.save(); g.beginPath(); g.roundRect(X, Y, S0, S0, 36); g.clip();
  if (img) { const s = Math.max(S0 / img.width, S0 / img.height); g.drawImage(img, X + (S0 - img.width * s) / 2, Y + (S0 - img.height * s) / 2, img.width * s, img.height * s); }
  else { g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(X, Y, S0, S0); g.fillStyle = 'rgba(255,255,255,.55)'; g.font = '300px sans-serif'; g.textAlign = 'center'; g.fillText('♪', W / 2, Y + S0 / 2 + 100); }
  g.restore();
  const fit = (s, font, max) => { g.font = font; if (g.measureText(s).width <= max) return s; while (s.length > 1 && g.measureText(s + '…').width > max) s = s.slice(0, -1); return s + '…'; };
  g.textAlign = 'center'; g.fillStyle = '#fff';
  g.fillText(fit(tr.t, '700 60px sans-serif', 940), W / 2, Y + S0 + 100);
  g.fillStyle = 'rgba(255,255,255,.85)'; g.fillText(fit(artistName(tr), '400 42px sans-serif', 940), W / 2, Y + S0 + 165);
  if (tr.al) { g.fillStyle = 'rgba(255,255,255,.6)'; g.fillText(fit(tr.al, '400 34px sans-serif', 940), W / 2, Y + S0 + 220); }
  g.fillStyle = 'rgba(255,255,255,.7)'; g.font = '600 32px sans-serif'; g.fillText('Tonada', W / 2, H - 50);
  const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
  const name = `Tonada - ${tr.t}`.replace(/[\\/:*?"<>|]+/g, '_') + '.png';
  const p = await filePicker({ mode: 'save', title: t('Save as'), start: S.caps.pictures || S.caps.documents, defaultName: name });
  if (!p) return;
  try { const r = await api.req('POST', '/api/save?path=' + encodeURIComponent(p), await blob.arrayBuffer(), true); toast(`${t('Saved')}: ${baseName(r.path)}`); copyText(captionFor(tr)); } catch (e) { toast(e.message, true); }
}

/* ---------- library info / excluded or missing ---------- */
function excludeReason(tr) {
  const ex = (S.set.excluded || []).find(d => isUnder(tr.p, d));
  if (ex) return `${t('Excluded folder')}: ${ex}`;
  if (S.set.minDuration && tr.d < S.set.minDuration) return t('Too short');
  if (S.set.maxDuration && tr.d > S.set.maxDuration) return t('Too long');
  return '';
}
function openLibraryInfo() {
  const vis = new Set(Lib.visible.map(x => x.id));
  const hidden = S.tracks.filter(x => !vis.has(x.id));
  const has = id => S.byId.has(id);
  let missing = 0;
  S.playlists.forEach(p => missing += p.ids.filter(i => !has(i)).length); missing += [...S.favorites].filter(i => !has(i)).length; S.queues.list.forEach(q => missing += q.ids.filter(i => !has(i)).length);
  const tiles = h('div', { class: 'kv' }, [[t('Total songs in library'), S.tracks.length], [t('Total accessible songs in library'), Lib.visible.length], [t('Excluded'), hidden.length], [t('Missing'), missing]].map(([k, v]) => h('div', { class: 'tile' }, h('b', null, v), h('small', null, k))));
  const list = hidden.length ? vlist({ items: hidden, rowH: 54, render: tr => h('div', { class: 'row' }, h('div', { class: 'txt' }, h('div', { class: 't1' }, tr.t), h('div', { class: 't2' }, excludeReason(tr) || tr.p)))}) : null;
  const host = h('div', { style: { position: 'relative', height: '34vh', border: '1px solid var(--line)', borderRadius: '10px', overflow: 'hidden', marginTop: '12px' } }, list ? list.el : emptyState(t('No excluded songs')));
  const d = dialog({ title: t('Library information'), cls: 'wide', body: h('div', null, tiles, h('p', { style: { color: 'var(--fg3)', margin: '12px 0 0' } }, t('These audio files are either excluded or missing.')), host),
    buttons: [{ label: t('Reload metadata tags of all songs'), keep: true, run: async () => { d.close(); await rescan(true); toast(t('Done')); } }, { label: t('Remove unavailable songs'), keep: true, run: () => { d.close(); openDbClean(); } }, { label: t('Close'), primary: true }] });
}

/* ---------- ReplayGain on any audio file / song ---------- */
async function openRGAnyFile() {
  const p = await filePicker({ mode: 'file', audio: true, title: t('Analyze audio file and calculate RG'), start: S.set.mainFolder || S.caps.music });
  if (!p) return;
  let tr; try { const r = await api.post('/api/adhoc', { paths: [p] }); tr = r.tracks[0]; registerTracks(r.tracks); } catch (e) { toast(e.message, true); return; }
  if (!tr) { toast(t('No playable audio files found'), true); return; }
  const out = h('div', { style: { padding: '8px 0' } }, t('Analyzing…'));
  dialog({ title: baseName(p), body: out, buttons: [{ label: t('Close'), primary: true }] });
  try {
    const r = await analyseReplayGain(tr.id);
    out.replaceChildren(h('div', { class: 'kv' }, [['ReplayGain', `${r.tg > 0 ? '+' : ''}${r.tg} dB`], [t('Loudness'), `${(+r.lufs).toFixed(1)} LUFS`], [t('Peak'), r.tp ? (20 * Math.log10(r.tp)).toFixed(1) + ' dBFS' : '—']].map(([k, v]) => h('div', { class: 'tile' }, h('b', null, v), h('small', null, k)))));
  } catch { out.textContent = t('Could not decode this file'); }
}

/* ---------- remember positions of long audio (audiobooks, podcasts) ---------- */
(function () {
  const pos = () => (S.misc.pos ||= {});
  bus.on('time', (ct, d) => {
    if (!S.set.rememberPos || !P.track || !d || d < (S.set.rememberPosMin || 10) * 60) return;
    const now = Date.now(), m = pos();
    if (ct > d - 10) { delete m[P.track.id]; return; }
    if (ct <= 10 || (P._posT && now - P._posT < 4000)) return;
    P._posT = now; m[P.track.id] = [Math.floor(ct), now];
    const ks = Object.keys(m); if (ks.length > 400) ks.sort((a, b) => m[a][1] - m[b][1]).slice(0, ks.length - 400).forEach(k => delete m[k]);
    saveMisc();
  });
  const remembered = tr => { if (!tr || !S.set.rememberPos || tr.d < (S.set.rememberPosMin || 10) * 60) return 0; const e = (S.misc.pos || {})[tr.id]; return e && e[0] > 10 && e[0] < tr.d - 10 ? e[0] : 0; };
  function promptResume(tr, p) {
    let remember = false, choice = null;
    const cb = h('input', { type: 'checkbox', onchange: e => { remember = e.target.checked; } });
    dialog({ title: `${t('Resume last position')} (${fmtTime(p)})?`, body: h('div', null, h('p', { style: { color: 'var(--fg2)' } }, tr.t), h('label', { class: 'field-row', style: { marginTop: '10px' } }, cb, h('span', null, t('Remember my choice')))),
      onClose: () => { if (choice == null) return; if (remember) setSetting('resumePosMode', choice ? 'always' : 'never'); if (choice && P.track && P.track.id === tr.id) P.seek(p); },
      buttons: [{ label: t('Start over'), run: () => { choice = false; } }, { label: t('Resume'), primary: true, run: () => { choice = true; } }] });
  }
  const wrap = name => {
    const orig = P[name];
    P[name] = async function (...a) {
      if (this._inPosWrap) return orig.apply(this, a);
      this._inPosWrap = true;
      try {
      const tr = name === 'advanceTo' ? a[0] : S.byId.get(this.q && this.q.curId);
      const idx = name === 'advanceTo' ? 1 : 1;
      let ask = 0;
      if (tr && !a[idx]) { const p = remembered(tr); if (p) { const m = S.set.resumePosMode || 'ask'; if (m === 'always') a[idx] = p; else if (m === 'ask') ask = p; } }
      const r = await orig.apply(this, a);
      if (ask) promptResume(tr, ask);
      return r;
      } finally { this._inPosWrap = false; }
    };
  };
  wrap('loadCurrent'); wrap('advanceTo');
})();

/* ---------- desktop notifications on song change ---------- */
bus.on('track', () => {
  if (!S.set.notifyTrack || !document.hidden || !P.track || !('Notification' in window) || Notification.permission !== 'granted') return;
  try { const tr = P.track; new Notification(tr.t, { body: `${artistName(tr)}${tr.al ? ' · ' + tr.al : ''}`, icon: artUrl(tr, 160) || 'icon.png', silent: true, tag: 'tonada' }); } catch { }
});

/* ---------- UI preferences ---------- */
/* Lite mode: no blur / shadows / animations / visualizer. "auto" decides from the machine: the engine says
   lowEnd (<= 2 CPUs or <= 4 GB), the browser says few cores / little memory, or the OS asks for reduced motion. */
function isLite() {
  const m = S.set && S.set.perf;
  if (m === 'lite') return true;
  if (m === 'full') return false;
  try {
    return !!(S.caps && S.caps.lowEnd) || (navigator.hardwareConcurrency || 8) <= 2 || (navigator.deviceMemory || 8) <= 2 ||
      matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch { return false; }
}
function applyUiPrefs() {
  const c = document.documentElement.classList;
  c.toggle('lite', isLite()); c.toggle('mus', musOn());
  c.toggle('art-contain', S.set.artFit === 'contain'); c.toggle('no-vol', S.set.showVolume === false); c.toggle('scroll-text', !!S.set.scrollText);
}
function marqueeScan() {
  if (!S.set.scrollText) return;
  $$('#bar .t1, #np .np-title, #np .t1').forEach(el => { el.classList.remove('marq'); el.style.removeProperty('--mq'); if (el.scrollWidth > el.clientWidth + 4) { el.style.setProperty('--mq', (el.clientWidth - el.scrollWidth - 8) + 'px'); el.classList.add('marq'); } });
}
bus.on('track', () => setTimeout(marqueeScan, 150));
function artTapAction() {
  switch (S.set.artTap) {
    case 'playpause': P.toggle(); break;
    case 'lyrics': NP.tab = 'lyrics'; npTabs(); break;
    case 'none': break;
    default: openArtViewer();
  }
}
function viewOf(kind) { return ((S.set.viewModes || {})[kind]) || (kind === 'albums' ? (S.set.albumView === 'list' ? 'list' : 'grid') : 'list'); }
function cycleView(kind) { const order = ['grid', 'list', 'listnt']; const n = order[(order.indexOf(viewOf(kind)) + 1) % 3]; setSetting('viewModes', { ...(S.set.viewModes || {}), [kind]: n }); }
function viewIcon(kind) { return { grid: 'list', list: 'list', listnt: 'grid' }[viewOf(kind)] || 'grid'; }
function songSubEl(tr, sub, custom) {
  if (!S.set.iconsBefore || custom) return h('div', { class: 't2' }, sub);
  const small = n => { const e = ic(n, 'sm'); e.style.cssText = 'width:12px;height:12px;vertical-align:-2px;margin-right:3px;opacity:.7'; return e; };
  return h('div', { class: 't2' }, small('user'), artistName(tr), tr.al ? [' ', small('disc'), tr.al] : null);
}

/* ---------- search box with history and voice ---------- */
function searchBox(inp) {
  const dl = h('datalist', { id: 'shist' }, (S.misc.shist || []).map(q => h('option', { value: q })));
  inp.setAttribute('list', 'shist');
  inp.addEventListener('change', () => { const q = inp.value.trim(); if (q.length < 2) return; const l = (S.misc.shist || []).filter(x => x !== q); l.unshift(q); S.misc.shist = l.slice(0, 20); saveMisc(); });
  const box = h('div', { class: 'search' }, ic('search'), inp, dl);
  const SR = IS_ELECTRON ? null : (window.SpeechRecognition || window.webkitSpeechRecognition); // Electron has no speech service
  if (SR) box.classList.add('hasmic'), box.append(h('button', { class: 'ib mic', title: t('Voice search'), onclick: e => { const btn = e.currentTarget;
    try { const r = new SR(); r.lang = LANG === 'es' ? 'es-ES' : 'en-US'; r.onresult = e => { const q = e.results[0][0].transcript; inp.value = q; Nav.search = q; renderContent(); renderTopTitleOnly(); inp.dispatchEvent(new Event('change')); }; r.onend = () => btn.classList.remove('on'); r.onerror = () => { btn.classList.remove('on'); toast(t('Voice search is not available'), true); }; r.start(); btn.classList.add('on'); toast(t('Listening…')); } catch { toast(t('Voice search is not available'), true); }
  } }, ic('mic', 'sm')));
  return box;
}
function clearSearchHistory() { S.misc.shist = []; saveMisc(); const dl = $('#shist'); if (dl) dl.replaceChildren(); toast(t('Done')); }

/* ---------- selection menu ---------- */
function selectionMenuItems(sel, ctx) {
  return [
    { icon: 'check', label: t('Select all'), run: () => { ctx.tracks.forEach(x => sel.add(x.id)); ctx.changed(); } },
    { icon: 'x', label: t('Select none'), run: () => { sel.clear(); ctx.changed(); } },
    { icon: 'rot', label: t('Invert selection'), run: () => { ctx.tracks.forEach(x => sel.has(x.id) ? sel.delete(x.id) : sel.add(x.id)); ctx.changed(); } },
    { icon: 'movedn', label: t('Select songs in-between first and last selected songs'), run: () => { const ix = ctx.tracks.map((x, i) => sel.has(x.id) ? i : -1).filter(i => i >= 0); if (ix.length < 2) return; for (let i = ix[0]; i <= ix[ix.length - 1]; i++) sel.add(ctx.tracks[i].id); ctx.changed(); } },
  ];
}

/* ---------- group shuffle (albums / artists / folders / genres …) ---------- */
function shuffleGroups(kind, groups) {
  const gs = shuffleArr(sortedGroups(kind, groups()));
  const tracks = gs.flatMap(g => sortTracks(g.tracks, kind === 'albums' ? 'tracknum' : 'album'));
  if (!tracks.length) return;
  P.playTracks(tracks, null, { name: `${TABS[kind].label()} · ${t('Shuffle')}`, key: kind + ':shuffle', shuffle: false });
}

/* ---------- selective restore of playlists ---------- */
async function restorePlaylistsDialog(path) {
  let bp; try { bp = await api.get('/api/backup/part?name=playlists&path=' + encodeURIComponent(path)); } catch { return null; }
  if (!Array.isArray(bp) || !bp.length) return null;
  const chosen = new Set(bp.map((_, i) => i)); let mode = S.set.plConflict || 'merge';
  return new Promise(res => {
    const sel = h('select', { onchange: e => { mode = e.target.value; } }, [['replace', t('Replace existing playlist')], ['merge', t('Merge (add only new songs at the end of playlist)')], ['both', t('Keep both')]].map(([v, l]) => h('option', { value: v, selected: v === mode }, l)));
    dialog({ title: t('Which playlists to restore?'), cls: 'wide', onClose: v => res(v === true ? { chosen: [...chosen].map(i => bp[i]), mode } : null),
      body: h('div', null, h('div', { style: { maxHeight: '36vh', overflow: 'auto' } }, bp.map((p, i) => h('label', { class: 'field-row', style: { padding: '5px 0' } }, h('input', { type: 'checkbox', checked: true, onchange: e => e.target.checked ? chosen.add(i) : chosen.delete(i) }), h('span', null, `${p.name} (${p.ids.length})`)))),
        h('div', { class: 'field-row', style: { marginTop: '12px' } }, h('label', null, t('What to do if a playlist with same name already exist?')), sel)),
      buttons: [{ label: t('Cancel'), value: false }, { label: t('Restore'), primary: true, value: true }] });
  });
}
function mergePlaylists(list, mode) {
  for (const bp of list) {
    const ex = S.playlists.find(p => p.name.toLowerCase() === bp.name.toLowerCase());
    if (!ex) { S.playlists.push({ ...bp, id: uid() }); continue; }
    if (mode === 'replace') { ex.ids = bp.ids.slice(); }
    else if (mode === 'merge') { const have = new Set(ex.ids); bp.ids.forEach(i => { if (!have.has(i)) ex.ids.push(i); }); }
    else { let n = 2, nm; do nm = `${bp.name} (${n++})`; while (S.playlists.some(p => p.name === nm)); S.playlists.push({ ...bp, id: uid(), name: nm }); }
  }
  savePlaylists();
}
