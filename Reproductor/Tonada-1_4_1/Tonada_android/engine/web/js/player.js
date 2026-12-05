'use strict';
/* Tonada – player: multiple queues, shuffle/repeat modes, crossfade/gapless, sleep timer, A-B repeat, play counting */

const P = {
  di: 0, track: null, playing: false, vol: 0.8, muted: false, transitioning: false,
  listened: 0, counted: false, lastT: 0, fails: 0, stopAfter: null, ab: null, preloaded: null,
  sleep: null, pausedByDevice: false, pausedByMute: false, started: false,
  get q() { return S.queues.list[S.queues.cur] || null; },
  get deck() { return Engine.decks[this.di]; },
  get other() { return Engine.decks[1 - this.di]; },
  get time() { return this.started ? this.deck.el.currentTime || 0 : (this.q ? this.q.time || 0 : 0); },
  get duration() { const d = this.started ? this.deck.el.duration : 0; return isFinite(d) && d > 0 ? d : (this.track ? this.track.d : 0); },
  get repeat() { return S.misc.repeat || 'off'; },
  get shuffle() { return !!S.misc.shuffle; },
  get speed() { return this.track && S.set.perSongSpeed && trackPref(this.track.id).speed || S.misc.speed || 1; },
  get pitch() { return S.misc.pitch || 0; },
};

/* ---------- queue helpers ---------- */
function newQueue(name, key, ids) { return { id: uid(), name, key, ids: ids.slice(), shuf: null, curId: null, time: 0, created: Date.now() }; }
function saveQueues() { KV.set('queues', S.queues, 1500); }
function orderOf(q) {
  if (!q) return [];
  if (!P.shuffle) return q.ids;
  if (!q.shuf || q.shuf.length !== q.ids.length) { const set = new Set(q.ids); const keep = (q.shuf || []).filter(x => set.has(x)); const have = new Set(keep); const rest = q.ids.filter(x => !have.has(x)); q.shuf = keep.concat(shuffleArr(rest)); }
  return q.shuf;
}
function reshuffle(q, firstId) {
  const rest = shuffleArr(q.ids.filter(x => x !== firstId));
  q.shuf = firstId && q.ids.includes(firstId) ? [firstId, ...rest] : rest;
}
function queueTracks(q) { return (q ? q.ids : []).map(id => S.byId.get(id)).filter(Boolean); }

P.getQueue = function (idx) { return S.queues.list[idx]; };
P.ensureQueue = function () {
  if (!S.queues.list.length) { S.queues.list.push(newQueue(t('Queue') + ' 1', 'manual:1', [])); S.queues.cur = 0; }
  return this.q;
};
P.trimQueues = function () {
  while (S.queues.list.length > 20) {
    const cur = this.q;
    let idx = S.queues.list.findIndex(q => q !== cur && !q.ids.length);
    if (idx < 0) idx = S.queues.list.findIndex(q => q !== cur);
    if (idx < 0) break;
    S.queues.list.splice(idx, 1);
    S.queues.cur = S.queues.list.indexOf(cur);
  }
};

/* Play a list of tracks as (or inside) a named queue */
P.playTracks = async function (list, startId, o = {}) {
  list = list.filter(Boolean);
  if (!list.length) return;
  const ids = list.map(x => x.id);
  let q = o.key ? S.queues.list.find(x => x.key === o.key) : null;
  if (q) {
    if (S.set.queueConflict === 'merge') { const have = new Set(q.ids); ids.forEach(i => { if (!have.has(i)) q.ids.push(i); }); }
    else q.ids = ids.slice();
    if (o.name) q.name = o.name;
  } else {
    q = newQueue(o.name || t('Queue'), o.key || 'q:' + uid(), ids);
    S.queues.list.push(q);
  }
  S.queues.cur = S.queues.list.indexOf(q);
  this.trimQueues(); S.queues.cur = S.queues.list.indexOf(q);
  if (o.shuffle != null) { S.misc.shuffle = !!o.shuffle; saveMisc(); bus.emit('shuffle'); }
  let sid = startId && q.ids.includes(startId) ? startId : (this.shuffle ? q.ids[Math.random() * q.ids.length | 0] : q.ids[0]);
  if (this.shuffle) reshuffle(q, sid); else q.shuf = null;
  q.curId = sid; q.time = 0;
  bus.emit('queue');
  await this.loadCurrent(true);
};

