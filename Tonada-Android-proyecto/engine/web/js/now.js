'use strict';
/* Tonada – player bar, Now Playing screen (queue, lyrics, info, notes), quick access, visualizer, mini-player bridge */

const NP = { open: false, tab: 'queue', lyr: null, lyrIdx: -1, selLines: new Set(), raf: 0, wake: null, sl: null };

/* ---------- shared widgets ---------- */
function rangeEl(o) {
  const el = h('input', { type: 'range', class: 'range ' + (o.cls || ''), min: o.min ?? 0, max: o.max ?? 1000, step: o.step ?? 1, value: o.value ?? 0 });
  const paint = () => el.style.setProperty('--p', ((el.value - el.min) / (el.max - el.min) * 100) + '%');
  el.paint = paint; paint();
  el.addEventListener('input', () => { paint(); o.oninput && o.oninput(+el.value, el); });
  if (o.onchange) el.addEventListener('change', () => o.onchange(+el.value, el));
  return el;
}
function seekWidget(cls) {
  let dragging = false;
  const el = rangeEl({ cls, max: 1000, oninput: v => { dragging = true; lab.textContent = fmtTime(v / 1000 * P.duration); }, onchange: v => { P.seek(v / 1000 * P.duration); dragging = false; } });
  if (S.set.seekThumbOnly) el.classList.add('thumbonly');
  const cur = h('span', { class: 'time' }, '0:00'), tot = h('span', { class: 'time' }, '0:00'); const lab = cur;
  const upd = (ct, d) => { if (dragging) return; d = d || P.duration; el.value = d ? ct / d * 1000 : 0; el.paint(); cur.textContent = S.set.showRemaining ? '-' + fmtTime(Math.max(0, d - ct)) : fmtTime(ct); tot.textContent = fmtTime(d); };
  el.addEventListener('keydown', e => { if (e.key.startsWith('Arrow')) e.preventDefault(); });
  return { el, cur, tot, upd };
}
function volWidget() {
  const mute = h('button', { class: 'ib', title: t('Mute'), onclick: () => P.toggleMute() });
  const r = rangeEl({ cls: 'vol', max: 100, value: P.vol * 100, oninput: v => { P.muted = false; P.setVolume(v / 100); } });
  r.addEventListener('wheel', e => { e.preventDefault(); P.setVolume(P.vol + (e.deltaY < 0 ? .05 : -.05)); }, { passive: false });
  const upd = () => { r.value = (P.muted ? 0 : P.vol) * 100; r.paint(); mute.replaceChildren(ic(P.muted || P.vol === 0 ? 'volx' : P.vol < .45 ? 'vol1' : 'vol')); };
  upd(); const off = bus.on('volume', upd);
  return { wrap: h('span', { class: 'volw', style: { display: 'inline-flex', alignItems: 'center', gap: '2px' } }, mute, r), upd, off };
}
function repeatIcon() { return P.repeat === 'song' || P.repeat === 'repeatn' ? 'repeat1' : 'repeat'; }
function repeatTitle() { return { off: t('Repeat off'), queue: t('Repeat the same queue'), song: t('Repeat the same song'), repeatn: `${t('Repeat song')} ×${S.misc.repeatLeft ?? S.misc.repeatN ?? 2}`, pausenext: t('Load next song and pause') }[P.repeat]; }
function ffHold(btn, dir, click) {
  // click = normal action; hold = fast-forward / rewind
  let timer = null, iv = null, held = false;
  btn.addEventListener('pointerdown', () => { held = false; timer = setTimeout(() => { held = true; iv = setInterval(() => P.seekBy(dir * 3), 150); }, 450); });
  const end = () => { clearTimeout(timer); clearInterval(iv); };
  btn.addEventListener('pointerup', end); btn.addEventListener('pointerleave', end);
  btn.addEventListener('click', e => { if (held) { held = false; e.preventDefault(); return; } click(e); });
}

