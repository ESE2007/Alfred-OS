'use strict';
/* Tonada – "Musicolet-style" layout: bottom tab bar, full-screen Now Playing (cover → lyrics), options sheet,
   current-queue and search tabs. Active unless Settings › Appearance › Layout is "Classic". */

const MN = { e: {}, mode: 'art', sel: false, selLines: new Set(), L: null, parsed: null, lyBox: null, lyIdx: -1, pal: {}, mo: null, volOff: null };
const ES_ = () => LANG === 'es';
const MT = (es, en) => ES_() ? es : en;
function musOn() { return S.set.layout === 'mus' || (S.set.layout !== 'classic' && IS_PHONE); }

/* =========================================================== bottom tab bar */
function menuUp(btn, items) {
  const el = menu(items, 0, 0), r = btn.getBoundingClientRect(), m = el.getBoundingClientRect();
  el.style.left = Math.max(6, Math.min(r.right - m.width, innerWidth - m.width - 8)) + 'px';
  el.style.top = Math.max(6, r.top - m.height - 6) + 'px';
  return el;
}
function moreMenu(hidden) {
  const items = [];
  if (hidden.length) { for (const k of hidden) items.push({ icon: TABS[k].icon, label: TABS[k].label(), run: () => openTab(k) }); items.push({ sep: true }); }
  items.push({ icon: 'queue', label: t('Queues'), run: () => openTab('queues') });
  items.push({ icon: 'gear', label: t('Settings'), run: () => openSettings() });
  if (!document.documentElement.classList.contains('android')) items.push({ icon: 'pip', label: t('Mini player'), run: () => openMiniPlayer() });
  items.push({ sep: true }, ...globalMenu());
  return items;
}
function renderTabs() {
  const bar = $('#tabs'); if (!bar) return;
  if (!musOn()) { bar.replaceChildren(); return; }
  const w = bar.clientWidth || innerWidth, wide = w >= 720;
  const slots = Math.max(5, Math.floor(w / (wide ? 84 : 42)));
  const lib = visibleTabs().filter(k => k !== 'queues');
  const shown = lib.slice(0, Math.max(0, slots - 4)), hidden = lib.slice(shown.length);
  const active = NP.open ? 'np' : Nav.search ? 'search' : Nav.tab;
  const mk = (id, icon, label, fn) => h('button', { class: 'tb' + (active === id ? ' on' : ''), title: label, 'aria-label': label, onclick: fn }, ic(icon), h('span', null, label));
  const more = h('button', { class: 'tb', title: t('More'), 'aria-label': t('More'), onclick: e => menuUp(e.currentTarget, moreMenu(hidden)) }, ic('more'), h('span', null, t('More')));
  bar.classList.toggle('wide', wide);
  bar.replaceChildren(
    mk('nowq', 'qnote', t('Queue'), () => openTab('nowq')),
    mk('np', active === 'np' ? 'npcf' : 'npc', t('Now playing'), () => { if (!NP.open) openNowPlaying(); }),
    ...shown.map(k => mk(k, TABS[k].icon, TABS[k].label(), () => openTab(k))),
    mk('search', 'search', t('Search'), () => { openTab('search'); setTimeout(() => { const s = $('#gsearch'); s && s.focus(); }, 30); }),
    more);
}
window.addEventListener('resize', debounce(() => renderTabs(), 120));