P.addToQueue = function (list, where = 'end', qIndex) {
  const ids = list.filter(Boolean).map(x => x.id);
  if (!ids.length) return 0;
  let q = qIndex != null ? S.queues.list[qIndex] : this.ensureQueue();
  if (!q) { q = newQueue(t('Queue') + ' ' + (S.queues.list.length + 1), 'manual:' + uid(), []); S.queues.list.push(q); this.trimQueues(); }
  const have = new Set(q.ids);
  const fresh = ids.filter(i => !have.has(i));
  if (where === 'next' && q.curId && q.ids.includes(q.curId)) {
    // moving already-present tracks to play-next position as well
    const moving = new Set(ids);
    q.ids = q.ids.filter(i => !moving.has(i) || i === q.curId);
    const at = q.ids.indexOf(q.curId) + 1;
    q.ids.splice(at, 0, ...ids.filter(i => i !== q.curId));
    if (q.shuf) { q.shuf = q.shuf.filter(i => !moving.has(i) || i === q.curId); const s = q.shuf.indexOf(q.curId) + 1; q.shuf.splice(s, 0, ...ids.filter(i => i !== q.curId)); }
  } else {
    q.ids.push(...fresh);
    if (q.shuf) q.shuf.push(...fresh);
  }
  if (!q.curId && q.ids.length) { q.curId = q.ids[0]; if (q === this.q) this.loadCurrent(false); }
  bus.emit('queue'); saveQueues();
  return fresh.length || ids.length;
};
P.newQueueWith = function (list, name) {
  const q = newQueue(name || t('Queue') + ' ' + (S.queues.list.length + 1), 'manual:' + uid(), list.map(x => x.id));
  S.queues.list.push(q); this.trimQueues(); q.curId = q.ids[0] || null;
  bus.emit('queue'); saveQueues(); return q;
};
P.removeFromQueue = async function (ids, q = this.q) {
  if (!q) return;
  const set = new Set(ids);
  const wasCur = set.has(q.curId);
  let nextId = null;
  if (wasCur) { const ord = orderOf(q); let i = ord.indexOf(q.curId); while (i < ord.length && set.has(ord[i])) i++; nextId = ord[i] || null; if (!nextId) { i = ord.indexOf(q.curId); while (i >= 0 && set.has(ord[i])) i--; nextId = ord[i] || null; } }
  q.ids = q.ids.filter(i => !set.has(i)); if (q.shuf) q.shuf = q.shuf.filter(i => !set.has(i));
  if (wasCur) { q.curId = nextId; q.time = 0; if (q === this.q) { const was = this.playing; await this.loadCurrent(was && !!nextId); if (!nextId) this.stopAndClear(); } }
  bus.emit('queue'); saveQueues();
};
P.moveInQueue = function (ids, toIndex, q = this.q) {
  const set = new Set(ids), moving = q.ids.filter(i => set.has(i));
  const rest = q.ids.filter(i => !set.has(i));
  const before = q.ids.slice(0, toIndex).filter(i => !set.has(i)).length;
  rest.splice(before, 0, ...moving); q.ids = rest; q.shuf = null;
  if (this.shuffle) reshuffle(q, q.curId);
  bus.emit('queue'); saveQueues();
};
P.removeQueue = function (idx) {
  const q = S.queues.list[idx]; if (!q) return;
  const wasCur = idx === S.queues.cur;
  S.queues.list.splice(idx, 1);
  if (idx < S.queues.cur) S.queues.cur--;
  if (wasCur) { S.queues.cur = clamp(S.queues.cur, 0, Math.max(0, S.queues.list.length - 1)); this.stopAndClear(); this.loadCurrent(false); }
  bus.emit('queue'); saveQueues();
};
P.selectQueue = async function (idx, play) {
  if (idx === S.queues.cur && !play) return;
  this.saveProgress();
  S.queues.cur = idx; bus.emit('queue');
  const q = this.q;
  if (q && q.curId) await this.loadCurrent(!!play, q.time || 0); else { this.stopAndClear(); }
};
P.stopAndClear = function () {
  if (this.started) { this.deck.el.pause(); this.other.el.pause(); }
  this.playing = false; this.track = null; bus.emit('state'); bus.emit('track');
};
P.saveProgress = function () { const q = this.q; if (q && this.started && this.track) { q.time = this.deck.el.currentTime || 0; } saveQueues(); };