/* ---------- bottom bar ---------- */
const Bar = {};
function buildBar() {
  const bar = $('#bar'); bar.replaceChildren();
  const now = h('div', { class: 'now', onclick: () => toggleNowPlaying() });
  const play = h('button', { class: 'ib play', title: t('Play / Pause'), onclick: () => P.toggle() });
  const shuf = h('button', { class: 'ib', onclick: () => P.setShuffle(!P.shuffle), title: t('Shuffle mode on/off') }, ic('shuffle'));
  const rep = h('button', { class: 'ib', onclick: () => P.cycleRepeat(), oncontextmenu: e => ctxMenu(e, repeatMenu()) });
  const prev = h('button', { class: 'ib', title: t('Previous'), onclick: () => S.set.nextPrevFF ? P.seekBy(-S.set.rwSec) : P.prev() }, ic('prev'));
  const next = h('button', { class: 'ib', title: t('Next'), onclick: () => S.set.nextPrevFF ? P.seekBy(S.set.ffSec) : P.next() }, ic('next'));
  const rw = ib('rewind', t('Rewind') + ' ' + S.set.rwSec + 's', () => P.seekBy(-S.set.rwSec)), ff = ib('ff', t('Fast-forward') + ' ' + S.set.ffSec + 's', () => P.seekBy(S.set.ffSec));
  const seek = seekWidget();
  const fav = h('button', { class: 'ib', title: t('Add/Remove favorite'), onclick: () => toggleFavCur() });
  const vol = volWidget();
  const ctl = h('div', { class: 'ctl' }, shuf, prev, play, next, rep);
  bar.append(now, h('div', { class: 'mid' }, ctl, h('div', { class: 'seekrow' }, seek.cur, seek.el, seek.tot)),
    h('div', { class: 'right' }, fav, ib('lyrics', t('Lyrics'), () => openNowPlaying('lyrics')), ib('queue', t('Current queue'), () => openNowPlaying('queue')), ib('sliders', t('Equalizer'), openEqualizer), vol.wrap));
  Object.assign(Bar, { now, play, shuf, rep, seek, fav, vol, prev, next });
  Bar.refresh();
}
Bar.refresh = function () {
  const tr = P.track;
  Bar.now.replaceChildren(thumb(tr, 120), h('div', { style: { minWidth: 0 } }, h('div', { class: 't1', style: { fontWeight: 600 } }, tr ? tr.t : t('Nothing playing')), h('div', { class: 't2' }, tr ? `${artistName(tr)}${tr.al ? ' · ' + tr.al : ''}` : '')));
  Bar.play.replaceChildren(ic(P.playing ? 'pause' : 'play'));
  Bar.shuf.classList.toggle('on', P.shuffle);
  Bar.rep.replaceChildren(ic(repeatIcon())); Bar.rep.classList.toggle('on', P.repeat !== 'off'); Bar.rep.title = repeatTitle();
  Bar.fav.replaceChildren(ic(tr && S.favorites.has(tr.id) ? 'heartf' : 'heart')); Bar.fav.classList.toggle('on', !!(tr && S.favorites.has(tr.id)));
  $('#app').classList.toggle('nobar', false);
};
function repeatMenu() {
  return [{ header: t('Repeat options') },
  { label: t('Off'), check: P.repeat === 'off', run: () => P.setRepeat('off') },
  { label: t('Repeat the same queue'), check: P.repeat === 'queue', run: () => P.setRepeat('queue') },
  { label: t('Repeat the same song'), check: P.repeat === 'song', run: () => P.setRepeat('song') },
  { label: t('Repeat song N times…'), check: P.repeat === 'repeatn', run: async () => { const n = await promptBox(t('Repeat song N times…'), String(S.misc.repeatN || 2)); if (n && +n > 0) { S.misc.repeatAdv = true; P.setRepeat('repeatn', Math.round(+n)); } } },
  { label: t('Load next song and pause'), check: P.repeat === 'pausenext', run: () => P.setRepeat('pausenext') },
  { sep: true }, { label: t('Advanced repeat options in the button cycle'), check: !!S.misc.repeatAdv, run: () => { S.misc.repeatAdv = !S.misc.repeatAdv; saveMisc(); } }];
}
function toggleFavCur() { const tr = P.track; if (!tr) return; S.favorites.has(tr.id) ? S.favorites.delete(tr.id) : S.favorites.add(tr.id); saveFavs(); bus.emit('fav'); Bar.refresh(); NP.open && npRefreshMeta(); }

bus.on('track', () => { Bar.refresh && Bar.refresh(); NP.open && npOnTrack(); mirrorMini(); adaptAccent(P.track); });
bus.on('state', () => { Bar.play && Bar.play.replaceChildren(ic(P.playing ? 'pause' : 'play')); NP.open && npRefreshControls(); mirrorMini(); });
bus.on('time', (ct, d) => { Bar.seek && Bar.seek.upd(ct, d); NP.open && NP.seek && !(typeof RV !== 'undefined' && RV.active()) && NP.seek.upd(ct, d); NP.open && npLyricsTime(ct); mirrorMini(); });
bus.on('repeat', () => { Bar.refresh && Bar.refresh(); NP.open && npRefreshControls(); });
bus.on('shuffle', () => { Bar.refresh && Bar.refresh(); NP.open && npRefreshControls(); });
bus.on('fav', () => { Bar.refresh && Bar.refresh(); NP.open && npRefreshMeta(); });
bus.on('speed', () => { NP.open && npRefreshControls(); });