/* current queue + search as tabs */
ROOTS.nowq = () => ({
  title: P.q ? P.q.name : t('Queue'),
  topActions: () => [h('button', { class: 'btn', onclick: () => openTab('queues') }, ic('queue', 'sm'), t('Manage queues')),
  ib('playlist', t('Add to playlists'), () => { const q = P.q; if (q) addToPlaylists(orderOf(q).map(id => S.byId.get(id)).filter(Boolean)); })],
  build(c) {
    const q = P.q;
    if (!q || !q.ids.length) { c.append(emptyState(t('This queue is empty'))); return; }
    const ord = orderOf(q).map(id => S.byId.get(id)).filter(Boolean);
    const head = h('div', { style: { padding: '2px 18px 8px', color: 'var(--fg2)', fontSize: '.9em' } }, `${ord.length} ${t('songs')} · ${fmtLong(sumDur(ord))}`);
    const host = h('div', { style: { position: 'absolute', inset: '30px 0 0 0' } });
    c.append(head, host);
    const sl = songList(host, ord, { name: q.name, isQueue: true, queue: q, play: tr => P.jumpTo(tr.id, q), onMove: (ids, to) => P.moveInQueue(ids, to, q), onRemove: rm => P.removeFromQueue(rm.map(x => x.id), q), removeLabel: t('Remove from this queue') });
    const i = ord.findIndex(x => x.id === q.curId); if (i >= 0) setTimeout(() => sl.list.scrollTo(i), 30);
    return () => sl.cleanup();
  },
});
ROOTS.search = () => ({
  title: t('Search'),
  build(c) {
    const hist = (S.misc.shist || []).slice(0, 12);
    c.append(h('div', { class: 'sr-hint' }, h('div', null, t('Search by title, album, artist') + '…'),
      hist.length ? h('div', { class: 'chips' }, hist.map(q => h('span', { class: 'chip', onclick: () => { Nav.search = q; renderAll(); } }, q))) : null));
  },
});
bus.on('queue', () => { if (musOn() && Nav.tab === 'nowq' && !Nav.stack.length && !Nav.search) renderContent(); });

/* =========================================================== Now Playing */
function musOpen(tab) {
  if (tab === 'queue') { openTab('nowq'); return; }
  if (NP.open && NP.mus) { if (tab === 'lyrics') musShowLyrics(); return; }
  if (!P.track && !(P.q && P.q.curId)) { toast(t('Nothing playing')); return; }
  NP.open = true; NP.mus = true; NP.tab = 'art';
  const el = $('#np'); el.hidden = false; el.replaceChildren(); el.classList.add('mus');
  document.documentElement.classList.add('np-open');
  Object.assign(MN, { mode: 'art', sel: false, L: null, parsed: null, lyBox: null, lyIdx: -1 }); MN.selLines.clear();
  const E = MN.e = {};
  E.head = h('div', { class: 'mn-head' });
  E.art = h('div', { class: 'mn-art thumb', onclick: musArtTap, oncontextmenu: e => { e.preventDefault(); openArtViewer(); } });
  E.stage = h('div', { class: 'mn-stage' }, E.art);
  E.t1 = h('div', { class: 'mn-t1 np-title' }); E.t2 = h('div', { class: 'mn-t2' }); E.t3 = h('div', { class: 'mn-t3' });
  E.fav = h('button', { class: 'ib fav', title: t('Add/Remove favorite'), onclick: toggleFavCur });
  E.rep = h('button', { class: 'ib', onclick: () => P.cycleRepeat(), oncontextmenu: e => ctxMenu(e, repeatMenu()) });
  E.shuf = h('button', { class: 'ib', title: t('Shuffle mode on/off'), onclick: () => P.setShuffle(!P.shuffle), oncontextmenu: e => ctxMenu(e, [{ icon: 'shuffle', label: t('Re-shuffle the queue'), run: () => P.reshuffleNow() }]) }, ic('shuffle'));
  const acts = h('div', { class: 'mn-acts' }, E.fav,
    ib('info', t('Song info'), () => P.track && songInfo(P.track)),
    ib('playlist', t('Add to playlists'), () => P.track && addToPlaylists([P.track])),
    h('button', { class: 'mn-more', title: t('More'), 'aria-label': t('More'), onclick: musMoreSheet }, ic('dots')),
    h('span', { class: 'sp' }), E.rep, E.shuf);
  NP.seek = seekWidget();
  const seek = h('div', { class: 'mn-seek' }, NP.seek.cur, NP.seek.el, NP.seek.tot);
  E.volb = h('button', { class: 'ib mn-volb', title: t('Volume'), onclick: e => { e.stopPropagation(); musVolPop(); }, onwheel: e => { e.preventDefault(); P.setVolume(P.vol + (e.deltaY < 0 ? .05 : -.05)); } });
  E.prev = h('button', { class: 'ib sk', title: t('Previous') }, ic('prev')); E.next = h('button', { class: 'ib sk', title: t('Next') }, ic('next'));
  ffHold(E.prev, -1, () => S.set.nextPrevFF ? P.seekBy(-S.set.rwSec) : P.prev()); ffHold(E.next, 1, () => S.set.nextPrevFF ? P.seekBy(S.set.ffSec) : P.next());
  E.play = h('button', { class: 'ib pl', title: t('Play / Pause'), onclick: () => P.toggle() });
  E.ctl = h('div', { class: 'mn-ctl' }, E.volb, E.prev, E.play, E.next, ib('bars', t('Equalizer'), openEqualizer));
  el.append(h('div', { class: 'mn-wrap' }, E.head, E.stage, h('div', { class: 'mn-meta' }, E.t1, E.t2, E.t3), acts, seek, E.ctl));
  musTrack(); musCtl(); musHead();
  if (S.set.keepAwakeNP) wakeLock();
  renderTabs();
  if (tab === 'lyrics') musShowLyrics();
}
function musClosed() {
  NP.mus = false; NP.seek = null; MN.mode = 'art';
  document.documentElement.classList.remove('np-open');
  musVolClose(); if (MN.mo) { MN.mo.disconnect(); MN.mo = null; }
  renderTabs();
}
function musBack() {
  if (NP.open && NP.mus && MN.mode === 'lyrics') { musShowArt(); return true; }
  return false;
}