/* ---------- loading ---------- */
P.init = async function () {
  if (this.started) return;
  if (this._initP) return this._initP;
  return this._initP = this._init();
};
P._init = async function () {
  await Engine.init(); this.started = true; try { applyAudioPrefs(); } catch (e) { console.warn(e); }
  Engine.decks.forEach((d, i) => {
    d.el.addEventListener('ended', () => { if (i === this.di) this.onEnded(); });
    d.el.addEventListener('error', () => { if (i === this.di) this.onError(d); });
    d.el.addEventListener('play', () => { if (i === this.di) { this.playing = true; bus.emit('state'); } });
    d.el.addEventListener('pause', () => { if (i === this.di && !this.transitioning && !d.el.ended) { this.playing = false; bus.emit('state'); } });
  });
  Engine.setPitch(this.pitch); Engine.setBalance(S.set.balance || 0);
  this.applyVol();
  setInterval(() => this.tick(), 120);
};
P.applyVol = function () {
  if (!Engine.ready) return;
  const v = this.muted ? 0 : this.vol * this.vol;
  Engine.setVolume(v * (this._sleepScale ?? 1));
};
P.setVolume = function (v) {
  const prev = this.vol; this.vol = clamp(v, 0, 1); S.misc.vol = this.vol; saveMisc(); this.applyVol(); bus.emit('volume');
  if (S.set.pauseOnMute && this.vol === 0 && prev > 0 && this.playing) { this.pausedByMute = true; this.pause(); }
  if (S.set.resumeOnUnmute && this.vol > 0 && prev === 0 && this.pausedByMute) { this.pausedByMute = false; this.play(); }
};
P.toggleMute = function () { this.muted = !this.muted; this.applyVol(); bus.emit('volume'); };

function urlFor(tr, tc) { return `/audio/${tr.id}${tc ? '?tc=1' : ''}`; }
P.rgGain = function (tr) {
  const mode = S.set.rgMode; if (mode === 'off' || !tr) return 0;
  const c = S.rgcache[tr.id] || {};
  const tags = S.set.rgPreferTags;
  const val = (tag, cached) => tags ? (tag ?? cached) : (cached ?? tag);
  const tg = val(tr.tg, c.tg), ag = val(tr.ag, c.ag);
  let g;
  if (mode === 'album') g = ag ?? tg;
  else if (mode === 'auto') {
    const q = this.q, ord = orderOf(q), i = ord.indexOf(tr.id);
    const nb = [ord[i - 1], ord[i + 1]].map(x => S.byId.get(x)).filter(Boolean);
    const sameAlbum = tr.al && nb.some(n => n.al === tr.al);
    g = sameAlbum ? (ag ?? tg) : (tg ?? ag);
  } else g = tg;
  if (g == null) return S.set.rgPreampNoRG || 0;
  g += S.set.rgPreamp || 0;
  const pk = (mode === 'album' ? (tr.ap ?? tr.tp) : (tr.tp ?? c.tp));
  if (S.set.rgNoClip && pk) g = Math.min(g, -20 * Math.log10(pk));
  return g;
};
P.ensureRG = async function (tr) {
  if (!tr || S.set.rgMode === 'off' || !S.set.rgAuto) return;
  if (tr.tg != null || (S.rgcache[tr.id] && S.rgcache[tr.id].tg != null)) return;
  try { const r = await analyseReplayGain(tr.id); S.rgcache[tr.id] = r; KV.set('rgcache', S.rgcache, 4000); if (this.track && this.track.id === tr.id) this.deck.setRG(this.rgGain(tr)); }
  catch { }
};

P.prepareDeck = function (deck, tr, start = 0) {
  deck.track = tr; deck.tc = false;
  deck.el.src = urlFor(tr);
  deck.el.playbackRate = this.speedFor(tr); deck.el.preservesPitch = true;
  deck.setRG(this.rgGain(tr));
  if (start > 0) { const set = () => { try { deck.el.currentTime = start; } catch { } }; deck.el.addEventListener('loadedmetadata', set, { once: true }); }
  deck.el.load();
};
P.speedFor = function (tr) { if (!tr) return 1; const ps = S.set.perSongSpeed && trackPref(tr.id).speed; if (ps) return ps; if (S.set.speedLongOnly && tr.d < (S.set.rememberPosMin || 10) * 60) return 1; return S.misc.speed || 1; };