/* ---------- quick access ---------- */
const QUICK = {
  fav: { icon: () => P.track && S.favorites.has(P.track.id) ? 'heartf' : 'heart', label: () => t('Add/Remove favorite'), run: toggleFavCur, on: () => P.track && S.favorites.has(P.track.id) },
  playlist: { icon: () => 'playlist', label: () => t('Add to playlists'), run: () => P.track && addToPlaylists([P.track]) },
  sleep: { icon: () => 'moon', label: () => t('Sleep timer'), run: () => openSleepTimer(), on: () => !!P.sleep },
  eq: { icon: () => 'sliders', label: () => t('Equalizer'), run: () => openEqualizer() },
  speed: { icon: () => 'speed', label: () => t('Play speed and Pitch'), run: () => openSpeedDialog(P.track), on: () => P.speed !== 1 || P.pitch !== 0 },
  lyrics: { icon: () => 'lyrics', label: () => t('Lyrics'), run: () => showLyricsPane() },
  bookmark: { icon: () => 'bookmark', label: () => t('Bookmarks/Notes'), run: () => { if (NP.mus) musNotes(); else { NP.tab = 'notes'; npTabs(); } } },
  share: { icon: () => 'ext', label: () => t('Share'), run: () => P.track && openShare([P.track]) },
  ab: { icon: () => 'ab', label: () => t('A-B repeat'), run: () => abRepeat(), on: () => !!P.ab },
  stopafter: { icon: () => 'stopn', label: () => t('Stop after this song'), run: () => P.stopAfterThis(), on: () => !!P.stopAfter },
  tags: { icon: () => 'pen', label: () => t('Edit tags'), run: () => P.track && openTagEditor([P.track]) },
  cutter: { icon: () => 'cut', label: () => t('Audio cutter'), run: () => P.track && openCutter(P.track) },
  reveal: { icon: () => 'ext', label: () => t('Show in file explorer'), run: () => P.track && api.post('/api/reveal', { path: P.track.p }) },
  info: { icon: () => 'info', label: () => t('Song info'), run: () => { if (NP.mus && P.track) songInfo(P.track); else { NP.tab = 'info'; npTabs(); } } },
  mini: { icon: () => 'pip', label: () => t('Mini player'), run: () => openMiniPlayer() },
  rg: { icon: () => 'wave', label: () => t('Calculate ReplayGain'), run: () => P.track && openRGTool([P.track]) },
};
function abRepeat() {
  if (!P.track) return;
  if (!P.ab) { P.ab = { a: P.time, b: null }; toast(t('A-B repeat: point A set')); }
  else if (P.ab.b == null) { P.ab.b = Math.max(P.time, P.ab.a + 0.5); toast(t('A-B repeat: looping')); }
  else { P.ab = null; toast(t('A-B repeat off')); }
  npRefreshControls();
}

