/* Tonada for Android: "Reproducir en…" – the paired PC as a second playback device, Spotify-Connect style.
   Injected after tonada-mobile.js. Music plays on ONE device at a time:
     · phone active: the unchanged player; if the phone starts playing, the PC is paused.
     · PC active:    the bottom bar shows the PC's song and progress (drag it to seek the PC), the notification and the
                     volume keys drive the PC, taps on songs play them on the PC, and the phone stays silent.
   The encrypted connection lives in Kotlin (RemoteModel); it pushes state through window.__tnRC and takes commands through
   window.TonadaAndroid.rc(). No file of the PC interface is edited.
   Besides the PC, any OTHER phone linked to the same PC can be the device (docs/PROTOCOL.md §6.4): its state arrives through
   __tnRC('peer') and commands go out through TonadaAndroid.rcPeer(did, cmd, json). */
(function () {
  'use strict';
  const N = () => window.TonadaAndroid || null;
  const es = () => typeof LANG !== 'undefined' && LANG === 'es';
  const L = (a, b) => (es() ? a : b);
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { } },
  };
  const say = s => { try { toast(s); } catch (e) { const n = N(); if (n) try { n.toast(s); } catch (e2) { } } };
  // a command for the PC (tgt = '') or for another phone (tgt = its device id)
  const callTo = (tgt, cmd, args) => {
    const n = N(); if (!n) return;
    try { if (tgt) n.rcPeer(tgt, cmd, JSON.stringify(args || {})); else n.rc(cmd, JSON.stringify(args || {})); } catch (e) { }
  };
  const call = (cmd, args) => callTo(TC.tgt, cmd, args);
  const cl = (v, a, b) => Math.min(b, Math.max(a, v));

  /* ------------------------------------------------------------------ state (data only, usable before the UI exists) */
  // Every other device has a "source" {s: state, raw, rx, q: queue, art, name, last}. TC.s / raw / rx / q / art always mean the
  // source of the CURRENT target (the PC, or the peer phone TC.tgt), so the rest of the file does not care which one it is.
  const PEER_STALE = 55000;
  const mkSrc = name => ({ s: null, raw: null, rx: 0, q: null, art: {}, name: name || '', last: Date.now() });
  const TC = { did: '', onlineAt: 0, localStart: 0, paired: false, name: '', status: 'OFF', detail: '', active: 'phone', tgt: '', pcSrc: mkSrc(), peers: {}, cur: null, ready: false, preMute: 0.5, lock: 0, bypass: 0 };
  TC.cur = TC.pcSrc;
  for (const k of ['s', 'raw', 'rx', 'q', 'art']) Object.defineProperty(TC, k, { get() { return TC.cur[k]; }, set(v) { TC.cur[k] = v; } });
  const peerSrc = (did, name) => { let x = TC.peers[did]; if (!x) { x = TC.peers[did] = mkSrc(name); x.did = did; } return x; };
  const tIcon = () => (TC.tgt ? 'phone' : 'monitor');
  // right after WE change who is playing, a state the PC sent a moment before must not be taken as "the PC started"
  const lockSwitch = () => { TC.lock = Date.now(); };
  const locked = () => Date.now() - TC.lock < 3500;
  const pcName = () => (TC.tgt ? TC.cur.name || L('Teléfono', 'Phone') : TC.name || 'PC');
  const srcName = (src, did) => (did ? src.name || L('Teléfono', 'Phone') : TC.name || 'PC');
  // commands the PC sends to THIS phone run on the phone's own player: they must not be re-routed back to the PC
  const pcMode = () => TC.active === 'pc' && !TC.bypass;
  const PLAYING = new Set(['play', 'toggle', 'playTracks', 'next', 'prev', 'jump']);
  // a command that makes this phone play means the phone is now the device
  window.__tnDevEnter = m => { TC.bypass++; if (m && PLAYING.has(m.c) && TC.active === 'pc') setActive('phone', true); };
  window.__tnDevLeave = () => { TC.bypass = Math.max(0, TC.bypass - 1); };
  const srcOnline = (src, did) => !!(TC.paired && TC.status === 'ONLINE' && src.s && !src.s.off && (!did || Date.now() - src.last < PEER_STALE));
  const connected = () => srcOnline(TC.cur, TC.tgt);
  const phonePlaying = () => typeof P !== 'undefined' && !!P.playing;
  const livePosOf = src => {
    const s = src.s; if (!s) return 0;
    if (!s.playing || s.off) return s.pos || 0;
    const p = (s.pos || 0) + (Date.now() - src.rx) / 1000 * (s.speed || 1);
    return s.dur > 0 ? Math.min(p, s.dur) : p;
  };
  const livePos = () => livePosOf(TC.cur);
  const curPc = () => (TC.s && TC.s.cur) || null;
  const ref = tr => { const e = rEnt(tr); return { k: e.k, a: e.a, d: e.d }; };

  window.__tnRC = function (kind, o) {
    try {
      if (kind === 'conn') {
        const was = TC.status; if (o.status === 'ONLINE' && was !== 'ONLINE') TC.onlineAt = Date.now(); TC.paired = !!o.paired; TC.status = o.status; TC.detail = o.detail || ''; if (o.name) TC.name = o.name;
        if (TC.ready && TC.paired && o.status === 'ONLINE' && was !== 'ONLINE') { setTimeout(hostPubAll, 600); setTimeout(() => callTo('*', 'sync'), 900); }
        if (!TC.paired) { if (TC.active === 'pc') setActive('phone', true); TC.pcSrc = mkSrc(); TC.peers = {}; TC.cur = TC.pcSrc; }
      } else if (kind === 'state') {
        const src = TC.pcSrc, prev = src.raw; src.raw = o; src.s = o; src.rx = Date.now() - (o.age || 0); src.last = Date.now(); if (o.name) TC.name = o.name;
        if (!o.off && pinfo.room) store.set('tn.hadpc', pinfo.room);
        onRemoteState('', prev, o);
      } else if (kind === 'pcmd') { window.__tnPC && window.__tnPC(o); return; }
      else if (kind === 'peer') onPeerMsg(o);
      else if (kind === 'queue') { TC.pcSrc.q = o; if (!TC.tgt) bus.emit('rqueue'); }
      else if (kind === 'art') { const a = TC.pcSrc.art; a[o.k] = o.d; const ks = Object.keys(a); if (ks.length > 14) delete a[ks[0]]; }
      render();
    } catch (e) { console.warn('tonada-connect', e); }
  };

  /** Another phone linked to the same PC (docs/PROTOCOL.md §6.4): its state, queue, art, answers and presence. */
  function onPeerMsg(m) {
    const did = String(m.did || ''); if (!did) return;
    if (m.ts && Math.abs(Date.now() - m.ts) > 300000) return;           // stale or replayed
    const src = peerSrc(did, m.dn ? String(m.dn).slice(0, 40) : '');
    if (m.dn) src.name = String(m.dn).slice(0, 40);
    src.last = Date.now() - (m.age || 0);
    if (m.t === 'pstate') { const prev = src.raw; src.raw = m; src.s = m; src.rx = src.last; onRemoteState(did, prev, m); }
    else if (m.t === 'pqueue') { src.q = m; if (TC.tgt === did) bus.emit('rqueue'); }
    else if (m.t === 'part') { src.art[m.k] = m.d ? 'data:image/jpeg;base64,' + String(m.d).replace(/-/g, '+').replace(/_/g, '/') : ''; const ks = Object.keys(src.art); if (ks.length > 14) delete src.art[ks[0]]; }
    else if (m.t === 'pack') peerAck(did, src, m);
  }
  /** a phone answered one of OUR commands with an error */
  function peerAck(did, src, m) {
    if (m.ok) { if (m.miss > 0) say(srcName(src, did) + ': ' + m.miss + L(' canciones no están ahí', ' songs are not there')); return; }
    const why = { notfound: L('esa música no está en ese teléfono', 'that music is not on that phone'), noqueue: L('no tiene cola', 'it has no queue'), nopage: L('Tonada no está abierta', 'Tonada is not open'), busy: L('aún se está iniciando', 'it is still starting') }[m.err] || (m.err || '');
    say(srcName(src, did) + ': ' + why);
    const h0 = TC.hand;
    if (m.err === 'notfound' && h0 && h0.tgt === did && Date.now() - h0.t < 10000 && TC.active === 'pc' && TC.tgt === did) {
      TC.hand = null;
      if (h0.fromRemote) { setActive('pc', true, h0.oldTgt); if (h0.playing) callTo(h0.oldTgt, 'play'); }   // the old device carries on
      else { setActive('phone', true); if (h0.playing) { try { P.play(); } catch (e) { } } }
    }
  }

  /* ------------------------------------------------------------------ commands to the PC */
  const ok = () => { if (connected()) return true; say(TC.tgt ? L('"' + pcName() + '" no está conectado', '"' + pcName() + '" is not connected') : L('El PC no está conectado', 'The PC is not connected')); return false; };
  // optimistic update: the bar answers at once, the PC's own state confirms it a moment later
  function optOn(src, patch) {
    const s = src.s; if (!s) return;
    src.s = Object.assign({}, s, { pos: livePosOf(src) }, patch); src.rx = Date.now();
    render(); pushMedia();
  }
  const opt = patch => optOn(TC.cur, patch);
  let vt = 0, vv = 0;
  const pc = {
    play() { if (!ok()) return; lockSwitch(); opt({ playing: true }); call('play'); },
    pause(quiet) { if (!quiet) { if (!ok()) return; } else if (!connected()) return; lockSwitch(); opt({ playing: false }); call('pause'); },
    toggle() { if (!ok()) return; TC.s && TC.s.playing ? pc.pause() : pc.play(); },
    next() { if (ok()) call('next'); },
    prev() { if (ok()) call('prev'); },
    seek(sec) { if (!ok()) return; const d = TC.s.dur || 0; sec = cl(+sec || 0, 0, d || 1e9); opt({ pos: sec }); call('seek', { pos: sec }); },
    seekBy(d) { pc.seek(livePos() + d); },
    vol(v) {
      if (!ok()) return; v = cl(+v || 0, 0, 1); opt({ vol: v, muted: false }); vv = v;
      if (!vt) vt = setTimeout(() => { vt = 0; call('vol', { v: vv }); }, 90);
    },
    mute() { const s = TC.s; if (!s || !ok()) return; if (s.vol > 0) { TC.preMute = s.vol; pc.vol(0); } else pc.vol(TC.preMute || 0.5); },
    shuffle(on) { if (!ok()) return; opt({ shuffle: !!on }); call('shuffle', { on: !!on }); },
    repeat(m) {
      if (!ok()) return; const s = TC.s;
      if (!m) m = { off: 'all', all: 'one', one: 'off' }[s.repeat || 'off'];
      opt({ repeat: m }); call('repeat', { m });
    },
    fav() { if (!ok() || !curPc()) return; const on = !TC.s.fav; opt({ fav: on }); call('fav', { on }); },
    jump(i, k) { if (ok()) { call('jump', { i, k }); } },
    volKey(dir) { // hardware volume keys (Kotlin asks for this only while the PC is the device)
      if (!connected()) return; pc.vol((TC.s.vol || 0) + dir * 0.05); say(L('Volumen de ', 'Volume of ') + pcName() + ': ' + Math.round(TC.s.vol * 100) + '%');
    },
  };

  /* ------------------------------------------------------------------ choosing the device */
  /** v = 'phone' (this phone) or 'pc' (a remote device: the PC when tgt is '', otherwise the other phone with device id tgt) */
  function setActive(v, silent, tgt) {
    if (v === 'pc' && !TC.paired) v = 'phone';
    lockSwitch();
    TC.active = v; TC.tgt = v === 'pc' ? (tgt || '') : '';
    TC.cur = TC.tgt ? peerSrc(TC.tgt) : TC.pcSrc;
    store.set('tn.dev', v); store.set('tn.dev.t', TC.tgt);
    window.__tnPcMode = v === 'pc';
    document.documentElement.classList.toggle('rc-pc', v === 'pc');
    const n = N(); if (n) try { n.rcActive(v === 'pc'); } catch (e) { }
    lastMedia = '';
    if (v === 'pc') pushMedia(); else { if (window.__tnPushLocal) window.__tnPushLocal(); }
    render();
  }

  function phoneSnap() {
    try { const s = window.__tnSnapshot && window.__tnSnapshot(); return s ? JSON.parse(s) : null; } catch (e) { return null; }
  }
  /** queue + position of a remote device, in the shape __tnPlayEnts / playTracks take */
  function srcSnap(src) {
    const s = src.s, cur = s && s.cur, q = src.q; if (!cur) return null;
    const items = []; let start = 0;
    if (q && q.cur - q.off >= 0 && q.cur - q.off < q.items.length && q.items[q.cur - q.off].k === cur.k) {
      for (const e of q.items) items.push({ k: e.k, a: e.a, d: e.d });
      start = q.cur - q.off;
    } else items.push({ k: cur.k, a: cur.a, d: cur.d });
    return { items, start, pos: livePosOf(src), name: (q && q.name) || '' };
  }

  /** The music moves to a remote device (the PC when did is '', else another phone): same song, same second. Works from this
      phone or from another remote device. */
  function toRemote(did) {
    did = did || '';
    if (TC.active === 'pc' && TC.tgt === did) return;
    const dst = did ? peerSrc(did) : TC.pcSrc;
    if (!srcOnline(dst, did)) { say(did ? L('"' + srcName(dst, did) + '" no está conectado', '"' + srcName(dst, did) + '" is not connected') : L('El PC no está conectado', 'The PC is not connected')); return; }
    const fromRemote = TC.active === 'pc', oldTgt = TC.tgt, oldSrc = TC.cur;
    let snap, wasPlaying;
    if (fromRemote) { snap = srcSnap(oldSrc); wasPlaying = !!(oldSrc.s && oldSrc.s.playing); } else { snap = phoneSnap(); wasPlaying = phonePlaying(); }
    const cur = dst.s && dst.s.cur;
    setActive('pc', false, did);
    TC.hand = { t: Date.now(), playing: wasPlaying, fromRemote, tgt: did, oldTgt };
    if (snap && (wasPlaying || !cur)) {
      callTo(did, 'playTracks', { items: snap.items.map(e => ({ k: e.k, a: e.a, d: e.d })), start: snap.start | 0, pos: snap.pos || 0, play: !!wasPlaying, name: snap.name || (fromRemote ? srcName(oldSrc, oldTgt) : L('Desde el teléfono', 'From the phone')) });
      if (wasPlaying) optOn(dst, { playing: true });
    }
    if (fromRemote) { lockSwitch(); callTo(oldTgt, 'pause'); optOn(oldSrc, { playing: false }); } else local.pause();
    say(L('Sonando en ', 'Playing on ') + srcName(dst, did));
  }
  const toPc = () => toRemote('');

  /** What plays on the remote device continues on this phone (same song, same second) and the remote device is paused. */
  function toPhone() {
    if (TC.active === 'phone') return;
    const tgt = TC.tgt, src = TC.cur, s = src.s, snap0 = srcSnap(src), nm = pcName();
    if (!connected() || !snap0) { setActive('phone'); return; }
    const wasPlaying = !!s.playing;
    setActive('phone');
    let r = 'err';
    try { r = window.__tnPlayEnts(JSON.stringify({ items: snap0.items, start: snap0.start, pos: snap0.pos, play: wasPlaying, name: snap0.name || nm })); } catch (e) { }
    if (String(r).startsWith('ok:')) {
      lockSwitch(); callTo(tgt, 'pause'); optOn(src, { playing: false });
      const miss = parseInt(String(r).slice(3), 10) || 0;
      say(miss > 0 ? L('Sonando en el teléfono (' + miss + ' canciones no están aquí)', 'Playing on the phone (' + miss + ' songs are not here)') : L('Sonando en el teléfono', 'Playing on the phone'));
    } else {
      setActive('pc', true, tgt);
      say(L('Esa música no está en el teléfono', 'That music is not on the phone'));
    }
  }

  /** a remote device (key '' = the PC, else a phone's device id) published its state */
  function onRemoteState(key, prev, now) {
    if (!TC.ready) return;
    if (TC.active === 'pc' && TC.tgt === key) {
      if (now.off) { const nm = pcName(); setActive('phone', true); say(L(nm + ' se desconectó. Vuelves a este teléfono.', nm + ' went offline. Back on this phone.')); return; }
      if (phonePlaying()) local.pause();           // the phone must stay silent while a remote device is the device
      pushMedia();
    } else if (prev && !prev.playing && now.playing && !now.off && phonePlaying()) {
      // somebody pressed play on another device: only one device may play, the latest one wins.
      // Two devices that start at (almost) the same moment must not both yield: the PC wins, between phones the higher id wins.
      if (Date.now() - TC.localStart < 2000 && key && TC.did && key < TC.did) return;
      if (!locked()) yieldTo(key);
      else setTimeout(() => {          // our own switch was a moment ago (its states may be stale): decide when the dust settles
        const src = key ? TC.peers[key] : TC.pcSrc;
        if (src && src.s && src.s.playing && !src.s.off && phonePlaying() && !locked() && !(TC.active === 'pc' && TC.tgt === key)) yieldTo(key);
      }, Math.max(100, 3500 - (Date.now() - TC.lock) + 150));
    }
  }
  function yieldTo(key) { lockSwitch(); local.pause(); setActive('pc', false, key); say(L('Ahora suena en ', 'Now playing on ') + pcName()); }

  /* ------------------------------------------------------------------ the phone's own player, reroutable */
  const orig = {};
  const local = { pause() { try { if (orig.pause) orig.pause.call(P, true); else P.pause(true); } catch (e) { } } };

  function install() {
    const sw = (name, fn) => {
      const o = P[name]; if (typeof o !== 'function') return; orig[name] = o;
      P[name] = function () { return pcMode() ? fn.apply(this, arguments) : o.apply(this, arguments); };
    };
    sw('play', () => Promise.resolve());                       // nothing may start on the phone
    sw('pause', () => { pc.pause(true); });
    sw('toggle', () => { pc.toggle(); return Promise.resolve(); });
    sw('next', () => { pc.next(); return Promise.resolve(); });
    sw('prev', () => { pc.prev(); return Promise.resolve(); });
    sw('seek', sec => { pc.seek(sec); });
    sw('seekBy', d => { pc.seekBy(d); });
    sw('setVolume', v => { pc.vol(v); });
    sw('toggleMute', () => { pc.mute(); });
    sw('setShuffle', on => { pc.shuffle(on); });
    sw('cycleRepeat', () => { pc.repeat(); });
    sw('setRepeat', m => { pc.repeat({ queue: 'all', song: 'one' }[m] || 'off'); });
    sw('playTracks', async (list, startId, o) => { await playOnPc(list, startId, o); });
    sw('addToQueue', (list, where) => enqueueOnPc(list, where));
    const fav = window.toggleFavCur;
    if (typeof fav === 'function') window.toggleFavCur = function () { return pcMode() ? pc.fav() : fav.apply(this, arguments); };
    // ONE Now Playing screen: while the PC / another phone is the player, the normal screen (mus.js) shows ITS song, queue and controls (RV)
    RV.provider = () => {
      if (!pcMode()) return null;
      return { cur: curPc(), playing: !!(TC.s && TC.s.playing && connected()), name: pcName(), did: TC.tgt || 'pc', kind: TC.tgt ? 'phone' : 'pc', s: TC.s, dur: (TC.s && TC.s.dur) || 0, pos: livePos, q: TC.q, online: connected(), art: c => (c && TC.art[c.k]) || '', jump: (i, k) => pc.jump(i, k) };
    };
    // when the phone starts to play while the PC plays, the PC stops
    let wasLP = false;
    bus.on('state', () => {
      const rising = P.playing && !wasLP; wasLP = !!P.playing; if (rising) TC.localStart = Date.now();       // only when THIS phone starts playing, not on every event while it plays
      if (TC.active === 'phone' && rising && !locked()) {
        if (connected() && TC.s.playing) { lockSwitch(); call('pause'); opt({ playing: false }); }
        for (const [did, src] of Object.entries(TC.peers)) {      // the same for every other phone that is playing
          if (src.s && src.s.playing && srcOnline(src, did)) { lockSwitch(); callTo(did, 'pause'); optOn(src, { playing: false }); }
        }
      }
      if (TC.active === 'pc' && P.playing && !TC.bypass) local.pause();
      else if (TC.active === 'pc' && P.playing && TC.bypass) { setActive('phone', true); }   // the PC asked this phone to play: it becomes the device
      hostSched();
      render();
    });
  }

  async function playOnPc(list, startId, o) {
    list = (list || []).filter(Boolean); if (!list.length || !ok()) return;
    let i = startId ? list.findIndex(x => x.id === startId) : -1; if (i < 0) i = 0;
    const off = cl(i - 100, 0, Math.max(0, list.length - 300)), win = list.slice(off, off + 300);
    call('playTracks', { items: win.map(ref), start: i - off, pos: 0, play: true, name: (o && o.name) || L('Desde el teléfono', 'From the phone') });
    opt({ playing: true });
    say(L('Reproduciendo en ', 'Playing on ') + pcName());
  }
  function enqueueOnPc(list, where) {
    list = (list || []).filter(Boolean); if (!list.length || !ok()) return 0;
    call('enqueue', { items: list.slice(0, 300).map(ref), where: where === 'next' ? 'next' : 'end' });
    return list.length;
  }

  /* ------------------------------------------------------------------ notification / headset buttons / lock screen */
  let lastMedia = '', lastPos = 0, lastPosAt = 0;
  // Only sends when something other than the ticking position changed, or the position jumped (seek, new song, drift)
  /** the sharpest cover for the remote song: the same song's cover from THIS phone's library (up to `px`), else the 256 px one the other device sent */
  function remoteCover(c, px, abs) {
    if (!c) return '';
    try { const tr = RV.locate(c); const u = tr && artUrl(tr, px); if (u) return abs ? new URL(u, location.href).href : u; } catch (e) { }
    return TC.art[c.k] || '';
  }
  function pushMedia() {
    const n = N(); if (!n || TC.active !== 'pc') return;
    const s = TC.s, c = s && s.cur, pos = livePos(), playing = !!(s && s.playing && !s.off);
    const sig = JSON.stringify([c ? c.k : '', c ? c.t : '', c ? c.ar : '', c ? c.al : '', c ? (remoteCover(c, 512, true) || '').slice(0, 60) : 0, playing, s ? s.dur : 0, s ? (s.speed || 1) : 1, pcName(), TC.status === 'ONLINE']);
    const expected = lastPos + (playing ? (Date.now() - lastPosAt) / 1000 : 0);
    if (sig === lastMedia && Math.abs(pos - expected) < 2.5) return;
    lastMedia = sig; lastPos = pos; lastPosAt = Date.now();
    try {
      n.media(JSON.stringify({
        title: c ? c.t : '', artist: c ? c.ar : '', album: c ? c.al : '', art: remoteCover(c, 512, true), playing,
        pos, dur: s ? s.dur : 0, rate: s ? (s.speed || 1) : 1, has: !!c, remote: true, sub: L('Sonando en ', 'Playing on ') + pcName(),
      }));
    } catch (e) { }
  }
  window.__tnMediaRoute = function (a, arg) {
    if (TC.active !== 'pc') return false;
    switch (a) {
      case 'play': pc.play(); break;
      case 'pause': case 'stop': pc.pause(); break;
      case 'nexttrack': pc.next(); break;
      case 'previoustrack': pc.prev(); break;
      case 'seekto': pc.seek(+arg || 0); break;
      case 'seekforward': pc.seekBy(+arg || 10); break;
      case 'seekbackward': pc.seekBy(-(+arg || 10)); break;
      case 'noisy': break;                  // unplugging headphones must not stop the PC
      default: return false;
    }
    return true;
  };

  /* ------------------------------------------------------------------ UI */
  const el = {};            // bar, chip, now, seek ... (filled by build)
  let sheetEl = null, dragging = 0, raf = 0;

  const MONITOR = 'M3 4h18a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM8 21h8M12 17v4';
  function icon(name, cls) {
    if (name === 'monitor' && typeof ICONS !== 'undefined' && !ICONS.monitor) ICONS.monitor = MONITOR;
    return ic(name, cls || '');
  }
  const bars = () => h('span', { class: 'rc-eq' }, h('i'), h('i'), h('i'));
  const thumbOf = c => {
    const d = h('div', { class: 'thumb rc-thumb' });
    const u = remoteCover(c, 240);
    if (u) d.append(h('img', { src: u, alt: '' })); else d.append(icon(tIcon()));
    return d;
  };

  function stateLine(src, did) {   // short text for the device list / chip
    src = src || TC.pcSrc; did = did || '';
    if (!TC.paired) return L('Sin vincular', 'Not linked');
    if (TC.status === 'CONNECTING') return L('Conectando…', 'Connecting…');
    if (TC.status !== 'ONLINE') return L('Sin conexión', 'No connection');
    if (!src.s) return did ? L('Esperando al teléfono…', 'Waiting for the phone…') : L('Esperando al PC…', 'Waiting for the PC…');
    if (src.s.off) return did ? L('Tonada está cerrado en ese teléfono', 'Tonada is closed on that phone') : L('Tonada está cerrado en el PC', 'Tonada is closed on the PC');
    if (did && Date.now() - src.last >= PEER_STALE) return L('Sin conexión', 'Offline');
    const c = src.s.cur;
    if (c) return (src.s.playing ? '' : L('En pausa · ', 'Paused · ')) + c.t;
    return L('Conectado · nada sonando', 'Connected · nothing playing');
  }

  function build() {
    const bar = $('#bar'); if (!bar) return;
    el.bar = bar;
    // ---- the PC's bar (replaces the normal one while the PC is the device)
    el.range = h('input', { type: 'range', class: 'rc-range', min: 0, max: 1000, value: 0, 'aria-label': L('Progreso en el otro dispositivo', 'Progress on the other device') });
    el.bubble = h('div', { class: 'rc-bubble', hidden: true });
    el.range.addEventListener('input', () => {
      dragging = Date.now(); paintRange(el.range);
      const d = TC.s ? TC.s.dur : 0; el.bubble.hidden = !d; el.bubble.textContent = fmtTime(el.range.value / 1000 * d) + ' / ' + fmtTime(d);
    });
    el.range.addEventListener('change', () => { const d = TC.s ? TC.s.dur : 0; if (d) pc.seek(el.range.value / 1000 * d); dragging = 0; el.bubble.hidden = true; });
    el.range.addEventListener('pointerdown', () => { dragging = Date.now(); });
    ['pointerup', 'pointercancel'].forEach(ev => el.range.addEventListener(ev, () => { setTimeout(() => { dragging = 0; el.bubble.hidden = true; }, 60); }));
    el.now = h('div', { class: 'rc-now', onclick: () => { if (connected()) openNowPlaying(); else openSheet(); } });
    el.play = h('button', { class: 'ib play', onclick: () => pc.toggle(), 'aria-label': 'Play / Pause' });
    el.next = h('button', { class: 'ib', onclick: () => pc.next(), 'aria-label': L('Siguiente', 'Next') }, ic('next'));
    el.rbar = h('div', { id: 'rc-bar' }, h('div', { class: 'rc-seek' }, el.bubble, el.range), el.now, el.play, el.next);
    // ---- the device chip (bottom right, both modes)
    el.chip = h('button', { class: 'rc-chip', onclick: () => openSheet(), 'aria-label': L('Elegir dispositivo de reproducción', 'Choose playback device') });
    bar.append(el.rbar, el.chip);
    render();
  }

  function paintRange(r) { r.style.setProperty('--p', (r.value / 1000 * 100) + '%'); }

  let rafAt = 0, rto = 0;
  function render() {
    if (!TC.ready) return;
    if (raf && Date.now() - rafAt < 700) return;          // a paint is already queued
    if (raf) { cancelAnimationFrame(raf); clearTimeout(rto); }   // the queued one never ran (WebView paused it): start over
    const run = () => { if (!raf) return; cancelAnimationFrame(raf); clearTimeout(rto); raf = 0; paint(); };
    rafAt = Date.now(); raf = requestAnimationFrame(run); rto = setTimeout(run, 160);   // whichever comes first
  }
  /** play / pause glyph that only touches the DOM when it really changed */
  function setPlay(btn, playing) {
    const v = playing ? '1' : '0';
    if (btn.dataset.p !== v) { btn.replaceChildren(ic(playing ? 'pause' : 'play')); btn.dataset.p = v; }
  }
  /** the cover is rebuilt only when the song or its picture changes (not on every state message) */
  function setCover(host, c, extra) {
    const sig = (c ? c.k + ':' + (TC.art[c.k] ? 1 : 0) + (remoteCover(c, 240) ? 1 : 0) : '-') + tIcon() + (extra || '');
    if (host.dataset.sig === sig) return false;
    host.dataset.sig = sig; return true;
  }

  function paint() {
    if (!el.bar) return;
    if (!el.bar.contains(el.chip) || !el.bar.contains(el.rbar)) el.bar.append(el.rbar, el.chip);
    const pcOn = TC.active === 'pc', s = TC.s, c = curPc(), on = connected();
    // chip
    const playingOnPc = pcOn && on && s.playing;
    el.chip.className = 'rc-chip' + (pcOn ? ' pc' : '') + (!pcOn && on && s && s.playing ? ' other' : '') + (pcOn && !on ? ' bad' : '');
    el.chip.replaceChildren(icon(pcOn ? tIcon() : 'phone', 'sm'), h('span', { class: 'lb' }, pcOn ? pcName() : L('Teléfono', 'Phone')));
    if (playingOnPc) el.chip.prepend(bars());
    // PC bar
    if (pcOn) {
      const nowSig = [!on ? TC.status : '', c ? c.t + '|' + c.ar : '', pcName()].join('~');
      if (setCover(el.now, c, nowSig)) el.now.replaceChildren(thumbOf(c), h('div', { class: 'tx' },
        h('div', { class: 't1' }, !on ? (TC.status === 'ONLINE' ? L('Esperando a ' + pcName() + '…', 'Waiting for ' + pcName() + '…') : L('Sin conexión', 'Offline')) : c ? c.t : L('Nada sonando en ' + pcName(), 'Nothing playing on ' + pcName())),
        h('div', { class: 't2' }, icon(tIcon(), 'xs'), h('span', null, !on ? L('Toca para cambiar de dispositivo', 'Tap to switch device') : c ? [c.ar, pcName()].filter(Boolean).join(' · ') : pcName()))));
      setPlay(el.play, !!(s && s.playing));
      el.play.disabled = !on || !c; el.next.disabled = !on || !c;
      el.rbar.classList.toggle('off', !on);
      tick();
    }
    // sheets
    if (sheetEl) paintSheet();
    RV.poke();
  }

  /** moves the progress lines (called every 500 ms and on every change) */
  function tick() {
    if (TC.active !== 'pc' || !TC.s) return;
    const d = TC.s.dur || 0, p = livePos(), v = d ? Math.round(p / d * 1000) : 0;
    if (!dragging && el.range) { el.range.value = v; paintRange(el.range); el.range.disabled = !d || !connected(); }
    const pl = !!TC.s.playing;
    if (el.play && TC.active === 'pc') setPlay(el.play, pl);       // the glyph can never stay out of date
  }
  setInterval(() => {
    try {
      tick();
      if (TC.active === 'pc' && TC.tgt && TC.status === 'ONLINE' && Date.now() - Math.max(TC.cur.last, TC.onlineAt) > 100000) {
        const nm = pcName(); setActive('phone', true); say(L(nm + ' dejó de responder. Vuelves a este teléfono.', nm + ' stopped answering. Back on this phone.'));
      }
      if (TC.active === 'pc' && TC.s && TC.s.playing) { pushMediaSoon(); try { idleAt = Date.now(); } catch (e) { } } // "close when idle" must not quit the app while the PC plays
    } catch (e) { }
  }, 500);
  let lastPush = 0;
  function pushMediaSoon() { if (Date.now() - lastPush > 15000) { lastPush = Date.now(); lastMedia = ''; pushMedia(); } }

  /* ---------- the PC's "now playing" screen ---------- */

  /* ---------- link devices (a PC or another phone) — all inside the app, no separate screen ---------- */
  let linkEl = null, pinfo = { paired: false };
  const pcKnown = () => !!(TC.pcSrc && TC.pcSrc.s) || (pinfo.room && store.get('tn.hadpc') === pinfo.room);
  function pairRead() { try { const n = N(); if (n && n.pairGet) pinfo = JSON.parse(n.pairGet()); } catch (e) { } return pinfo; }
  function pairApply(raw, created) {
    let r = null; try { r = JSON.parse(raw); } catch (e) { }
    if (!r || !r.ok) { say(L('Ese código no es de Tonada.', 'That is not a Tonada code.')); return false; }
    pinfo = r; say(created ? L('Enlace creado. Escanea el QR desde el otro teléfono.', 'Link created. Scan the QR from the other phone.') : L('Vinculado con «' + (r.name || '') + '».', 'Linked with “' + (r.name || '') + '”.')); paintLink(); render(); return true;
  }
  async function joinText(text) {
    const n = N(); if (!n || !text) return;
    text = String(text).trim();
    if (!/^tonada:\/\/pair\?/.test(text)) { say(L('Ese código no es de Tonada.', 'That is not a Tonada code.')); return; }
    if (pairRead().paired && !(await confirmBox(L('Ya estás vinculado. ¿Cambiar al grupo de este código? Dejarás el actual.', 'You are already linked. Switch to this code’s group? You will leave the current one.'), L('Cambiar', 'Switch')))) return;
    pairApply(n.pairSet(text));
  }
  window.__tnScan = txt => { if (txt) joinText(txt); };
  function openLink() {
    if (linkEl) return; pairRead();
    const scrim = h('div', { class: 'rc-scrim', onclick: e => { if (e.target === scrim) closeLink(); } });
    const box = h('div', { class: 'rc-sheet rc-link' }); scrim.append(box); document.body.append(scrim);
    linkEl = scrim; linkEl.box = box; paintLink();
  }
  function closeLink() { if (linkEl) { linkEl.remove(); linkEl = null; } }
  function paintLink() {
    const box = linkEl && linkEl.box; if (!box) return;
    const n = N(), p = pinfo, kids = [h('div', { class: 'rc-grab' }), h('h3', null, L('Vincular dispositivos', 'Link devices'))];
    const btn = (cls, txt, fn) => h('button', { class: 'btn ' + cls, onclick: fn }, txt);
    if (p.paired) {
      kids.push(h('p', { class: 'rc-note' }, L('Vinculado con «' + (p.name || '') + '». Para añadir OTRO teléfono (o un PC), escanea este código desde ese dispositivo: no hace falta el PC.',
        'Linked with “' + (p.name || '') + '”. To add ANOTHER phone (or a PC), scan this code from that device — the PC is not needed.')));
      let qr; try { qr = QR.canvas(p.text, 5); qr.style.cssText = 'width:min(100%,300px);height:auto;border-radius:12px;image-rendering:pixelated;display:block;margin:6px auto'; } catch (e) { qr = h('div', null, e.message); }
      kids.push(qr);
      kids.push(h('div', { class: 'rc-code' }, p.text));
      kids.push(h('div', { class: 'rc-btns' },
        btn('', L('Copiar código', 'Copy code'), () => { try { navigator.clipboard.writeText(p.text); say(L('Código copiado. Pégalo en el otro dispositivo.', 'Code copied. Paste it on the other device.')); } catch (e) { say(p.text); } }),
        btn('', L('Compartir…', 'Share…'), () => { try { navigator.share ? navigator.share({ text: p.text }) : navigator.clipboard.writeText(p.text); } catch (e) { } })));
      kids.push(h('p', { class: 'rc-note' }, L('Quien tenga este código puede controlar la música de tus dispositivos: compártelo solo con tus equipos. Va cifrado de extremo a extremo.', 'Anyone with this code can control your devices’ music: share it only with your own devices. It is end-to-end encrypted.')));
    } else {
      kids.push(h('p', { class: 'rc-note' }, L('Vincula este teléfono con tu PC o con otro teléfono para controlarlos desde aquí (y que te controlen).', 'Link this phone with your PC or another phone to control them from here (and be controlled).')));
    }
    kids.push(h('h4', { class: 'rc-h4' }, p.paired ? L('Unirme a otro grupo', 'Join another group') : L('Unirme con un código', 'Join with a code')));
    const inp = h('input', { type: 'text', class: 'rc-in', placeholder: 'tonada://pair?…', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
    kids.push(h('div', { class: 'rc-btns' }, btn('primary', L('Escanear QR', 'Scan QR'), () => { if (n && n.scanQr) n.scanQr(); else say(L('El escáner no está disponible.', 'The scanner is not available.')); })));
    kids.push(h('div', { class: 'rc-pasterow' }, inp, btn('', L('Vincular', 'Link'), () => { joinText(inp.value); inp.value = ''; })));
    if (!p.paired) {
      kids.push(h('h4', { class: 'rc-h4' }, L('Sin PC', 'No PC')));
      kids.push(h('p', { class: 'rc-note' }, L('Crea el enlace en este teléfono y escanea su QR desde el otro teléfono.', 'Create the link on this phone and scan its QR from the other phone.')));
      kids.push(h('div', { class: 'rc-btns' }, btn('primary', L('Crear enlace en este teléfono', 'Create a link on this phone'), () => { if (n) pairApply(n.pairCreate(), true); })));
    }
    kids.push(h('h4', { class: 'rc-h4' }, L('Nombre de este teléfono', 'This phone’s name')));
    const nm = h('input', { type: 'text', class: 'rc-in', value: p.device || '', maxlength: 24 });
    kids.push(h('div', { class: 'rc-pasterow' }, nm, btn('', L('Guardar', 'Save'), () => { if (n && n.deviceSet) { try { pinfo = JSON.parse(n.deviceSet(nm.value)); } catch (e) { } say(L('Nombre guardado.', 'Name saved.')); paintLink(); } })));
    if (p.paired) kids.push(h('div', { class: 'rc-btns' }, btn('danger', L('Desvincular', 'Unlink'), async () => {
      if (!(await confirmBox(L('¿Dejar de estar vinculado? Ya no verás ni controlarás los otros dispositivos.', 'Stop being linked? You will no longer see or control the other devices.'), L('Desvincular', 'Unlink')))) return;
      try { n.pairClear(); } catch (e) { } pinfo = { paired: false, device: p.device }; pairRead(); paintLink(); render();
    })));
    box.replaceChildren(...kids);
  }

  /* ---------- device sheet ---------- */
  function openSheet() {
    if (sheetEl) return;
    const scrim = h('div', { class: 'rc-scrim', onclick: e => { if (e.target === scrim) closeSheet(); } });
    const box = h('div', { class: 'rc-sheet' });
    scrim.append(box); document.body.append(scrim);
    sheetEl = scrim; sheetEl.box = box; callTo('', 'sync'); callTo('*', 'sync');
    paintSheet();
  }
  function closeSheet() { if (sheetEl) { sheetEl.remove(); sheetEl = null; } }

  function paintSheet() {
    const box = sheetEl && sheetEl.box; if (!box) return;
    const pcOn = TC.active === 'pc', on = connected();
    const ph = typeof P !== 'undefined' && P.track ? P.track : null;
    const row = (cls, ico, name, sub, active, playing, onclick) =>
      h('div', { class: 'rc-dev ' + cls + (active ? ' act' : ''), onclick },
        h('span', { class: 'ico' }, icon(ico)), h('div', { class: 'tx' }, h('div', { class: 'nm' }, name), h('div', { class: 'sb' }, sub)),
        active ? (playing ? bars() : ic('check', 'sm')) : null);
    const kids = [h('div', { class: 'rc-grab' }), h('h3', null, L('Reproducir en', 'Play on'))];
    kids.push(row('', 'phone', L('Este teléfono', 'This phone'),
      ph ? (P.playing ? '' : L('En pausa · ', 'Paused · ')) + ph.t : L('Nada sonando', 'Nothing playing'), !pcOn, !pcOn && phonePlaying(),
      () => { closeSheet(); toPhone(); }));
    if (TC.paired) {
      const pcSel = pcOn && !TC.tgt, pcLive = srcOnline(TC.pcSrc, '');
      if (pcKnown()) kids.push(row(pcLive || pcSel ? '' : 'dis', 'monitor', TC.name || 'PC', stateLine(TC.pcSrc, ''), pcSel, pcSel && pcLive && TC.pcSrc.s.playing,
        () => { if (!pcLive && !pcSel) { say(stateLine(TC.pcSrc, '')); callTo('', 'sync'); return; } closeSheet(); toPc(); }));
      // the other phones linked to the same PC
      const others = Object.values(TC.peers).filter(x => x.s || (pcOn && TC.tgt === x.did)).sort((a, b) => b.last - a.last);
      for (const x of others) {
        const live = srcOnline(x, x.did), sel = pcOn && TC.tgt === x.did;
        if (!live && !sel && Date.now() - x.last > 600000) continue;           // gone for 10 min: do not clutter the list
        kids.push(row(live || sel ? '' : 'dis', 'phone', x.name || L('Teléfono', 'Phone'), stateLine(x, x.did), sel, sel && live && x.s.playing,
          () => { if (!live && !sel) { say(stateLine(x, x.did)); callTo(x.did, 'sync'); return; } closeSheet(); toRemote(x.did); }));
      }
    } else {
      kids.push(row('', 'phone', L('Vincular otro dispositivo', 'Link another device'), L('Un PC u otro teléfono · con QR o código', 'A PC or another phone · by QR or code'), false, false,
        () => { closeSheet(); openLink(); }));
    }
    if (TC.paired && !Object.values(TC.peers).some(x => x.s) && !pcKnown()) kids.push(h('p', { class: 'rc-note' }, L('Aún no hay otros dispositivos. Vincula el otro teléfono con el botón de abajo y ábrelo: aparecerá aquí.', 'No other devices yet. Link the other phone with the button below and open it: it will appear here.')));
    kids.push(h('p', { class: 'rc-note' }, L('La música suena en un solo dispositivo a la vez. Al cambiar, continúa en el mismo segundo.', 'Music plays on one device at a time. When you switch it continues at the same second.')));
    kids.push(h('button', { class: 'btn rc-manage', onclick: () => { closeSheet(); openLink(); } }, TC.paired ? L('Vincular otro dispositivo / administrar…', 'Link another device / manage…') : L('Vincular dispositivos…', 'Link devices…')));
    box.replaceChildren(...kids);
  }

  /* ---------- Android back button ---------- */
  window.__tnRCBack = function () {
    if (linkEl) { closeLink(); return true; }
    if (sheetEl) { closeSheet(); return true; }
    return false;
  };

  /* ---------- the chip inside the local Now Playing screen too ---------- */
  function decorateNowPlaying() {
    const np = document.getElementById('np'); if (!np) return;
    const add = () => {
      if (np.hidden || np.classList.contains('mus') || np.querySelector('.rc-chip')) return;
      np.appendChild(h('button', { class: 'rc-chip np-chip', onclick: () => openSheet() }, icon('phone', 'sm'), h('span', { class: 'lb' }, L('Teléfono', 'Phone'))));
    };
    new MutationObserver(add).observe(np, { childList: true });
  }


  /* ------------------------------------------------------------------ this phone as a device the PC can control (docs/PROTOCOL.md §6) */
  const hostPub = obj => { const n = N(); if (n && n.rcPub && TC.paired && TC.status === 'ONLINE') try { n.rcPub(JSON.stringify(obj)); } catch (e) { } };
  let hostTimer = 0, hostQTimer = 0, hostArtK = '', hostLastPos = 0, hostLastAt = 0;
  function hostState() {
    const tr = P.track, q = P.q, ord = q ? orderOf(q) : [];
    hostLastPos = P.time || 0; hostLastAt = Date.now();
    return {
      t: 'pstate', v: 1, playing: !!P.playing, pos: +(P.time || 0).toFixed(2), dur: +(P.duration || 0).toFixed(2), vol: +(P.vol || 0).toFixed(3), muted: !!P.muted,
      shuffle: !!P.shuffle, repeat: { queue: 'all', song: 'one' }[P.repeat] || 'off', speed: +(P.speed || 1).toFixed(2),
      fav: !!(tr && S.favorites.has(tr.id)), cur: tr ? rEnt(tr) : null, qi: tr ? ord.indexOf(tr.id) : -1, qn: ord.length, q: q ? q.name : '',
    };
  }
  function hostPubState() { if (TC.paired && TC.status === 'ONLINE') hostPub(hostState()); }
  function hostSched(ms) { if (!TC.ready || !TC.paired) return; clearTimeout(hostTimer); hostTimer = setTimeout(hostPubState, ms == null ? 200 : ms); }
  function hostPubQueue() {
    const q = P.q, ord = q ? orderOf(q) : [], cur = q ? ord.indexOf(q.curId) : -1;
    const off = Math.max(0, Math.min(cur - 30, ord.length - 300));
    hostPub({ t: 'pqueue', off, total: ord.length, cur, name: q ? q.name : '', items: ord.slice(off, off + 300).map(id => { const x = S.byId.get(id); return x ? rEnt(x) : { k: '', a: '', t: '?', ar: '', al: '', d: 0 }; }) });
  }
  function hostSchedQ() { if (!TC.ready || !TC.paired) return; clearTimeout(hostQTimer); hostQTimer = setTimeout(hostPubQueue, 500); }
  async function hostPubArt(force) {
    const tr = P.track; if (!tr || !(TC.paired && TC.status === 'ONLINE')) return;
    const k = rKeyF(tr); if (!force && k === hostArtK) return; hostArtK = k;
    let d = ''; try { d = await Remote.thumb(tr); } catch (e) { }
    if (P.track === tr) hostPub({ t: 'part', k, d });
  }
  async function hostPubAll() { hostPubState(); hostPubQueue(); await hostPubArt(true); }
  const seenPc = new Set();
  /** A command from the PC (Kotlin forwards every `pcmd` addressed to this phone). Same behaviour as the PC's own remote. */
  let hostChain = Promise.resolve();    // commands run one after another, like on the PC
  window.__tnPC = function (m) {
    const run = hostChain.then(() => hostRun(m));
    hostChain = run.catch(() => { });
    return run;
  };
  async function hostRun(m) {
    try {
      if (!m || m.t !== 'pcmd' || typeof m.c !== 'string') return;
      if (!TC.ready) { if (m.n) { try { hostPub({ t: 'pack', n: m.n, ok: false, err: 'busy', f: m.from || '' }); } catch (e) { } } return; }
      if (Math.abs(Date.now() - (+m.ts || 0)) > 300000 || !m.n || seenPc.has(m.n)) return;
      seenPc.add(m.n); if (seenPc.size > 300) seenPc.delete(seenPc.values().next().value);
      if (m.c === 'sync' || m.c === 'hello') { await hostPubAll(); return; }
      if (m.c === 'hb') return;
      lockSwitch();
      await Remote.exec(m, obj => hostPub(Object.assign({}, obj, { t: 'pack', f: m.from || '' })), ms => hostSched(ms));
    } catch (e) { console.warn('tonada-connect pc', e); }
  }
  function hostInit() {
    for (const e of ['shuffle', 'repeat', 'volume', 'fav', 'speed']) bus.on(e, () => hostSched());
    bus.on('track', () => { hostSched(); hostPubArt(); hostSchedQ(); });
    bus.on('queue', () => hostSchedQ());
    bus.on('time', ct => { const exp = hostLastPos + (P.playing ? (Date.now() - hostLastAt) / 1000 : 0); if (Math.abs(ct - (exp || 0)) > 2.5) hostSched(); });
    setInterval(hostPubState, 5000);
  }

  /* ------------------------------------------------------------------ start, once the interface exists */
  window.__tnRCApi = { toPc, toPhone, volKey: d => pc.volKey(d), openDevices: openSheet, openLink };

  function start() {
    try {
      const n = N(); pairRead();
      if (n && n.rcGet) {
        const snap = JSON.parse(n.rcGet());
        if (snap.did) TC.did = String(snap.did);
        if (snap.conn) window.__tnRC('conn', snap.conn);
        if (snap.queue) window.__tnRC('queue', snap.queue);
        for (const [k, d] of Object.entries(snap.art || {})) TC.art[k] = d;
        if (snap.state) window.__tnRC('state', snap.state);
        for (const x of snap.peers || []) { if (x.state) onPeerMsg(x.state); if (x.queue) onPeerMsg(Object.assign({}, x.queue, { did: x.state && x.state.did })); }
      }
    } catch (e) { console.warn('tonada-connect', e); }
    install();
    hostInit();
    build();
    decorateNowPlaying();
    // a rebuilt bar (the interface redraws it on some settings) must get the PC controls back
    new MutationObserver(() => { if (el.bar && !(el.bar.contains(el.chip) && el.bar.contains(el.rbar))) { render(); } }).observe($('#bar'), { childList: true });
    TC.ready = true;
    if (TC.paired && TC.status === 'ONLINE') setTimeout(hostPubAll, 600); // page (re)loaded while already online: the PC learns this phone right away
    if (store.get('tn.dev') === 'pc' && TC.paired) {
      // a remote device was the device last time: keep it, unless it is plainly gone
      const t = store.get('tn.dev.t') || '', src = t ? peerSrc(t) : TC.pcSrc;
      if (src.s && src.s.off) setActive('phone', true); else { setActive('pc', true, t); if (phonePlaying()) local.pause(); }
    } else setActive('phone', true);
    callTo('*', 'sync');                     // ask the other phones to publish who they are
    paint();
  }
  const wait = setInterval(() => {
    if (typeof P !== 'undefined' && typeof Bar !== 'undefined' && Bar.now && typeof bus !== 'undefined' && typeof rEnt === 'function' && window.__tnPlayEnts) {
      clearInterval(wait); start();
    }
  }, 200);
})();