P.loadCurrent = async function (play, start) {
  await this.init();
  const q = this.q; if (!q) return;
  let tr = S.byId.get(q.curId);
  if (!tr) { // skip missing
    const ord = orderOf(q); const next = ord.map(i => S.byId.get(i)).find(Boolean);
    if (!next) { this.stopAndClear(); return; }
    tr = next; q.curId = tr.id;
  }
  const cur = this.deck, oth = this.other;
  this.transitioning = false;
  oth.el.pause(); oth.gain.gain.cancelScheduledValues(0); oth.gain.gain.value = 0;
  cur.gain.gain.cancelScheduledValues(0); cur.gain.gain.value = 1;
  this.track = tr; this.listened = 0; this.counted = false; this.lastT = 0; this.preloaded = null; this.ab = null;
  this.prepareDeck(cur, tr, start ?? 0);
  Engine.setPitch(this.pitch);
  this.applyAdv();
  bus.emit('track'); bus.emit('time', start || 0, tr.d);
  this.updateSession();
  if (play) await this.play(true); else { this.playing = false; bus.emit('state'); }
  this.ensureRG(tr);
};
P.applyAdv = function () {
  if (!Engine.ready) return;
  Engine.setPitch(this.pitch); Engine.setBalance(S.set.balance || 0);
  const d = this.deck; if (d.track) { d.el.playbackRate = this.speedFor(d.track); d.el.preservesPitch = true; }
};
P.setSpeed = function (v, perSong) {
  v = clamp(+v || 1, 0.25, 4);
  if (perSong && this.track && S.set.perSongSpeed) { if (v === 1) delete trackPref(this.track.id).speed; else trackPref(this.track.id).speed = v; savePrefs(); }
  else { S.misc.speed = v; saveMisc(); }
  this.applyAdv(); bus.emit('speed');
};
P.setPitch = function (semi) { S.misc.pitch = clamp(semi, -12, 12); saveMisc(); this.applyAdv(); bus.emit('speed'); };

/* ---------- transport ---------- */
P.play = async function (silentFade) {
  await this.init();
  if (!this.track) { const q = this.ensureQueue(); if (q.curId) await this.loadCurrent(false, q.time); else return; }
  if (S.set.noPlayAtZero && this.vol === 0) { toast(t('Audio volume is 0.')); return; }
  await Engine.ctx.resume();
  this.pausedByDevice = false;
  const fi = S.set.fadeIn || 0;
  if (fi > 0 && !silentFade) { Engine.nodes.master.gain.cancelScheduledValues(0); Engine.nodes.master.gain.value = 0; }
  try { await this.deck.el.play(); } catch (e) { if (e.name !== 'AbortError') console.warn(e); }
  if (fi > 0 && !silentFade) Engine.masterRamp(this.muted ? 0 : this.vol * this.vol, fi);
  else this.applyVol();
  this.playing = !this.deck.el.paused; bus.emit('state');
};
P.pause = function (instant) {
  if (!this.started) return;
  const fo = S.set.fadeOut || 0;
  const doPause = () => { this.deck.el.pause(); this.other.el.pause(); this.transitioning = false; this.playing = false; this.applyVol(); bus.emit('state'); this.saveProgress(); };
  if (fo > 0 && !instant && this.playing) { Engine.masterRamp(0, fo); this.playing = false; bus.emit('state'); setTimeout(doPause, fo * 1000 + 30); }
  else doPause();
};
P.toggle = function () { return this.playing ? this.pause() : this.play(); };
P.seek = function (sec) {
  if (!this.started || !this.track) { if (this.q) { this.q.time = sec; bus.emit('time', sec, this.duration); } return; }
  const d = this.duration || 1e9;
  this.deck.el.currentTime = clamp(sec, 0, d);
  bus.emit('time', this.deck.el.currentTime, d);
};
P.seekBy = function (delta) { this.seek(this.time + delta); };

P.peekNext = function (forAuto = true) {
  const q = this.q; if (!q || !q.curId) return null;
  if (forAuto && this.repeat === 'song') return this.track;
  const ord = orderOf(q), i = ord.indexOf(q.curId);
  let j = i + 1;
  while (j < ord.length && !S.byId.get(ord[j])) j++;
  if (j < ord.length) return S.byId.get(ord[j]);
  if (this.repeat === 'queue' || (!forAuto && false)) { return S.byId.get(ord.find(x => S.byId.get(x))); }
  return null;
};
P.setCurrent = function (tr) { const q = this.q; if (q) { q.curId = tr.id; q.time = 0; } };