/* ---------- Now Playing ---------- */
function toggleNowPlaying() { NP.open ? closeNowPlaying() : openNowPlaying(); }
function closeNowPlaying() {
  if (!NP.open) return;
  NP.open = false; const el = $('#np'); el.hidden = true; el.replaceChildren(); el.classList.remove('mus'); cancelAnimationFrame(NP.raf); if (NP.mus) musClosed(); NP.sl && NP.sl.cleanup && NP.sl.cleanup(); NP.sl = null;
  if (NP.wake) { NP.wake.release().catch(() => { }); NP.wake = null; }
}
function openNowPlaying(tab) {
  if (musOn()) return musOpen(tab);
  if (tab) NP.tab = tab;
  if (!P.track && !(P.q && P.q.curId)) { if (!tab) { toast(t('Nothing playing')); return; } }
  NP.open = true;
  const el = $('#np'); el.hidden = false; el.replaceChildren();
  const bg = h('div', { class: 'bgblur' });
  NP.bg = bg;
  const art = h('div', { class: 'bigart thumb', onclick: () => artTapAction() });
  const ttl = h('div', { class: 'ttl' }), sub = h('div', { class: 'sub' }), sub2 = h('div', { class: 'sub', style: { fontSize: '.85em', color: 'var(--fg3)' } });
  NP.seek = seekWidget('thick');
  const play = h('button', { class: 'ib play', onclick: () => P.toggle() });
  const rw = ib('rewind', t('Rewind'), () => P.seekBy(-S.set.rwSec)), ff = ib('ff', t('Fast-forward'), () => P.seekBy(S.set.ffSec));
  const prev = h('button', { class: 'ib big', title: t('Previous') }, ic('prev')), next = h('button', { class: 'ib big', title: t('Next') }, ic('next'));
  ffHold(prev, -1, () => S.set.nextPrevFF ? P.seekBy(-S.set.rwSec) : P.prev()); ffHold(next, 1, () => S.set.nextPrevFF ? P.seekBy(S.set.ffSec) : P.next());
  const shuf = h('button', { class: 'ib', onclick: () => P.setShuffle(!P.shuffle), oncontextmenu: e => ctxMenu(e, [{ icon: 'shuffle', label: t('Re-shuffle the queue'), run: () => P.reshuffleNow() }]) }, ic('shuffle'));
  const rep = h('button', { class: 'ib', onclick: () => P.cycleRepeat(), oncontextmenu: e => ctxMenu(e, repeatMenu()) });
  const quick = h('div', { class: 'quick' });
  const vol = volWidget();
  const showFF = S.set.ffButtons === 'always' || (S.set.ffButtons === 'long' && (P.duration > 1200));
  const ctls = h('div', { class: 'ctls' }, shuf, showFF ? rw : null, prev, play, next, showFF ? ff : null, rep);
  const left = h('div', { class: 'col left' }, art, h('div', { style: { width: '100%', minWidth: 0 } }, ttl, sub, sub2), h('div', { class: 'seek' }, NP.seek.cur, NP.seek.el, NP.seek.tot), ctls, quick, h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, vol.wrap, ib('x', t('Close'), closeNowPlaying)));
  const tabs = h('div', { class: 'tabs' }), tbody = h('div', { class: 'tabbody' });
  const right = h('div', { class: 'col right' }, tabs, tbody, h('canvas', { class: 'viz' }));
  el.append(bg, left, right);
  Object.assign(NP, { art, ttl, sub, sub2, play, shuf, rep, quick, tabs, tbody, ctls, vol });
  npTabs(); npOnTrack(); npRefreshControls();
  if (S.set.vizOn && !isLite()) vizLoop();
  wakeLock();
}
function wakeLock() {
  if (!('wakeLock' in navigator) || NP.wake) return;
  if ((NP.tab === 'lyrics' && S.set.keepAwakeLyrics) || S.set.keepAwakeNP) navigator.wakeLock.request('screen').then(w => { NP.wake = w; w.addEventListener('release', () => { NP.wake = null; }); }).catch(() => { });
}
function npOnTrack() {
  if (!NP.open) return;
  if (NP.mus) return musTrack();
  const tr = P.track;
  npRefreshMeta();
  NP.art.replaceChildren(); const url = tr && artUrl(tr, Math.max(700, artPx(560)));
  if (url) { const img = h('img', { src: url, alt: '' }); img.onerror = () => { img.remove(); NP.art.append(ic('music')); }; NP.art.append(img); } else NP.art.append(ic('music'));
  const lvl = isLite() ? 0 : S.set.blur; NP.bg.style.backgroundImage = url && lvl ? `url(${artUrl(tr, 200)})` : ''; NP.bg.style.filter = `blur(${[0, 14, 40, 80][lvl]}px) saturate(1.3)`; NP.bg.style.display = lvl ? '' : 'none';
  NP.seek.upd(P.time, P.duration);
  NP.lyr = null; NP.lyrIdx = -1; NP.selLines.clear();
  if (NP.tab === 'lyrics' || NP.tab === 'info' || NP.tab === 'notes') npBody();
  else if (NP.tab === 'queue') npQueueRefresh();
}
function npRefreshMeta() {
  if (NP.mus) return musMeta();
  const tr = P.track; if (!NP.ttl) return;
  NP.ttl.textContent = tr ? tr.t : t('Nothing playing');
  NP.sub.textContent = tr ? artistName(tr) : ''; NP.sub2.textContent = tr ? [tr.al, tr.y || ''].filter(Boolean).join(' · ') : '';
  NP.ttl.style.textAlign = NP.sub.style.textAlign = 'center';
  npQuick();
}
function npQuick() {
  NP.quick.replaceChildren(...S.set.quick.filter(k => QUICK[k]).map(k => { const q = QUICK[k]; const b = h('button', { class: 'ib' + (q.on && q.on() ? ' on' : ''), title: q.label(), onclick: () => { q.run(); setTimeout(npQuick, 50); } }, ic(q.icon())); return b; }),
    h('button', { class: 'ib', title: t('Customize quick access'), onclick: customizeQuick }, ic('more')));
}
function customizeQuick() {
  const sel = new Set(S.set.quick);
  const body = h('div', { class: 'kv' }, Object.keys(QUICK).map(k => h('label', { class: 'tile', style: { display: 'flex', gap: '10px', alignItems: 'center', cursor: 'pointer' } }, h('input', { type: 'checkbox', checked: sel.has(k), onchange: e => e.target.checked ? sel.add(k) : sel.delete(k) }), ic(QUICK[k].icon(), 'sm'), h('span', null, QUICK[k].label()))));
  dialog({ title: t('"Quick access" shortcuts'), cls: 'wide', body, buttons: [{ label: t('Cancel') }, { label: t('OK'), primary: true, run: () => { setSetting('quick', Object.keys(QUICK).filter(k => sel.has(k))); npQuick(); } }] });
}
function npRefreshControls() {
  if (NP.mus) return musCtl();
  if (!NP.play) return;
  NP.play.replaceChildren(ic(P.playing ? 'pause' : 'play'));
  NP.shuf.classList.toggle('on', P.shuffle);
  NP.rep.replaceChildren(ic(repeatIcon())); NP.rep.classList.toggle('on', P.repeat !== 'off'); NP.rep.title = repeatTitle();
  npQuick();
}
function npTabs() {
  const tabs = [['queue', t('Queue'), 'queue'], ['lyrics', t('Lyrics'), 'lyrics'], ['info', t('Info'), 'info'], ['notes', t('Bookmarks/Notes'), 'bookmark']];
  NP.tabs.replaceChildren(...tabs.map(([k, l]) => h('div', { class: 'tab' + (NP.tab === k ? ' on' : ''), onclick: () => { NP.tab = k; npTabs(); } }, l)));
  npBody();
}
function npBody() {
  if (!NP.open) return;
  if (NP.mus) { if (MN.mode === 'lyrics') musLyrics(); return; }
  NP.sl && NP.sl.cleanup && NP.sl.cleanup(); NP.sl = null; NP.tbody.replaceChildren();
  ({ queue: npQueue, lyrics: npLyrics, info: npInfo, notes: npNotes }[NP.tab] || npQueue)();
  if (NP.tab === 'lyrics') wakeLock();
}
function npQueueRefresh() { if (!NP.mus && NP.tab === 'queue') npQueue(); }