function musTrack() {
  if (!NP.open || !NP.mus) return;
  const tr = P.track, E = MN.e;
  musMeta();
  E.art.replaceChildren();
  const url = tr && artUrl(tr, 700);
  if (url) { const img = h('img', { src: url, alt: '' }); img.onerror = () => { img.remove(); E.art.append(ic('music')); }; E.art.append(img); } else E.art.append(ic('music'));
  musPalette(tr && artUrl(tr, 64), $('#np'), tr && 'u' + tr.id);
  NP.seek.upd(P.time, P.duration);
  MN.lyIdx = -1; MN.selLines.clear();
  if (MN.mode === 'lyrics') musLyrics();
  musCtl();
}
function musMeta() {
  if (!NP.open || !NP.mus) return;
  const tr = P.track, E = MN.e;
  E.t1.textContent = tr ? tr.t : t('Nothing playing');
  E.t2.textContent = tr ? artistName(tr) : '';
  E.t3.textContent = tr ? [tr.al, tr.y || ''].filter(Boolean).join(' · ') : '';
  const f = !!(tr && S.favorites.has(tr.id));
  E.fav.replaceChildren(ic(f ? 'heartf' : 'heart')); E.fav.classList.toggle('on', f);
}
function musVolIcon() { if (NP.open && NP.mus) MN.e.volb.replaceChildren(ic(P.muted || P.vol === 0 ? 'volx' : P.vol < .45 ? 'vol1' : 'vol')); }
bus.on('volume', musVolIcon);
function musCtl() {
  if (!NP.open || !NP.mus) return;
  const E = MN.e;
  E.play.replaceChildren(ic(P.playing ? 'pause' : 'play'));
  E.shuf.classList.toggle('on', P.shuffle);
  E.rep.replaceChildren(ic(repeatIcon())); E.rep.classList.toggle('on', P.repeat !== 'off'); E.rep.title = repeatTitle();
  musVolIcon();
  if (MN.mode === 'art') musHead();
}