/* move to a track (cut or crossfade) using the other deck */
P.advanceTo = async function (tr, xf = 0, autoplay = true) {
  await this.init();
  const q = this.q; if (!q) return;
  this.finishCount(); this.fails = 0;
  const cur = this.deck, oth = this.other;
  if (this.preloaded !== tr.id || oth.track !== tr) { this.prepareDeck(oth, tr, 0); }
  q.curId = tr.id; q.time = 0;
  oth.el.playbackRate = this.speedFor(tr); oth.setRG(this.rgGain(tr));
  const ctx = Engine.ctx;
  oth.gain.gain.cancelScheduledValues(0); cur.gain.gain.cancelScheduledValues(0);
  this.di = 1 - this.di; this.track = tr; this.listened = 0; this.counted = false; this.lastT = 0; this.preloaded = null; this.ab = null;
  this.transitioning = true;
  bus.emit('track'); bus.emit('time', 0, tr.d); this.updateSession(); bus.emit('queue');
  if (xf > 0.05 && autoplay) {
    // real crossfade: the new deck starts silent while the old one keeps playing at full volume; the ramps are
    // scheduled only once the new deck is really playing (it may need a moment to buffer, e.g. on phones)
    oth.gain.gain.value = 0;
    try { await ctx.resume(); await oth.el.play(); } catch (e) { console.warn(e); }
    this.playing = true; bus.emit('state');
    if (this.deck !== oth) return;                       // another jump happened meanwhile
    const rem = isFinite(cur.el.duration) && !cur.el.paused ? (cur.el.duration - cur.el.currentTime) / (cur.el.playbackRate || 1) : xf;
    const fd = clamp(Math.min(xf, rem), 0.25, xf), now = ctx.currentTime;
    const n = 32, up = new Float32Array(n), dn = new Float32Array(n);
    for (let i = 0; i < n; i++) { const k = i / (n - 1); up[i] = Math.sin(k * Math.PI / 2); dn[i] = Math.cos(k * Math.PI / 2); }
    oth.gain.gain.cancelScheduledValues(now); cur.gain.gain.cancelScheduledValues(now);
    oth.gain.gain.setValueCurveAtTime(up, now, fd); cur.gain.gain.setValueCurveAtTime(dn, now, fd);
    setTimeout(() => { if (cur !== this.deck) { cur.el.pause(); cur.gain.gain.cancelScheduledValues(0); cur.gain.gain.value = 0; } if (this.deck === oth) this.transitioning = false; }, fd * 1000 + 80);
  } else {
    oth.gain.gain.value = 1; cur.gain.gain.value = 0; cur.el.pause(); this.transitioning = false;
    if (autoplay) { try { await Engine.ctx.resume(); await oth.el.play(); } catch (e) { console.warn(e); } this.playing = true; bus.emit('state'); }
  }
  this.ensureRG(tr); saveQueues();
};