function npQueue() {
  NP.tbody.replaceChildren(); NP.sl && NP.sl.cleanup && NP.sl.cleanup();
  const q = P.q;
  if (!q || !q.ids.length) { NP.tbody.append(emptyState(t('This queue is empty'))); return; }
  const ord = orderOf(q).map(id => S.byId.get(id)).filter(Boolean);
  const head = h('div', { style: { padding: '8px 18px', display: 'flex', gap: '8px', alignItems: 'center', color: 'var(--fg2)' } }, h('b', null, q.name), `· ${ord.length} ${t('songs')} · ${fmtLong(sumDur(ord))}`, h('span', { class: 'spacer' }),
    h('button', { class: 'btn sm', onclick: () => { Nav.tab = 'queues'; closeNowPlaying(); openTab('queues'); } }, t('Manage queues')));
  const host = h('div', { style: { position: 'absolute', inset: '44px 0 0 0' } });
  NP.tbody.append(head, host);
  NP.sl = songList(host, ord, { name: q.name, isQueue: true, queue: q, play: tr => P.jumpTo(tr.id, q), onMove: (ids, to) => P.moveInQueue(ids, to, q), onRemove: rm => P.removeFromQueue(rm.map(x => x.id), q), removeLabel: t('Remove from this queue') });
  const i = ord.findIndex(x => x.id === q.curId); if (i >= 0) setTimeout(() => NP.sl && NP.sl.list.scrollTo(i), 30);
}
const _qoff = bus.on('queue', () => { if (NP.open && !NP.mus && NP.tab === 'queue') npQueue(); });