/* the strip above the cover: status badges + device chip, or the lyrics toolbar */
function musHead() {
  if (!NP.open || !NP.mus) return;
  const head = MN.e.head; head.replaceChildren();
  if (MN.mo) { MN.mo.disconnect(); MN.mo = null; }
  if (MN.mode === 'lyrics') {
    const L = MN.L, multi = !!(L && L.sources.length > 1), tr = P.track;
    head.append(h('div', { class: 'mn-lbar', style: { flex: 1, display: 'flex', alignItems: 'center', minWidth: 0 } },
      h('button', { class: 'mn-lsrc', onclick: e => { if (multi) menuAt(e.currentTarget, L.sources.map(s => ({ label: s.label, check: L.pick === s, run: () => { trackPref(tr.id).lyricsSrc = s.id; savePrefs(); musLyrics(); } }))); } },
        h('span', null, L && L.pick ? L.pick.label : t('Lyrics')), multi ? ic('down') : null),
      ib('pen', t('Edit lyrics'), () => tr && openLyricsEditor(tr)),
      h('button', { class: 'ib' + (MN.sel ? ' on' : ''), title: t('Select lines'), onclick: () => { MN.sel = !MN.sel; if (!MN.sel) MN.selLines.clear(); musLyStyle(); musHead(); } }, ic('checkc')),
      ib('tsize', t('Text size'), e => menuAt(e.currentTarget, [
        { icon: 'plus', label: t('Larger text'), run: () => { setSetting('lyricsSize', Math.min(56, S.set.lyricsSize + 2)); musLyStyle(); } },
        { icon: 'minus', label: t('Smaller text'), run: () => { setSetting('lyricsSize', Math.max(12, S.set.lyricsSize - 2)); musLyStyle(); } },
        { sep: true },
        { icon: 'lyrics', label: t('Align left'), check: S.set.lyricsAlign === 'left', run: () => { setSetting('lyricsAlign', 'left'); musLyStyle(); } },
        { icon: 'lyrics', label: t('Align center'), check: S.set.lyricsAlign !== 'left', run: () => { setSetting('lyricsAlign', 'center'); musLyStyle(); } },
        { sep: true },
        { icon: 'ext', label: t('Search lyrics with…'), run: () => tr && webSearch(S.set.lyricsQuery, tr) }])),
      ib('x', t('Close'), musShowArt)));
    return;
  }
  const b = [];
  if (P.sleep) b.push(['moon', t('Sleep timer')]);
  if (P.ab) b.push(['ab', 'A-B']);
  if (P.speed !== 1 || P.pitch !== 0) b.push(['speed', '×' + (+P.speed).toFixed(2).replace(/\.?0+$/, '')]);
  if (P.stopAfter) b.push(['stopn', t('Stop after this song')]);
  head.append(h('div', { class: 'mn-badges' }, b.map(([i, l]) => h('span', { class: 'mn-badge' }, ic(i), l))));
  const src = document.querySelector('#bar .dev-chip, #bar .rc-chip');
  if (src) {
    const c = h('button', { onclick: () => src.click() });
    const sync = () => { c.className = src.className; c.replaceChildren(...[...src.childNodes].map(n => n.cloneNode(true))); };
    sync(); head.append(c);
    MN.mo = new MutationObserver(sync); MN.mo.observe(src, { childList: true, attributes: true, subtree: true });
  }
}

/* background gradient taken from the cover */
function musPalette(url, root, key) {
  root = root || $('#np'); if (!root) return;
  key = key || url; root.dataset.pal = key;
  const set = (a, b) => { root.style.setProperty('--mn1', a); root.style.setProperty('--mn2', b); };
  if (!url) { set('#2b303d', '#10131a'); return; }
  if (MN.pal[key]) { set(...MN.pal[key]); return; }
  const img = new Image();
  img.onload = () => {
    try {
      const c = document.createElement('canvas'); c.width = c.height = 8; const x = c.getContext('2d'); x.drawImage(img, 0, 0, 8, 8);
      const d = x.getImageData(0, 0, 8, 8).data, A = [0, 0, 0, 0], B = [0, 0, 0, 0];
      for (let py = 0; py < 8; py++) for (let px = 0; px < 8; px++) { const i = (py * 8 + px) * 4, s = px + py < 7 ? A : px + py > 7 ? B : null; if (!s) continue; s[0] += d[i]; s[1] += d[i + 1]; s[2] += d[i + 2]; s[3]++; }
      const shade = s => {
        let r = s[0] / s[3], g = s[1] / s[3], b = s[2] / s[3];
        const lum = (.299 * r + .587 * g + .114 * b) / 255, k = lum > .27 ? .27 / lum : lum < .07 ? Math.min(2.2, .07 / Math.max(lum, .01)) : 1;
        const m = v => Math.round(clamp(v * k * .88 + 15 * .12, 0, 255));
        return `rgb(${m(r)},${m(g)},${m(b)})`;
      };
      const pair = [shade(A), shade(B)];
      if (Object.keys(MN.pal).length > 60) MN.pal = {};
      MN.pal[key] = pair;
      if (root.isConnected && root.dataset.pal === key) set(...pair);
    } catch { }
  };
  img.src = url;
}