P.next = async function (auto = false, late = false) {
  const q = this.q; if (!q || !q.ids.length) return;
  if (this.stopAfter && auto && this.track && this.stopAfter === this.track.id) { this.stopAfter = null; bus.emit('stopafter'); this.pause(true); this.deck.el.currentTime = 0; return; }
  if (auto && this.repeat === 'song') { this.deck.el.currentTime = 0; this.finishCount(); this.listened = 0; this.counted = false; this.deck.el.play(); return; }
  if (auto && this.repeat === 'repeatn') {
    S.misc.repeatLeft = (S.misc.repeatLeft ?? S.misc.repeatN ?? 2) - 1;
    if (S.misc.repeatLeft > 0) { this.deck.el.currentTime = 0; this.finishCount(); this.listened = 0; this.counted = false; this.deck.el.play(); bus.emit('repeat'); return; }
    S.misc.repeatLeft = null; S.misc.repeat = 'off'; saveMisc(); bus.emit('repeat');
  }
  const ord = orderOf(q), i = ord.indexOf(q.curId);
  let j = i + 1; while (j < ord.length && !S.byId.get(ord[j])) j++;
  let nextTr = j < ord.length ? S.byId.get(ord[j]) : null;
  if (!nextTr) {
    // end of queue
    if (this.repeat === 'queue' || (!auto && this.repeat !== 'off' && false)) { if (this.shuffle) reshuffle(q, null); nextTr = S.byId.get(orderOf(q).find(x => S.byId.get(x))); }
    else if (!auto) { nextTr = S.byId.get(ord.find(x => S.byId.get(x))); /* manual next at end wraps */ if (!nextTr) return; }
    else return this.queueEnded();
  }
  const pauseAfter = auto && this.repeat === 'pausenext';
  const xf = auto && !late ? (S.set.crossfade || 0) : 0;   // late: the song already ended, it is too late to overlap
  await this.advanceTo(nextTr, pauseAfter ? 0 : xf, !pauseAfter);
  if (pauseAfter) { this.pause(true); }
};
P.queueEnded = async function () {
  const mode = S.set.endOfQueue, q = this.q;
  if (mode === 'repeat') { const ord = orderOf(q); if (this.shuffle) reshuffle(q, null); const first = S.byId.get(orderOf(q)[0]); if (first) return this.advanceTo(first, 0, true); }
  if ((mode === 'nextQueue' || mode === 'resumeNext') && S.queues.list.length > 1) {
    this.saveProgress();
    const idx = (S.queues.cur + 1) % S.queues.list.length; S.queues.cur = idx; bus.emit('queue');
    const nq = this.q;
    if (mode === 'nextQueue') { nq.time = 0; if (nq.ids.length) nq.curId = orderOf(nq)[0]; }
    await this.loadCurrent(true, nq.time || 0); toast(t('Queue changed. Resumed from last position.') .replace(/\.$/, '') + ': ' + nq.name);
    return;
  }
  // stop at the beginning
  const first = S.byId.get(orderOf(q)[0]);
  this.pause(true);
  if (first) { q.curId = first.id; q.time = 0; await this.loadCurrent(false); }
};
P.prev = async function () {
  const q = this.q; if (!q || !q.ids.length) return;
  const pm = S.set.prevMode || (S.set.alwaysPrev ? 'always' : 'restart');
  if (pm === 'restart' && this.time > 10) { this.seek(0); return; }
  if (pm === 'double') { const now = Date.now(); if (!this._prevAt || now - this._prevAt > 2000) { this._prevAt = now; this.seek(0); return; } this._prevAt = 0; }
  const ord = orderOf(q), i = ord.indexOf(q.curId);
  let j = i - 1; while (j >= 0 && !S.byId.get(ord[j])) j--;
  let tr = j >= 0 ? S.byId.get(ord[j]) : null;
  if (!tr) { if (this.repeat === 'queue') tr = S.byId.get(ord[ord.length - 1]); else { this.seek(0); return; } }
  await this.advanceTo(tr, 0, this.playing || true);
};
P.jumpTo = async function (id, q = this.q) {
  const tr = S.byId.get(id); if (!tr || !q) return;
  if (q !== this.q) { S.queues.cur = S.queues.list.indexOf(q); bus.emit('queue'); }
  if (this.started && this.track) { await this.advanceTo(tr, 0, true); } else { q.curId = id; q.time = 0; await this.loadCurrent(true); }
};
P.setRepeat = function (m, n) {
  S.misc.repeat = m; if (m === 'repeatn') { S.misc.repeatN = n || S.misc.repeatN || 2; S.misc.repeatLeft = S.misc.repeatN; } saveMisc(); bus.emit('repeat');
};
P.cycleRepeat = function () {
  const adv = S.misc.repeatAdv;
  const seq = adv ? ['off', 'queue', 'song', 'repeatn', 'pausenext'] : ['off', 'queue', 'song'];
  const i = seq.indexOf(this.repeat);
  this.setRepeat(seq[(i + 1) % seq.length]);
};
P.setShuffle = function (on) {
  S.misc.shuffle = !!on; const q = this.q;
  if (q) { if (on) reshuffle(q, q.curId); else q.shuf = null; }
  saveMisc(); bus.emit('shuffle'); bus.emit('queue'); saveQueues();
};
P.reshuffleNow = function () { const q = this.q; if (q && this.shuffle) { reshuffle(q, q.curId); bus.emit('queue'); } };

/* ---------- events ---------- */
P.onEnded = function () {
  if (this.transitioning && false) return;
  this.finishCount();
  if (S.set.gapless && this._gaplessFired === this.track?.id) { this._gaplessFired = null; return; }
  this.next(true, true);
};
P.onError = async function (deck) {
  const tr = deck.track; if (!tr) return;
  const code = deck.el.error && deck.el.error.code;
  if (!deck.tc && (code === 3 || code === 4)) {
    deck.tc = true; const was = !deck.el.paused || this.playing; const pos = deck.el.currentTime || 0;
    deck.el.src = urlFor(tr, true); deck.el.load();
    if (pos > 0) deck.el.addEventListener('loadedmetadata', () => { try { deck.el.currentTime = pos; } catch { } }, { once: true });
    if (was) try { await deck.el.play(); } catch { }
    return;
  }
  this.fails++;
  toast(`${t('Cannot play')}: ${tr.t}`, true);
  if (this.fails < 4 && this.playing) setTimeout(() => this.next(true), 600); else { this.playing = false; bus.emit('state'); }
};
P.finishCount = function () { /* counted on the fly in tick */ };