/* ---------- lyrics ---------- */
function parseLyricsText(text) {
  const lines = parseLRCClient(text);
  if (lines.length >= 2) return { synced: true, lines };
  return { synced: false, lines: text.replace(/\r/g, '').split('\n').map(x => ({ t: 0, text: x })) };
}
function parseLRCClient(text) {
  const out = [];
  for (const ln of text.replace(/\r/g, '').split('\n')) {
    const re = /\[(\d+):(\d+(?:[.:]\d+)?)\]/g; let m, last = 0; const stamps = [];
    while ((m = re.exec(ln))) { stamps.push(+m[1] * 60 + parseFloat(m[2].replace(':', '.'))); last = re.lastIndex; }
    if (!stamps.length) continue;
    const txt = ln.slice(last).trim();
    stamps.forEach(s => out.push({ t: s, text: txt }));
  }
  return out.sort((a, b) => a.t - b.t);
}
async function loadLyrics(tr) {
  const r = await api.get('/api/lyrics/' + tr.id);
  const sources = [];
  r.files.forEach(f => sources.push({ id: 'file:' + f.path, label: f.name, text: f.text, path: f.path }));
  if (r.synced) sources.push({ id: 'embedded-sync', label: t('Embedded lyrics') + ' (' + t('synced') + ')', text: r.synced });
  if (r.embedded) sources.push({ id: 'embedded', label: t('Embedded lyrics'), text: r.embedded });
  // order of preference
  const pref = trackPref(tr.id).lyricsSrc || (S.set.lyricsSrc !== 'auto' ? S.set.lyricsSrc : null);
  let pick = sources.find(s => s.id === pref);
  if (!pick) {
    const synced = s => parseLRCClient(s.text).length >= 2;
    pick = S.set.lyricsSrc === 'embedded' ? (sources.find(s => s.id.startsWith('embedded')) || sources[0]) : (sources.find(s => synced(s)) || sources[0]);
  }
  return { sources, pick, trackId: tr.id };
}
async function npLyrics() {
  const tr = P.track; NP.tbody.replaceChildren();
  if (!tr) { NP.tbody.append(emptyState(t('Nothing playing'))); return; }
  const host = h('div', { style: { position: 'absolute', inset: 0 } }); NP.tbody.append(host);
  host.append(h('div', { class: 'empty' }, t('Loading…')));
  let L; try { L = await loadLyrics(tr); } catch { L = { sources: [], pick: null }; }
  if (!NP.open || NP.tab !== 'lyrics' || P.track !== tr) return;
  NP.lyr = L; host.replaceChildren();
  const head = h('div', { class: 'lyhead' },
    ib('pen', t('Edit lyrics'), () => openLyricsEditor(tr)),
    ib('copy', t('Copy selected lines'), copyLyrics), ib('ab', t('A-B repeat on selected lines'), abLyrics),
    ib('plus', t('Larger text'), () => { setSetting('lyricsSize', Math.min(56, S.set.lyricsSize + 2)); applyLyricsStyle(); }), ib('minus', t('Smaller text'), () => { setSetting('lyricsSize', Math.max(12, S.set.lyricsSize - 2)); applyLyricsStyle(); }),
    ib('ext', t('Search lyrics with…'), () => webSearch(S.set.lyricsQuery, tr)),
    L.sources.length > 1 ? ib('list', t('Preferred source of lyrics'), e => menuAt(e.currentTarget, L.sources.map(s => ({ label: s.label, check: L.pick === s, run: () => { trackPref(tr.id).lyricsSrc = s.id; savePrefs(); npBody(); } })))) : null);
  if (!L.pick || !L.pick.text.trim()) {
    host.append(h('div', { class: 'empty' }, h('div', null, h('div', { class: 'big' }, t('No lyrics found')), h('div', null, t('Put an .lrc file next to the song, embed lyrics in its tags, or create them here.')), h('div', { style: { marginTop: '14px', display: 'flex', gap: '8px', justifyContent: 'center' } }, h('button', { class: 'btn primary', onclick: () => openLyricsEditor(tr) }, ic('pen', 'sm'), t('Create lyrics')), h('button', { class: 'btn', onclick: () => webSearch(S.set.lyricsQuery, tr) }, ic('ext', 'sm'), t('Search lyrics with…'))))));
    return;
  }
  const parsed = parseLyricsText(L.pick.text); L.parsed = parsed;
  const box = h('div', { class: 'lyrics' + (parsed.synced ? '' : ' plain') });
  parsed.lines.forEach((ln, i) => {
    const d = h('div', { class: 'ln', onclick: e => { if (e.ctrlKey || e.shiftKey || NP.selLines.size) { toggleLyricSel(i, e); return; } if (parsed.synced) P.seek(ln.t); } }, ln.text || ' ');
    d.dataset.i = i; box.append(d);
  });
  host.append(box, head); NP.lyBox = box; applyLyricsStyle(); NP.lyrIdx = -1; npLyricsTime(P.time);
}
function applyLyricsStyle() { if (NP.lyBox) { NP.lyBox.style.setProperty('--lyfs', S.set.lyricsSize + 'px'); NP.lyBox.style.setProperty('--lyal', S.set.lyricsAlign); } }
function toggleLyricSel(i, e) {
  if (e.shiftKey && NP.lastLy != null) { const [a, b] = [Math.min(NP.lastLy, i), Math.max(NP.lastLy, i)]; for (let k = a; k <= b; k++) NP.selLines.add(k); }
  else { NP.selLines.has(i) ? NP.selLines.delete(i) : NP.selLines.add(i); NP.lastLy = i; }
  $$('.ln', NP.lyBox).forEach((d, k) => d.classList.toggle('sel', NP.selLines.has(k)));
}
function copyLyrics() {
  const p = NP.lyr && NP.lyr.parsed; if (!p) return;
  const idx = NP.selLines.size ? [...NP.selLines].sort((a, b) => a - b) : p.lines.map((_, i) => i);
  navigator.clipboard.writeText(idx.map(i => p.lines[i].text).join('\n')).then(() => toast(t('Copied to clipboard.')));
}
function abLyrics() {
  const p = NP.lyr && NP.lyr.parsed; if (!p || !p.synced || !NP.selLines.size) { toast(t('Select synced lyric lines first')); return; }
  const idx = [...NP.selLines].sort((a, b) => a - b), a = p.lines[idx[0]].t, last = idx[idx.length - 1];
  const b = p.lines[last + 1] ? p.lines[last + 1].t : P.duration;
  P.ab = { a, b }; P.seek(a); if (!P.playing) P.play(); toast(t('A-B repeat: looping')); npRefreshControls();
}
function npLyricsTime(ct) {
  if (NP.mus) return musLyTime(ct);
  const p = NP.lyr && NP.lyr.parsed; if (!p || !p.synced || NP.tab !== 'lyrics' || !NP.lyBox) return;
  let lo = 0, hi = p.lines.length - 1, idx = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (p.lines[m].t <= ct + 0.15) { idx = m; lo = m + 1; } else hi = m - 1; }
  if (idx === NP.lyrIdx) return; NP.lyrIdx = idx;
  const els = $$('.ln', NP.lyBox); els.forEach((d, i) => d.classList.toggle('on', i === idx));
  if (els[idx]) { const box = NP.lyBox, d = els[idx]; const target = d.offsetTop - box.clientHeight / 2 + d.clientHeight / 2; box.scrollTo({ top: target, behavior: 'smooth' }); }
}
function webSearch(tpl, tr) {
  const q = tpl.replace(/<t>/g, tr.t).replace(/<al>/g, tr.al || '').replace(/<ar>/g, tr.ar || '');
  window.open(S.set.searchEngine + encodeURIComponent(q), '_blank');
}