/* volume pop-up */
function musVolPop() {
  if (MN.volp) { musVolClose(); return; }
  const v = volWidget(); MN.volOff = v.off;
  const pop = h('div', { class: 'mn-volp' }, v.wrap); MN.volp = pop;
  MN.e.ctl.append(pop);
  MN.volAway = e => { if (!pop.contains(e.target) && !MN.e.volb.contains(e.target)) musVolClose(); };
  setTimeout(() => document.addEventListener('pointerdown', MN.volAway, true), 0);
}
function musVolClose() {
  if (MN.volp) { MN.volp.remove(); MN.volp = null; }
  if (MN.volOff) { try { MN.volOff(); } catch { } MN.volOff = null; }
  if (MN.volAway) { document.removeEventListener('pointerdown', MN.volAway, true); MN.volAway = null; }
}

/* =========================================================== lyrics */
async function musArtTap() {
  switch (S.set.artTap) {
    case 'playpause': P.toggle(); return;
    case 'none': return;
    default: musShowLyrics();
  }
}
async function musShowLyrics() {
  const tr = P.track; if (!tr || !NP.open || !NP.mus) return;
  if (MN.mode === 'lyrics') return;
  let L; try { L = await loadLyrics(tr); } catch { L = { sources: [], pick: null }; }
  if (!NP.open || !NP.mus || P.track !== tr) return;
  if (!L.pick || !L.pick.text.trim()) { toast(t('This song has no lyrics')); return; }
  MN.mode = 'lyrics'; NP.tab = 'lyrics'; MN.sel = false;
  MN.e.art.style.display = 'none';
  musDrawLyrics(L); wakeLock();
}
function showLyricsPane() { if (NP.mus) musShowLyrics(); else { NP.tab = 'lyrics'; npTabs(); } }
function musShowArt() {
  if (!NP.open || !NP.mus) return;
  MN.mode = 'art'; NP.tab = 'art'; MN.sel = false; MN.selLines.clear();
  const old = MN.e.stage.querySelector('.mn-lyr'); if (old) old.remove();
  MN.lyBox = null; MN.parsed = null; MN.e.art.style.display = '';
  musHead();
}
async function musLyrics() {                       // re-read the lyrics of the current song while the lyrics are showing
  const tr = P.track; if (!tr) return;
  let L; try { L = await loadLyrics(tr); } catch { L = { sources: [], pick: null }; }
  if (!NP.open || !NP.mus || MN.mode !== 'lyrics' || P.track !== tr) return;
  musDrawLyrics(L);
}
function musDrawLyrics(L) {
  const stage = MN.e.stage, old = stage.querySelector('.mn-lyr'); if (old) old.remove();
  MN.L = L; MN.selLines.clear();
  const wrap = h('div', { class: 'mn-lyr' }), tr = P.track;
  if (!L.pick || !L.pick.text.trim()) {
    MN.parsed = null; MN.lyBox = null;
    wrap.append(h('div', { class: 'mn-lempty' }, h('div', { class: 'big' }, t('No lyrics found')), h('div', null, t('Put an .lrc file next to the song, embed lyrics in its tags, or create them here.')),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => openLyricsEditor(tr) }, ic('pen', 'sm'), t('Create lyrics')), h('button', { class: 'btn', onclick: () => webSearch(S.set.lyricsQuery, tr) }, ic('ext', 'sm'), t('Search lyrics with…')))));
  } else {
    const parsed = parseLyricsText(L.pick.text); MN.parsed = parsed;
    const box = h('div', { class: 'mn-lscroll ' + (parsed.synced ? 'sync' : 'plain') });
    parsed.lines.forEach((ln, i) => {
      const d = h('div', { class: 'ln', onclick: e => { if (MN.sel || e.ctrlKey || e.shiftKey) { musToggleLine(i, e); return; } if (parsed.synced) P.seek(ln.t); } }, ln.text || ' ');
      box.append(d);
    });
    wrap.append(box); MN.lyBox = box;
  }
  stage.append(wrap); musLyStyle(); MN.lyIdx = -1; musLyTime(P.time); musHead();
}
function musLyStyle() {
  const b = MN.lyBox; if (!b) return;
  b.style.setProperty('--lyfs', S.set.lyricsSize + 'px'); b.style.setProperty('--lyal', S.set.lyricsAlign);
  musSelBar();
}
function musToggleLine(i, e) {
  if (e.shiftKey && MN.lastLy != null) { const [a, b] = [Math.min(MN.lastLy, i), Math.max(MN.lastLy, i)]; for (let k = a; k <= b; k++) MN.selLines.add(k); }
  else { MN.selLines.has(i) ? MN.selLines.delete(i) : MN.selLines.add(i); MN.lastLy = i; }
  [...MN.lyBox.children].forEach((d, k) => d.classList.toggle('sel', MN.selLines.has(k)));
  musSelBar();
}
function musSelBar() {
  const wrap = MN.e.stage && MN.e.stage.querySelector('.mn-lyr'); if (!wrap) return;
  const old = wrap.querySelector('.mn-lsel'); if (old) old.remove();
  if (!MN.sel || !MN.lyBox) return;
  const n = MN.selLines.size;
  const copy = () => { const p = MN.parsed; if (!p) return; const idx = n ? [...MN.selLines].sort((a, b) => a - b) : p.lines.map((_, i) => i); navigator.clipboard.writeText(idx.map(i => p.lines[i].text).join('\n')).then(() => toast(t('Copied to clipboard.'))); };
  const ab = () => {
    const p = MN.parsed; if (!p || !p.synced || !n) { toast(t('Select synced lyric lines first')); return; }
    const idx = [...MN.selLines].sort((a, b) => a - b), a = p.lines[idx[0]].t, last = idx[idx.length - 1];
    P.ab = { a, b: p.lines[last + 1] ? p.lines[last + 1].t : P.duration }; P.seek(a); if (!P.playing) P.play(); toast(t('A-B repeat: looping')); musCtl();
  };
  wrap.append(h('div', { class: 'mn-lsel' }, h('b', null, n ? `${n} ${t('selected')}` : t('Tap lines to select')), ib('copy', t('Copy selected lines'), copy), ib('ab', t('A-B repeat on selected lines'), ab)));
}
function musLyTime(ct) {
  const p = MN.parsed, box = MN.lyBox; if (!p || !p.synced || !box || MN.mode !== 'lyrics') return;
  let lo = 0, hi = p.lines.length - 1, idx = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (p.lines[m].t <= ct + 0.15) { idx = m; lo = m + 1; } else hi = m - 1; }
  if (idx === MN.lyIdx) return; MN.lyIdx = idx;
  const els = box.children; for (let i = 0; i < els.length; i++) els[i].classList.toggle('on', i === idx);
  const d = els[idx]; if (d) box.scrollTo({ top: d.offsetTop - box.clientHeight / 2 + d.clientHeight / 2, behavior: isLite() ? 'auto' : 'smooth' });
}