P.tick = function () {
  if (!this.started) return;
  const d = this.deck, el = d.el;
  const dur = el.duration, ct = el.currentTime;
  if (this.track && isFinite(ct)) {
    if (!el.paused) {
      const delta = ct - this.lastT;
      if (delta > 0 && delta < 1.5) this.listened += delta / (el.playbackRate || 1);
    }
    this.lastT = ct;
    if (!this.counted && this.track) {
      const m = S.set.playedMode, v = S.set.playedValue, total = isFinite(dur) && dur > 0 ? dur : this.track.d;
      const need = m === 'percent' ? Math.max(5, total * v / 100) : v;
      if (this.listened >= Math.min(need, Math.max(5, total - 1))) { this.counted = true; recordPlay(this.track.id); bus.emit('played', this.track); }
    }
    // A-B repeat
    if (this.ab && this.ab.b != null && ct >= this.ab.b) el.currentTime = this.ab.a || 0;
    if (!el.paused) bus.emit('time', ct, isFinite(dur) && dur > 0 ? dur : this.track.d);
  }
  // pre-load + gapless / crossfade
  if (this.playing && isFinite(dur) && dur > 0 && !this.ab && this.repeat !== 'song') {
    const remain = (dur - ct) / (el.playbackRate || 1);
    const next = (this.repeat === 'pausenext' || (this.stopAfter && this.track && this.stopAfter === this.track.id)) ? null : this.peekNext(true);
    const xf = S.set.crossfade || 0;
    if (next && !this.transitioning && remain < 25 && this.preloaded !== next.id && next.id !== (this.track && this.track.id)) { this.prepareDeck(this.other, next, 0); this.preloaded = next.id; }
    if (next && !this.transitioning && next.id !== this.track.id && this.repeat !== 'repeatn') {
      const lead = xf > 0 ? xf + 0.3 : (S.set.gapless ? 0.06 : -1);   // +0.3 s: time for the next deck to start
      if (lead >= 0 && remain <= lead + 0.02 && remain > 0) {
        this._gaplessFired = this.track.id;
        this.next(true);
      }
    }
  }
  // sleep timer
  if (this.sleep) this.sleepTick(ct, dur);
  // periodic progress save
  if (this.playing && (Date.now() - (this._saved || 0) > 5000)) { this._saved = Date.now(); const q = this.q; if (q) { q.time = ct; saveQueues(); } }
};

/* ---------- sleep timer ---------- */
P.setSleep = function (cfg) {
  // cfg: {kind:'min'|'clock'|'songs'|'after', value, fade}
  if (!cfg) { this.sleep = null; this._sleepScale = 1; this.applyVol(); bus.emit('sleep'); return; }
  const s = { ...cfg, start: Date.now() };
  if (cfg.kind === 'min') s.endAt = Date.now() + cfg.value * 60000;
  else if (cfg.kind === 'clock') { const [hh, mm] = cfg.value.split(':').map(Number); const d = new Date(); d.setHours(hh, mm, 0, 0); if (d <= new Date()) d.setDate(d.getDate() + 1); s.endAt = +d; }
  else if (cfg.kind === 'songs') { s.left = cfg.value; s.last = this.track && this.track.id; }
  else if (cfg.kind === 'after') { s.left = 1; s.last = this.track && this.track.id; if (cfg.targetId) { s.kind = 'afterId'; s.targetId = cfg.targetId; } }
  this.sleep = s; bus.emit('sleep');
  const hist = S.misc.sleepHist ||= [];
  const sig = JSON.stringify([cfg.kind, cfg.value, cfg.targetId || '']);
  if (cfg.kind !== 'after' || !cfg.targetId) { S.misc.sleepHist = [{ ...cfg, sig }, ...hist.filter(x => x.sig !== sig)].slice(0, 6); saveMisc(); }
};
P.sleepTick = function (ct, dur) {
  const s = this.sleep; if (!s) return;
  const fadeSec = 20;
  let scale = 1, fire = false;
  if (s.kind === 'min' || s.kind === 'clock') {
    const left = (s.endAt - Date.now()) / 1000;
    if (left <= 0) fire = true; else if (s.fade && left < fadeSec) scale = left / fadeSec;
  } else if (s.kind === 'songs' || s.kind === 'after' || s.kind === 'afterId') {
    if (s.kind === 'songs' && this.track && s.last !== this.track.id) { s.last = this.track.id; s.left--; bus.emit('sleep'); }
    const isLast = s.kind === 'afterId' ? (this.track && this.track.id === s.targetId) : s.left <= 1;
    if (isLast && isFinite(dur) && dur > 0) {
      const remain = dur - ct;
      if (s.fade && remain < 15) scale = Math.max(0, remain / 15);
      if (remain < 0.25 || el_ended(this)) fire = true;
    }
    if (s.kind === 'songs' && s.left <= 0) fire = true;
  }
  if (scale !== (this._sleepScale ?? 1)) { this._sleepScale = scale; this.applyVol(); }
  if (fire) {
    const end = s.end || 'pause';
    this.sleep = null; this._sleepScale = 1; this.pause(true); setTimeout(() => this.applyVol(), 100); bus.emit('sleep');
    toast(t('Stopped by sleep timer.'));
    if (end === 'quit' || (end === 'pause' && document.visibilityState === 'hidden' && S.set.sleepQuit !== false)) { KV.flushAll(); api.post('/api/quit').catch(() => { }); }
    else if (end === 'sleep' || end === 'shutdown') sleepPower(end);
  }
};
function el_ended(p) { return p.deck.el.ended; }
/* sleep timer, end action: put the computer to sleep / shut it down (Windows). Shutdown has a 30 s grace period that can be cancelled. */
async function sleepPower(kind) {
  try { await KV.flushAll(); await api.post('/api/power', { action: kind }); } catch (e) { toast(e.message || t('Not available'), true); return; }
  if (kind !== 'shutdown') return;
  let left = 30, tm = null;
  const lab = h('b', null, left + ' s');
  const d = dialog({ title: t('Shutting down the computer'), body: h('p', { style: { color: 'var(--fg2)' } }, t('The sleep timer is shutting down this computer in'), ' ', lab), onClose: () => clearInterval(tm), dismiss: false,
    buttons: [{ label: t('Cancel shutdown'), primary: true, run: () => { api.post('/api/power', { action: 'cancel' }).catch(() => { }); toast(t('Shutdown cancelled')); } }] });
  tm = setInterval(() => { lab.textContent = Math.max(0, --left) + ' s'; if (left <= -5) d.close(); }, 1000);
}