/* ---------- info ---------- */
function infoRows(tr) {
  const m = [[t('Title'), tr.t], [t('Artist'), tr.ar || '—'], [t('Album'), tr.al || '—'], [t('Album artist'), tr.aa || '—'], [t('Composer'), tr.c || '—'], [t('Genre'), tr.g || '—'], [t('Year'), tr.y || '—'], [t('Track'), tr.tn || '—'], [t('Disc number'), tr.dn || '—'],
  [t('Duration'), fmtTime(tr.d)], [t('Format'), tr.f || '—'], [t('Bitrate'), tr.br ? tr.br + ' kbps' : '—'], [t('Sample rate'), tr.sr ? tr.sr + ' Hz' : '—'], [t('Bits per sample'), tr.bd || '—'], [t('Channels'), tr.ch || '—'], [t('File size'), fmtSize(tr.sz)],
  [t('Play count'), playCount(tr.id)], [t('Date last played'), S.lastPlayed.has(tr.id) ? fmtDateTime(S.lastPlayed.get(tr.id)) : '—'], [t('Date added to library'), fmtDateTime(tr.ad)], [t('Date modified'), fmtDateTime(tr.mt)], [t('Track gain'), tr.tg != null ? tr.tg + ' dB' : (S.rgcache[tr.id] ? S.rgcache[tr.id].tg + ' dB (' + t('calculated') + ')' : '—')], [t('Album gain'), tr.ag != null ? tr.ag + ' dB' : '—'], [t('File address'), tr.p]];
  return m;
}
function npInfo() {
  const tr = P.track; NP.tbody.replaceChildren();
  if (!tr) { NP.tbody.append(emptyState(t('Nothing playing'))); return; }
  NP.tbody.append(h('div', { class: 'pane' }, h('dl', { class: 'infogrid' }, infoRows(tr).map(([k, v]) => [h('dt', null, k), h('dd', null, '' + v)]))));
}

/* ---------- bookmarks / notes (plain text files) ---------- */
async function npNotes() {
  const tr = P.track; NP.tbody.replaceChildren();
  if (!tr) { NP.tbody.append(emptyState(t('Nothing playing'))); return; }
  const r = await api.get('/api/notes/' + tr.id);
  if (!NP.open || NP.tab !== 'notes' || P.track !== tr) return;
  let text = r.text || '';
  const list = h('div', { style: { flex: 1, overflow: 'auto', padding: '4px 18px' } });
  const parse = () => text.split(/\r?\n/).map((l, i) => { const m = l.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/); return { i, raw: l, time: m ? +m[1] * 60 + parseFloat(m[2]) : null, txt: m ? m[3] : l }; }).filter(x => x.raw.trim() && !x.raw.startsWith('#'));
  const save = async () => { await api.put('/api/notes/' + tr.id, { text }); draw(); };
  const draw = () => {
    const rows = parse();
    list.replaceChildren(...rows.map(x => h('div', { class: 'row', style: { position: 'relative', height: 'auto', padding: '8px 4px', borderBottom: '1px solid var(--line)' } },
      x.time != null ? h('button', { class: 'chip on', onclick: () => P.seek(x.time) }, fmtTime(x.time)) : h('span', { class: 'chip' }, '·'),
      h('div', { class: 'txt', style: { whiteSpace: 'pre-wrap' } }, x.txt || t('(no note)')),
      h('button', { class: 'ib', onclick: async () => { const n = await promptBox(t('Edit note'), x.txt); if (n == null) return; const lines = text.split(/\r?\n/); lines[x.i] = (x.time != null ? `[${fmtTime(x.time)}] ` : '') + n; text = lines.join('\n'); save(); } }, ic('pen', 'sm')),
      h('button', { class: 'ib', onclick: () => { const lines = text.split(/\r?\n/); lines.splice(x.i, 1); text = lines.join('\n'); save(); } }, ic('trash', 'sm')))));
    if (!rows.length) list.append(h('div', { class: 'empty', style: { position: 'static', padding: '40px' } }, t('No bookmarks yet. Add one at the current position.')));
  };
  const add = async () => { const n = await promptBox(t('Bookmark or a note') + ` @ ${fmtTime(P.time)}`, '', t('Note (optional)')); if (n == null) return; text = (text.trim() ? text.replace(/\s+$/, '') + '\n' : `# ${tr.t} - ${artistName(tr)}\n`) + `[${fmtTime(P.time)}] ${n}\n`; save(); };
  const tools = h('div', { class: 'actions', style: { padding: '10px 18px' } }, h('button', { class: 'btn primary', onclick: add }, ic('bookmark', 'sm'), t('Add bookmark here')),
    h('button', { class: 'btn', onclick: async () => { const p = await filePicker({ mode: 'save', title: t('Share bookmarks file'), start: S.caps.documents, defaultName: `${tr.t} - bookmarks.txt` }); if (p) { await fetch('/api/save?path=' + encodeURIComponent(p), { method: 'POST', body: text }); toast(t('Done')); } } }, ic('dl', 'sm'), t('Export file')),
    h('button', { class: 'btn', onclick: async () => { const p = await filePicker({ mode: 'file', title: t('Open a bookmarks file'), exts: 'txt', start: S.caps.documents }); if (p) { const r2 = await api.get('/api/readtext?path=' + encodeURIComponent(p)); text = (text.trim() ? text.trim() + '\n' : '') + r2.text; save(); } } }, ic('ul', 'sm'), t('Import file')));
  NP.tbody.append(h('div', { style: { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' } }, tools, list)); draw();
}

/* ---------- artwork viewer ---------- */
function openArtViewer() {
  const tr = P.track; if (!tr) return; const url = artUrl(tr, 0);
  if (!url) return;
  dialog({ title: tr.al || tr.t, cls: 'wide', body: h('div', { style: { textAlign: 'center' } }, h('img', { src: url, style: { maxWidth: '100%', maxHeight: '62vh', borderRadius: '10px' } })), buttons: [{ label: t('Change album art'), run: () => { openTagEditor([tr]); } }, { label: t('Close'), primary: true }] });
}

/* ---------- visualizer ---------- */
function vizLoop() {
  const cv = $('#np canvas.viz'); if (!cv) return;
  const g = cv.getContext('2d');
  let last = 0, col = '';
  const draw = t => {
    if (!NP.open || isLite()) return;
    NP.raf = requestAnimationFrame(draw);
    if (t - last < 33) return; last = t;            // 30 fps is plenty for a spectrum
    const w = cv.clientWidth, hh = cv.clientHeight; if (cv.width !== w) { cv.width = w; cv.height = hh; }
    g.clearRect(0, 0, w, hh);
    const d = P.playing && !document.hidden ? Engine.viz() : null; if (!d) return;
    if (!col || (draw.n = ((draw.n || 0) + 1) % 90) === 0) col = getComputedStyle(document.documentElement).getPropertyValue('--accent');
    const n = 48, bw = w / n; g.fillStyle = col; g.globalAlpha = .9;
    for (let i = 0; i < n; i++) { const v = d[Math.floor(Math.pow(i / n, 1.6) * 180) + 2] / 255; const bh = Math.max(2, v * hh); g.fillRect(i * bw + 1, hh - bh, bw - 2, bh); }
  };
  requestAnimationFrame(draw);
}

/* ---------- adaptive accent ---------- */
function adaptAccent(tr) {
  if (!S.set.accentArt) return;
  const url = tr && artUrl(tr, 64); if (!url) { applyAccent(); return; }
  const img = new Image(); img.onload = () => {
    const c = document.createElement('canvas'); c.width = c.height = 16; const x = c.getContext('2d'); x.drawImage(img, 0, 0, 16, 16);
    const d = x.getImageData(0, 0, 16, 16).data; let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) { const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]); const sat = mx ? (mx - mn) / mx : 0; const w = sat * sat + 0.02; r += d[i] * w; g += d[i + 1] * w; b += d[i + 2] * w; n += w; }
    r = r / n | 0; g = g / n | 0; b = b / n | 0;
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255, dark = document.documentElement.dataset.theme !== 'light';
    const k = dark ? (lum < .45 ? 1.6 : 1) : (lum > .6 ? .7 : 1);
    const cl = v => clamp(Math.round(v * k), 0, 255);
    setAccentColor(`rgb(${cl(r)},${cl(g)},${cl(b)})`, `rgb(${cl(r)},${cl(g)},${cl(b)})`);
  }; img.src = url;
}