/* =========================================================== options sheet */
function musSheet(o) {
  const grid = (items) => h('div', { class: 'ms-grid' }, items.filter(Boolean).map(it => h('button', { class: 'ms-it' + (it.on ? ' on' : ''), onclick: () => { close(); setTimeout(() => it.run && it.run(), 0); } }, ic(it.icon), h('span', null, it.label))));
  const sheet = h('div', { class: 'ms' }, h('div', { class: 'ms-grab' }), o.top || null,
    ...o.sections.flatMap(s => [h('div', { class: 'ms-h' }, s.h), grid(s.items)]));
  const scrim = h('div', { class: 'ms-scrim', onmousedown: e => { if (e.target === scrim) close(); } }, sheet);
  const esc = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  function close() { scrim.remove(); document.removeEventListener('keydown', esc, true); const i = dialogs.indexOf(api_); if (i >= 0) dialogs.splice(i, 1); }
  const api_ = { close }; dialogs.push(api_);                 // Android back button / Esc close the sheet first
  document.addEventListener('keydown', esc, true);
  $('#layer').append(scrim);
}
function musMoreSheet() {
  const tr = P.track; if (!tr) return;
  const it = k => ({ icon: QUICK[k].icon(), label: QUICK[k].label(), on: !!(QUICK[k].on && QUICK[k].on()), run: QUICK[k].run });
  const top = h('div', { class: 'ms-top' }, thumb(tr, 96), h('div', { class: 'tx' }, h('div', { class: 't1 np-title' }, tr.t), h('div', { class: 't2' }, [artistName(tr), tr.al].filter(Boolean).join(' · '))));
  musSheet({
    top, sections: [
      { h: t('Playback'), items: [it('eq'), it('speed'), it('sleep'), it('ab'), it('stopafter'), it('rg')] },
      { h: t('Song'), items: [it('lyrics'), it('bookmark'), it('info'), it('tags'), it('cutter'), it('share'), { icon: 'image', label: t('Album art'), run: openArtViewer }, it('reveal')] },
      { h: t('Go to'), items: [{ icon: 'disc', label: t('Go to album'), run: () => goToGroup('albums', tr) }, { icon: 'user', label: t('Go to artist'), run: () => goToGroup('artists', tr) }, { icon: 'folder', label: t('Go to folder'), run: () => goToFolder(dirName(tr.p)) }, { icon: 'qnote', label: t('Current queue'), run: () => openTab('nowq') }] },
      { h: t('Application'), items: [document.documentElement.classList.contains('android') ? null : it('mini'), { icon: 'gear', label: t('Settings'), run: () => openSettings() }] },
    ]
  });
}
function musNotes() {
  const host = h('div', { style: { position: 'relative', height: '56vh' } }), was = NP.tab;
  dialog({ title: t('Bookmarks/Notes'), cls: 'wide', body: host, onClose: () => { if (NP.tab === 'notes') NP.tab = was; }, buttons: [{ label: t('Close'), primary: true }] });
  NP.tbody = host; NP.tab = 'notes'; npNotes();
}