/* ---------- Media Session / system integration ---------- */
P.updateSession = function () {
  if (!('mediaSession' in navigator)) return;
  const tr = this.track;
  if (!tr) { navigator.mediaSession.metadata = null; return; }
  const art = S.set.loadArt && (tr.art === 1 || S.set.folderArt) ? [{ src: new URL(artUrl(tr, 512), location.href).href, sizes: '512x512', type: 'image/jpeg' }] : [];
  try { navigator.mediaSession.metadata = new MediaMetadata({ title: tr.t, artist: tr.ar || '', album: tr.al || '', artwork: art }); } catch { }
  document.title = `${tr.t} – ${tr.ar || 'Tonada'}`;
};
P.setupSession = function () {
  if (!('mediaSession' in navigator)) return;
  const ms = navigator.mediaSession;
  let presses = 0, timer = null;
  const multi = (single) => {
    if (!S.set.multiPress) return single();
    presses++; clearTimeout(timer);
    timer = setTimeout(() => {
      const n = presses; presses = 0;
      const act = n >= 3 ? S.set.pressTriple : n === 2 ? S.set.pressDouble : 'toggle';
      if (n >= 4) return this.seekBy(S.set.ffSec);
      ({ toggle: () => single(), next: () => this.next(), prev: () => this.prev(), ff: () => this.seekBy(S.set.ffSec), none: () => { } }[act] || single)();
    }, S.set.multiPressDelay || 400);
  };
  const set = (a, f) => { try { ms.setActionHandler(a, (...x) => { if (S.set.ignoreMediaSession) return; return f(...x); }); } catch { } };
  set('play', () => multi(() => this.play()));
  set('pause', () => multi(() => this.pause()));
  set('stop', () => this.pause(true));
  set('nexttrack', () => S.set.nextPrevFF ? this.seekBy(S.set.ffSec) : this.next());
  set('previoustrack', () => S.set.nextPrevFF ? this.seekBy(-S.set.rwSec) : this.prev());
  set('seekforward', e => this.seekBy(e.seekOffset || S.set.ffSec));
  set('seekbackward', e => this.seekBy(-(e.seekOffset || S.set.rwSec)));
  set('seekto', e => this.seek(e.seekTime));
  bus.on('state', () => { ms.playbackState = this.playing ? 'playing' : 'paused'; });
  bus.on('time', (ct, d) => { if (!this._psT || Date.now() - this._psT > 1000) { this._psT = Date.now(); try { ms.setPositionState({ duration: d || 0, position: Math.min(ct, d || 0), playbackRate: this.speed }); } catch { } } });
  // output device changes (headset / bluetooth connect & disconnect)
  let count = null;
  const check = async () => {
    const outs = await Engine.outputs(); const n = outs.length;
    if (count != null && n < count && S.set.pauseOnDisconnect && this.playing) { this.pausedByDevice = true; this.pause(true); toast(t('Paused: output device disconnected')); }
    if (count != null && n > count && S.set.resumeOnConnect && this.pausedByDevice) { this.pausedByDevice = false; this.play(); }
    count = n;
  };
  try { navigator.mediaDevices.addEventListener('devicechange', check); check(); } catch { }
};

/* ---------- stats ---------- */
P.stopAfterThis = function () { this.stopAfter = this.track ? (this.stopAfter === this.track.id ? null : this.track.id) : null; bus.emit('stopafter'); toast(this.stopAfter ? t('Tonada will stop after current song.') : t('Cancelled')); };