/* ---------- mini player bridge ---------- */
let miniWin = null, miniCh = null;
async function openMiniPlayer() {
  if (miniWin && !miniWin.closed) { try { miniWin.focus(); } catch { } return; }
  // Document Picture-in-Picture: a tiny always-on-top window with no browser chrome (Chrome/Edge 116+)
  if (window.documentPictureInPicture && !IS_ELECTRON) {
    try {
      const w = await window.documentPictureInPicture.requestWindow({ width: 340, height: 80 });
      const st = w.document.createElement('style'); st.textContent = 'html,body{margin:0;height:100%;overflow:hidden;background:#161922}iframe{border:0;width:100%;height:100%;display:block}';
      const fr = w.document.createElement('iframe'); fr.src = '/mini.html';
      w.document.head.append(st); w.document.body.append(fr);
      w.document.title = 'Tonada';
      miniWin = w; w.addEventListener('pagehide', () => { if (miniWin === w) miniWin = null; });
      return;
    } catch (e) { console.warn('PiP unavailable', e); }
  }
  miniWin = window.open('/mini.html', 'tonada-mini', 'popup,width=340,height=80');
  if (!miniWin) toast(t('Allow pop-ups to use the mini player'), true);
}
function mirrorMini() {
  if (!miniCh) return;
  const now = Date.now(); if (now - (mirrorMini.t || 0) < 400 && !arguments.length) { }
  mirrorMini.t = now;
  const tr = P.track;
  miniCh.postMessage({ type: 'state', title: tr ? tr.t : '', artist: tr ? artistName(tr) : '', album: tr ? tr.al : '', art: tr && artUrl(tr, 300), playing: P.playing, time: P.time, dur: P.duration, vol: P.vol, fav: !!(tr && S.favorites.has(tr.id)), shuffle: P.shuffle, repeat: P.repeat });
}
function initMiniBridge() {
  miniCh = new BroadcastChannel('tonada');
  miniCh.onmessage = e => {
    const m = e.data;
    if (m.type === 'hello') mirrorMini();
    else if (m.type === 'cmd') ({ toggle: () => P.toggle(), next: () => P.next(), prev: () => P.prev(), seek: () => P.seek(m.v), vol: () => P.setVolume(m.v), fav: toggleFavCur, shuffle: () => P.setShuffle(!P.shuffle), repeat: () => P.cycleRepeat(), focus: () => { try { window.focus(); } catch { } } }[m.cmd] || (() => { }))();
  };
  setInterval(() => { if (P.playing) mirrorMini(); }, 1000);
}