/* =========================================================== swipe between tabs (touch)
   Swipe left / right on a list to move to the next / previous tab of the bottom bar (queue → library tabs → search).
   Inside a folder / album / artist page a swipe to the right goes back. */
function swipeOrder() { return ['nowq', ...visibleTabs().filter(k => k !== 'queues'), 'search']; }
function initSwipeTabs() {
  let st = null;
  const blocked = el => {
    if (!el || !el.closest) return true;
    if (el.closest('.dlg, .scrim, .menu, #np, #bar, #tabs, input, textarea, select, button.ib.drag, [data-noswipe], .ms')) return true;
    for (let n = el; n && n !== document.body; n = n.parentElement) {   // horizontally scrollable strips (chips, tab rows…) keep their own swipe
      if (n.scrollWidth > n.clientWidth + 6) { const ox = getComputedStyle(n).overflowX; if (ox === 'auto' || ox === 'scroll') return true; }
    }
    return false;
  };
  document.addEventListener('touchstart', e => {
    st = null;
    if (!musOn() || e.touches.length !== 1 || dialogs.length || NP.open || document.querySelector('.menu')) return;
    const t0 = e.touches[0];
    if (t0.clientX < 24 || t0.clientX > innerWidth - 24) return;   // leave the system back gesture alone
    if (blocked(e.target)) return;
    st = { x: t0.clientX, y: t0.clientY, t: Date.now() };
  }, { passive: true });
  document.addEventListener('touchend', e => {
    const s = st; st = null;
    if (!s || !e.changedTouches.length) return;
    const c = e.changedTouches[0], dx = c.clientX - s.x, dy = c.clientY - s.y, dt = Date.now() - s.t;
    if (dt > 700 || Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 2) return;
    if (Nav.stack.length || (Nav.search && Nav.tab !== 'search')) { if (dx > 0) { backView(); swipeAnim(1); } return; }
    const order = swipeOrder(), i = order.indexOf(Nav.tab === 'search' ? 'search' : Nav.tab);
    if (i < 0) return;
    const j = i + (dx < 0 ? 1 : -1);
    if (j < 0 || j >= order.length) return;
    if (order[j] === 'search') { openTab('search'); } else openTab(order[j]);
    swipeAnim(dx < 0 ? -1 : 1);
  }, { passive: true });
}
function swipeAnim(dir) {
  const el = $('#content') || $('#main');
  if (el && el.animate) el.animate([{ transform: `translateX(${-dir * 36}px)`, opacity: 0.35 }, { transform: 'none', opacity: 1 }], { duration: 180, easing: 'ease-out' });
}
