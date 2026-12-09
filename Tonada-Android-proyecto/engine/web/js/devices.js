'use strict';
/* Tonada – "Reproducir en…" on the PC: a paired phone as a second playback device (Spotify-Connect style).
 *   · this PC active : the player as always; if it starts playing, the phone is paused.
 *   · phone active   : the bottom bar shows the PHONE's song and progress (drag it to seek the phone), the keys, the
 *                      bar buttons and every song you click play on the phone; this PC stays silent.
 * The phone publishes its own state on the same encrypted channel (docs/PROTOCOL.md §6); remote.js carries it.
 * The Android app has its own version of this (tonada-connect.js), so this file does nothing there. */
(function () {
  if (window.TonadaAndroid || /TonadaAndroid/.test(navigator.userAgent)) return;
  const L = (es, en) => (typeof LANG !== 'undefined' && LANG === 'es' ? es : en);
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { } },
  };
  const cl = (v, a, b) => Math.min(b, Math.max(a, v));
  const STALE = 55000;                       // a phone republishes every 5 s and its app sends a heartbeat every 40 s

  const Dev = window.Dev = { active: 'pc', did: store.get('tn.dev.did') || '', name: store.get('tn.dev.name') || '', bypass: 0, lock: 0, ready: false, preMute: 0.5 };
  const PLAYING = new Set(['play', 'toggle', 'playTracks', 'next', 'prev', 'jump']);
  // a command that makes this PC play (from a phone controlling it) means this PC is now the device
  window.__tnDevEnter = m => { Dev.bypass++; if (m && PLAYING.has(m.c) && Dev.active === 'phone') setActive('pc'); };
  window.__tnDevLeave = () => { Dev.bypass = Math.max(0, Dev.bypass - 1); };

  const phone = () => (Dev.did && typeof Remote !== 'undefined' ? Remote.ph.get(Dev.did) : null) || null;
  const phOnline = ph => !!(ph && Remote.online && ph.s && !ph.s.off && Date.now() - ph.last < STALE);
  const phName = () => { const p = phone(); return (p && p.name) || Dev.name || L('Teléfono', 'Phone'); };
  const live = () => {
    const p = phone(), s = p && p.s; if (!s) return 0;
    if (!s.playing) return s.pos || 0;
    const v = (s.pos || 0) + (Date.now() - p.rx) / 1000 * (s.speed || 1);
    return s.dur > 0 ? Math.min(v, s.dur) : v;
  };
  const lockSwitch = () => { Dev.lock = Date.now(); };
  const locked = () => Date.now() - Dev.lock < 3500;
  const remoteMode = () => Dev.active === 'phone' && !Dev.bypass;
  const monitorPath = 'M3 4h18a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM8 21h8M12 17v4';
  const icon = (n, c) => { if (n === 'monitor' && typeof ICONS !== 'undefined' && !ICONS.monitor) ICONS.monitor = monitorPath; return ic(n, c || ''); };

  /* ------------------------------------------------------------------ commands to the phone */
  const ok = () => { if (phOnline(phone())) return true; toast(L('El teléfono no está conectado', 'The phone is not connected'), true); return false; };
  const send = (c, params) => Remote.toPhone(Dev.did, c, params);
  function opt(patch) {
    const p = phone(); if (!p || !p.s) return;
    p.s = Object.assign({}, p.s, { pos: live() }, patch); p.rx = Date.now();
    paint();
  }
  let vt = 0, vv = 0, volAt = 0;
  const ph = {
    play() { if (!ok()) return; lockSwitch(); opt({ playing: true }); send('play'); },
    pause(quiet) { if (!(quiet ? phOnline(phone()) : ok())) return; lockSwitch(); opt({ playing: false }); send('pause'); },
    toggle() { if (!ok()) return; phone().s.playing ? ph.pause() : ph.play(); },
    next() { if (ok()) send('next'); },
    prev() { if (ok()) send('prev'); },
    seek(sec) { if (!ok()) return; const d = phone().s.dur || 0; sec = cl(+sec || 0, 0, d || 1e9); opt({ pos: sec }); send('seek', { pos: sec }); },
    seekBy(d) { ph.seek(live() + d); },
    vol(v) { if (!ok()) return; v = cl(+v || 0, 0, 1); volAt = Date.now(); opt({ vol: v, muted: false }); vv = v; if (!vt) vt = setTimeout(() => { vt = 0; send('vol', { v: vv }); }, 90); },
    mute() { const s = phone() && phone().s; if (!s || !ok()) return; if (s.vol > 0) { Dev.preMute = s.vol; ph.vol(0); } else ph.vol(Dev.preMute || 0.5); },
    shuffle(on) { if (!ok()) return; opt({ shuffle: !!on }); send('shuffle', { on: !!on }); },
    repeat(m) { if (!ok()) return; if (!m) m = { off: 'all', all: 'one', one: 'off' }[phone().s.repeat || 'off']; opt({ repeat: m }); send('repeat', { m }); },
    fav() { const p = phone(); if (!ok() || !p.s.cur) return; const on = !p.s.fav; opt({ fav: on }); send('fav', { on }); },
    jump(i, k) { if (ok()) send('jump', { i, k }); },
  };

  /* ------------------------------------------------------------------ choosing the device */
  const orig = {};
  const local = { pause() { try { (orig.pause || P.pause).call(P, true); } catch (e) { } } };

  function setActive(v, did) {
    if (v === 'phone' && did) { Dev.did = did; store.set('tn.dev.did', did); const p = phone(); if (p) { Dev.name = p.name; store.set('tn.dev.name', p.name); } }
    if (v === 'phone' && !Dev.did) v = 'pc';
    Dev.active = v; store.set('tn.dev', v); lockSwitch();
    document.documentElement.classList.toggle('dev-phone', v === 'phone');
    closePop(); paint();
  }

  /** Hands the music of this PC over to the phone (same song, same second). */
  async function toPhoneDevice(did) {
    const p = Remote.ph.get(did); if (!p) return;
    Dev.did = did; if (!phOnline(p)) { toast(L('Ese teléfono no está conectado', 'That phone is not connected'), true); return; }
    const wasPlaying = !!P.playing, snap = Remote.snapshot(), cur = p.s && p.s.cur;
    Dev.hand = { t: Date.now(), playing: wasPlaying };
    setActive('phone', did);
    if (snap && (wasPlaying || !cur)) {
      send('playTracks', { items: snap.items.map(e => ({ k: e.k, a: e.a, d: e.d })), start: snap.start | 0, pos: snap.pos || 0, play: wasPlaying, name: snap.name || L('Desde el PC', 'From the PC') });
      if (wasPlaying) opt({ playing: true });
    }
    local.pause();
    toast(L('Sonando en ', 'Playing on ') + p.name);
  }

  /** The phone answers a command with an error (remote.js): say so, and if a hand-over just failed take the music back. */
  window.__tnPhoneAck = (p, m) => {
    if (!Dev.did || p.did !== Dev.did) return;
    const why = { notfound: L('Esa música no está en el teléfono', 'That music is not on the phone'), noqueue: L('El teléfono no tiene cola', 'The phone has no queue'), nopage: L('Tonada no está abierta en el teléfono', 'Tonada is not open on the phone'), busy: L('El teléfono aún se está iniciando', 'The phone is still starting') }[m.err]
      || (L('El teléfono no pudo hacerlo', 'The phone could not do that') + (m.err ? ': ' + m.err : ''));
    toast(why, true);
    if (m.err === 'notfound' && Dev.hand && Date.now() - Dev.hand.t < 10000 && Dev.active === 'phone') {
      const again = Dev.hand.playing; Dev.hand = null; setActive('pc'); if (again) { try { P.play(); } catch (e) { } }
    }
  };

  /** Brings what the phone plays to this PC and pauses the phone. */
  async function toThisPc() {
    if (Dev.active === 'pc') return;
    const p = phone(), s = p && p.s, cur = s && s.cur, q = p && p.q;
    if (!phOnline(p) || !cur) { setActive('pc'); return; }
    const items = []; let start = 0;
    if (q && q.cur - q.off >= 0 && q.cur - q.off < q.items.length && q.items[q.cur - q.off].k === cur.k) {
      for (const e of q.items) items.push({ k: e.k, a: e.a, d: e.d }); start = q.cur - q.off;
    } else items.push({ k: cur.k, a: cur.a, d: cur.d });
    const pos = live(), wasPlaying = !!s.playing;
    setActive('pc');
    Dev.bypass++;
    let r; try { r = await Remote.playEnts({ items, start, pos, play: wasPlaying, name: (q && q.name) || phName() }); } catch (e) { r = { err: String(e) }; } finally { Dev.bypass--; }
    if (r && r.ok) {
      lockSwitch(); send('pause'); opt({ playing: false });
      toast(r.miss > 0 ? L('Sonando en este PC (' + r.miss + ' canciones no están aquí)', 'Playing on this PC (' + r.miss + ' songs are not here)') : L('Sonando en este PC', 'Playing on this PC'));
    } else { setActive('phone', Dev.did); toast(L('Esa música no está en este PC', 'That music is not on this PC'), true); }
  }

  /* when something changes on the phone */
  let prevPlaying = new Map(), pcWasPlaying = false, pcStopAt = 0, pcLP = false, pcStartAt = 0;
  /** only one device plays: every phone that is playing is paused (the PC just started) */
  function pauseAllPhones() {
    for (const p of Remote.ph.values()) {
      if (!phOnline(p) || !p.s.playing) continue;
      lockSwitch(); Remote.toPhone(p.did, 'pause'); p.s = Object.assign({}, p.s, { playing: false }); p.rx = Date.now();
    }
    paint();
  }
  function onPhones(did, kind) {
    if (!Dev.ready) return;
    const p = Remote.ph.get(did);
    if (kind === 'pstate' && p && p.s) {
      const was = prevPlaying.get(did); prevPlaying.set(did, !!p.s.playing);
      if (Dev.active === 'phone' && did === Dev.did) {
        if (p.s.off) { setActive('pc'); toast(L('El teléfono se desconectó. Vuelves a este PC.', 'The phone went offline. Back on this PC.')); return; }
        if (P.playing) local.pause();             // this PC must stay silent while the phone is the device
      } else if (was === false && p.s.playing && (P.playing || Date.now() - pcStopAt < 5000) && !locked() && !p.s.off && Date.now() - pcStartAt > 2000) {   // a start within 2 s of ours: the PC wins
        // somebody pressed play on the phone: only one device may play, the latest one wins
        local.pause(); setActive('phone', did); toast(L('Ahora suena en ', 'Now playing on ') + p.name);
        return;
      }
    }
    if (kind === 'pqueue' && Dev.active === 'phone' && did === Dev.did) bus.emit('rqueue');
    if (!Dev.did && p && phOnline(p)) { /* first phone seen: remembered only when chosen */ }
    paint();
  }

  /* ------------------------------------------------------------------ this PC's own player, reroutable */
  function install() {
    // library lists / Now Playing: while the phone is the device, THAT is "what is playing"
    if (typeof RV !== 'undefined') RV.provider = () => {
      if (!remoteMode()) return null; const p = phone(), s = p && p.s; if (!s) return null;
      return { cur: s.cur || null, playing: !!(s.playing && phOnline(p)), name: phName(), did: Dev.did, kind: 'phone', s, dur: s.dur || 0, pos: live, q: p.q || null, online: phOnline(p), art: c => artOf(p, c), jump: (i, k) => ph.jump(i, k) };
    };
    const sw = (name, fn, userPlay) => {
      const o = P[name]; if (typeof o !== 'function') return; orig[name] = o;
      P[name] = function () {
        if (!remoteMode()) return o.apply(this, arguments);
        if (userPlay && !phOnline(phone()) && Date.now() - Dev.t0 < 8000) { toast(L('Conectando con el teléfono…', 'Connecting to the phone…')); return Promise.resolve(); }
        if (userPlay && !phOnline(phone())) { // the phone is gone: do what the user wants (hear music) here
          setActive('pc'); toast(L('El teléfono no está disponible: suena en este PC', 'The phone is unavailable: playing on this PC')); return o.apply(this, arguments);
        }
        return fn.apply(this, arguments);
      };
    };
    sw('play', () => { ph.play(); return Promise.resolve(); }, true);
    sw('pause', () => { ph.pause(true); });
    sw('toggle', () => { ph.toggle(); return Promise.resolve(); }, true);
    sw('next', () => { ph.next(); return Promise.resolve(); });
    sw('prev', () => { ph.prev(); return Promise.resolve(); });
    sw('seek', sec => { ph.seek(sec); });
    sw('seekBy', d => { ph.seekBy(d); });
    sw('setVolume', v => { ph.vol(v); });
    sw('toggleMute', () => { ph.mute(); });
    sw('setShuffle', on => { ph.shuffle(on); });
    sw('cycleRepeat', () => { ph.repeat(); });
    sw('setRepeat', m => { ph.repeat({ queue: 'all', song: 'one' }[m] || 'off'); });
    sw('playTracks', async (list, startId, o) => { await playOnPhone(list, startId, o); }, true);
    sw('addToQueue', (list, where) => enqueueOnPhone(list, where), true);
    // the seek widgets divide by P.duration: while the phone is the device that is the PHONE's duration
    const dd = Object.getOwnPropertyDescriptor(P, 'duration');
    if (dd && dd.get) Object.defineProperty(P, 'duration', { configurable: true, get() { return remoteMode() ? ((phone() && phone().s && phone().s.dur) || 0) : dd.get.call(this); } });
    const fav = window.toggleFavCur;
    if (typeof fav === 'function') window.toggleFavCur = function () { return remoteMode() ? ph.fav() : fav.apply(this, arguments); };
    const open = window.openNowPlaying;
    if (typeof open === 'function') window.openNowPlaying = function () { if (remoteMode()) { openPop(true); return; } return open.apply(this, arguments); };
    // the PC started to play while the phone plays: the phone stops
    bus.on('state', () => {
      if (P.playing) pcWasPlaying = true; else if (pcWasPlaying) { pcWasPlaying = false; pcStopAt = Date.now(); }
      const rising = P.playing && !pcLP; pcLP = !!P.playing; if (rising) pcStartAt = Date.now();       // this PC just started to play
      if (Dev.active === 'pc' && rising) pauseAllPhones();
      else if (Dev.active === 'phone' && P.playing && !Dev.bypass) local.pause();
      else if (Dev.active === 'phone' && P.playing && Dev.bypass) { // a command from another phone made THIS PC play: it becomes the device
        setActive('pc'); pauseAllPhones();
      }
      paint();
    });
    bus.on('phones', onPhones);
    bus.on('remote', () => paint());
  }
  async function playOnPhone(list, startId, o) {
    list = (list || []).filter(Boolean); if (!list.length || !ok()) return;
    let i = startId ? list.findIndex(x => x.id === startId) : -1; if (i < 0) i = 0;
    const off = cl(i - 100, 0, Math.max(0, list.length - 300)), win = list.slice(off, off + 300);
    send('playTracks', { items: win.map(tr => { const e = rEnt(tr); return { k: e.k, a: e.a, d: e.d }; }), start: i - off, pos: 0, play: true, name: (o && o.name) || L('Desde el PC', 'From the PC') });
    opt({ playing: true }); lockSwitch();
    toast(L('Reproduciendo en ', 'Playing on ') + phName());
  }
  function enqueueOnPhone(list, where) {
    list = (list || []).filter(Boolean); if (!list.length || !ok()) return 0;
    send('enqueue', { items: list.slice(0, 300).map(tr => { const e = rEnt(tr); return { k: e.k, a: e.a, d: e.d }; }), where: where === 'next' ? 'next' : 'end' });
    return list.length;
  }

  /* ------------------------------------------------------------------ UI: chip in the bar + painting the bar */
  const el = {};
  let raf = 0, pop = null;
  const bars = () => h('span', { class: 'dev-eq' }, h('i'), h('i'), h('i'));
  const artOf = (p, c) => (p && c && p.art[c.k]) || '';

  function buildChip() {
    const right = document.querySelector('#bar .right'); if (!right) return;
    el.chip = h('button', { class: 'dev-chip', onclick: e => { e.stopPropagation(); pop ? closePop() : openPop(); }, title: L('Reproducir en…', 'Play on…') });
    right.insertBefore(el.chip, right.querySelector('.volw') || null);
  }

  function paint() {
    if (!Dev.ready) return;
    if (raf) return; raf = requestAnimationFrame(() => { raf = 0; paintNow(); });
  }
  function paintNow() {
    if (typeof RV !== 'undefined') RV.poke();
    if (!el.chip || !el.chip.isConnected) buildChip();
    if (!el.chip) return;
    const on = Dev.active === 'phone', p = phone(), online = phOnline(p), playing = on && online && p.s.playing;
    el.chip.className = 'dev-chip' + (on ? ' on' : '') + (on && !online ? ' bad' : '') + (!on && Remote.ph.size && Remote.phoneList().length ? ' avail' : '');
    el.chip.replaceChildren(...(playing ? [bars()] : []), icon(on ? 'phone' : 'monitor', 'sm'), h('span', { class: 'lb' }, on ? phName() : L('Este PC', 'This PC')));
    document.documentElement.classList.toggle('dev-phone', on);
    if (on && Bar.now) paintBar(p, online);
    if (pop) paintPop();
    tick();
  }
  function paintBar(p, online) {
    const s = p && p.s, c = s && s.cur;
    const th = h('div', { class: 'thumb', style: { width: '56px', height: '56px', borderRadius: '10px' } });
    const u = artOf(p, c); if (u) th.append(h('img', { src: u, alt: '' })); else th.append(icon('phone'));
    const sub = !online ? (Remote.online ? L('Teléfono sin conexión · toca para cambiar', 'Phone offline · tap to switch') : L('Sin conexión con el relé', 'No connection to the relay')) : c ? [c.ar, c.al].filter(Boolean).join(' · ') : '';
    Bar.now.replaceChildren(th, h('div', { style: { minWidth: 0 } },
      h('div', { class: 't1', style: { fontWeight: 600 } }, !online ? L('Conectando con ', 'Connecting to ') + phName() + '…' : c ? c.t : L('Nada sonando en el teléfono', 'Nothing playing on the phone')),
      h('div', { class: 't2' }, sub), h('div', { class: 'dev-where' }, icon('phone', 'xs'), phName())));
    Bar.play.replaceChildren(ic(s && s.playing ? 'pause' : 'play'));
    Bar.shuf.classList.toggle('on', !!(s && s.shuffle));
    Bar.rep.replaceChildren(ic(s && s.repeat === 'one' ? 'repeat1' : 'repeat')); Bar.rep.classList.toggle('on', !!(s && s.repeat && s.repeat !== 'off'));
    Bar.fav.replaceChildren(ic(s && s.fav ? 'heartf' : 'heart')); Bar.fav.classList.toggle('on', !!(s && s.fav));
    const r = Bar.vol && Bar.vol.wrap && Bar.vol.wrap.querySelector('input');
    if (r && Date.now() - volAt > 700) { r.value = ((s && s.vol) || 0) * 100; r.paint && r.paint(); }
  }
  function tick() {
    if (Dev.active !== 'phone' || !Bar.seek) return;
    const p = phone(), s = p && p.s; if (!s || !phOnline(p)) { Bar.seek.upd(0, 0); return; }
    Bar.seek.upd(live(), s.dur || 0);
  }
  setInterval(() => {
    try {
      if (!Dev.ready) return;
      tick();
      if (Dev.active === 'phone') {
        const p = phone();
        // the phone vanished for good: go back to this PC instead of staying silent forever
        if (Remote.online && (p ? Date.now() - p.last : Date.now() - Dev.t0) > 100000) { setActive('pc'); toast(L('El teléfono dejó de responder. Vuelves a este PC.', 'The phone stopped answering. Back on this PC.')); }
        else if (phOnline(p) && p.s.playing) { try { idleAt = Date.now(); } catch (e) { } }   // "close when idle" must not quit while the phone plays
        paint();
      }
    } catch (e) { }
  }, 500);

  /* ---------- popover ---------- */
  function openPop(queue) {
    if (pop) { paintPop(); return; }
    pop = h('div', { class: 'dev-pop', onclick: e => e.stopPropagation() });
    document.body.append(pop);
    Remote.toPhone && Remote.online && Remote.toPhone('*', 'sync');
    setTimeout(() => document.addEventListener('click', outside), 0);
    document.addEventListener('keydown', esc);
    paintPop(queue);
  }
  const outside = e => { if (pop && !pop.contains(e.target) && !(el.chip && el.chip.contains(e.target)) && !(e.target.closest && e.target.closest('.dev-chip'))) closePop(); };
  const esc = e => { if (e.key === 'Escape') closePop(); };
  function closePop() { if (pop) { pop.remove(); pop = null; } document.removeEventListener('click', outside); document.removeEventListener('keydown', esc); }

  function paintPop(scrollQueue) {
    if (!pop) return;
    const on = Dev.active === 'phone', phones = [...Remote.ph.values()].sort((a, b) => b.last - a.last);
    const row = (ico, name, sub, active, playing, dis, onclick) => h('div', { class: 'dev-row' + (active ? ' act' : '') + (dis ? ' dis' : ''), onclick },
      h('span', { class: 'ico' }, icon(ico)), h('div', { class: 'tx' }, h('div', { class: 'nm' }, name), h('div', { class: 'sb' }, sub)), active ? (playing ? bars() : ic('check', 'sm')) : null);
    const kids = [h('h3', null, L('Reproducir en', 'Play on'))];
    kids.push(row('monitor', L('Este PC', 'This PC'), P.track ? (P.playing ? '' : L('En pausa · ', 'Paused · ')) + P.track.t : L('Nada sonando', 'Nothing playing'), !on, !on && P.playing, false, () => { if (on) toThisPc(); else closePop(); }));
    if (!Remote.cfg.enabled) {
      kids.push(h('div', { class: 'dev-empty' }, L('Activa el control remoto y vincula tu teléfono para reproducir en él.', 'Turn on the remote and link your phone to play on it.')),
        h('button', { class: 'btn primary', onclick: () => { closePop(); openRemotePair(); } }, ic('phone', 'sm'), L('Vincular teléfono…', 'Link a phone…')));
    } else {
      if (!phones.length) kids.push(h('div', { class: 'dev-empty' }, Remote.online ? L('Abre Tonada en tu teléfono (vinculado a este PC) y aparecerá aquí.', 'Open Tonada on your phone (linked to this PC) and it will show up here.') : L('Conectando con el relé…', 'Connecting to the relay…')));
      for (const p of phones) {
        const online = phOnline(p), active = on && p.did === Dev.did, c = p.s && p.s.cur;
        kids.push(row('phone', p.name, !online ? L('Sin conexión', 'Offline') : c ? (p.s.playing ? '' : L('En pausa · ', 'Paused · ')) + c.t : L('Conectado · nada sonando', 'Connected · nothing playing'), active, active && online && p.s.playing, !online && !active,
          () => { if (!online && !active) { toast(L('Ese teléfono no está conectado', 'That phone is not connected'), true); Remote.toPhone('*', 'sync'); return; } if (active) closePop(); else toPhoneDevice(p.did); }));
      }
      kids.push(h('div', { class: 'dev-foot' }, h('button', { class: 'btn sm', onclick: () => { closePop(); openRemotePair(); } }, ic('phone', 'sm'), L('Vincular otro teléfono…', 'Link another phone…'))));
    }
    kids.push(h('p', { class: 'dev-note' }, L('La música suena en un solo dispositivo a la vez y continúa en el mismo segundo.', 'Music plays on one device at a time and continues at the same second.')));
    // the phone's queue
    const p = phone(), q = on && p && p.q;
    if (on && q && q.items && q.items.length) {
      const list = h('div', { class: 'dev-q' });
      q.items.forEach((e, i) => {
        const idx = q.off + i, isCur = idx === q.cur;
        list.append(h('div', { class: 'dev-qi' + (isCur ? ' cur' : ''), onclick: () => { if (!isCur) ph.jump(idx, e.k); } },
          h('span', { class: 'n' }, isCur ? bars() : String(idx + 1)), h('div', { class: 'tx' }, h('div', { class: 't1' }, e.t || '?'), h('div', { class: 't2' }, [e.ar, e.al].filter(Boolean).join(' · '))), h('span', { class: 'time' }, e.d ? fmtTime(e.d) : '')));
      });
      kids.push(h('div', { class: 'dev-qh' }, L('Cola del teléfono', 'Phone queue') + ' · ' + (q.name ? q.name + ' · ' : '') + q.total), list);
      if (scrollQueue) setTimeout(() => { const c = list.querySelector('.cur'); if (c) c.scrollIntoView({ block: 'center' }); }, 30);
    }
    const sig = kids.map(k => k.outerHTML).join('');
    if (sig === pop._sig) return;                 // nothing changed: do not rebuild (keeps scroll positions and in-flight clicks)
    pop._sig = sig;
    const keep = pop.scrollTop, qs = pop.querySelector('.dev-q'), qkeep = qs ? qs.scrollTop : 0;
    pop.replaceChildren(...kids); pop.scrollTop = keep;
    const nq = pop.querySelector('.dev-q'); if (nq && qs && !scrollQueue) nq.scrollTop = qkeep;
  }


  /* ------------------------------------------------------------------ "Dispositivos": who is connected (sidebar view) */
  const devList = () => (typeof Remote !== 'undefined' ? [...Remote.ph.values()] : []).sort((a, b) => (phOnline(b) - phOnline(a)) || b.last - a.last);
  const ago = ms => { const m = Math.round(ms / 60000); return m < 1 ? L('hace un momento', 'just now') : m < 60 ? L('hace ' + m + ' min', m + ' min ago') : m < 1440 ? L('hace ' + Math.round(m / 60) + ' h', Math.round(m / 60) + ' h ago') : L('hace ' + Math.round(m / 1440) + ' d', Math.round(m / 1440) + ' d ago'); };
  function devicesRoot() {
    return {
      title: L('Dispositivos', 'Devices'),
      topActions: () => [h('button', { class: 'btn', onclick: () => openRemotePair() }, icon('phone', 'sm'), L('Vincular un teléfono…', 'Link a phone…'))],
      build(c) {
        const wrap = h('div', { class: 'devs' }); c.append(wrap);
        let sig = '';
        const card = (ico, name, status, online, line, cover, actions, active) => h('div', { class: 'dv' + (active ? ' act' : '') + (online ? '' : ' off') },
          h('div', { class: 'ico' }, icon(ico)),
          h('div', { class: 'tx' }, h('div', { class: 'nm' }, name, h('span', { class: 'st' + (online ? ' on' : '') }, status)), h('div', { class: 'ln' }, line)),
          cover ? h('img', { class: 'cv', src: cover, alt: '' }) : null,
          h('div', { class: 'ac' }, actions));
        const draw = () => {
          const on = Dev.active === 'phone', list = devList(), rcOn = typeof Remote !== 'undefined' && Remote.cfg.enabled;
          const key = JSON.stringify([on, Dev.did, rcOn, Remote.online, P.playing, P.track && P.track.id, list.map(p => [p.did, p.name, phOnline(p), p.s && p.s.playing, p.s && p.s.cur && p.s.cur.k, Math.floor(p.last / 20000)])]);
          if (key === sig) return; sig = key;
          const kids = [];
          kids.push(h('h3', null, L('Reproduciendo en', 'Playing on')));
          kids.push(card('monitor', L('Este PC', 'This PC'), L('Este equipo', 'This computer'), true,
            P.track ? (P.playing ? '▶ ' : '❚❚ ') + P.track.t + (P.track.ar ? ' · ' + P.track.ar : '') : L('Nada sonando', 'Nothing playing'), null,
            on ? [h('button', { class: 'btn primary sm', onclick: () => toThisPc() }, L('Reproducir aquí', 'Play here'))] : [h('span', { class: 'here' }, ic('check', 'sm'), L('Activo', 'Active'))], !on));
          if (!rcOn) kids.push(h('div', { class: 'dev-empty' }, L('El control remoto está apagado. Vincula un teléfono para verlo aquí y reproducir en él.', 'Remote control is off. Link a phone to see it here and play on it.')));
          else {
            kids.push(h('h3', { style: { marginTop: '18px' } }, L('Teléfonos vinculados', 'Linked phones') + ' · ' + list.filter(phOnline).length + '/' + list.length));
            if (!list.length) kids.push(h('div', { class: 'dev-empty' }, Remote.online ? L('Ninguno todavía. Abre Tonada en tu teléfono (vinculado a este PC) y aparecerá aquí.', 'None yet. Open Tonada on your phone (linked to this PC) and it will appear here.') : L('Conectando con el relé…', 'Connecting to the relay…')));
            for (const p of list) {
              const online = phOnline(p), act = on && p.did === Dev.did, cu = p.s && p.s.cur;
              const acts = [];
              if (online && !act) acts.push(h('button', { class: 'btn primary sm', onclick: () => toPhoneDevice(p.did) }, L('Reproducir en este', 'Play on this one')));
              if (act) acts.push(h('span', { class: 'here' }, ic('check', 'sm'), L('Activo', 'Active')));
              if (online && p.s.playing) acts.push(h('button', { class: 'btn sm', onclick: () => Remote.toPhone(p.did, 'pause') }, L('Pausar', 'Pause')));
              if (!online) acts.push(h('button', { class: 'btn sm', onclick: () => { Remote.toPhone(p.did, 'sync'); toast(L('Buscando el teléfono…', 'Looking for the phone…')); } }, L('Reintentar', 'Retry')));
              kids.push(card('phone', p.name || L('Teléfono', 'Phone'), online ? L('conectado', 'connected') : L('sin conexión · ', 'offline · ') + ago(Date.now() - p.last), online,
                !online ? L('Última vez ' + ago(Date.now() - p.last), 'Last seen ' + ago(Date.now() - p.last)) : cu ? (p.s.playing ? '▶ ' : '❚❚ ') + cu.t + (cu.ar ? ' · ' + cu.ar : '') : L('Conectado · nada sonando', 'Connected · nothing playing'),
                online && cu ? artOf(p, cu) : '', acts, act));
            }
            kids.push(h('p', { class: 'dev-note' }, L('Los teléfonos también se controlan entre sí: desde cualquiera puedes elegir en cuál suena la música.', 'Phones also control each other: from any of them you can choose where the music plays.')));
          }
          wrap.replaceChildren(...kids);
        };
        draw();
        const redraw = () => { if (!wrap.isConnected) return; draw(); };
        const offs = [bus.on('phones', redraw), bus.on('remote', redraw), bus.on('rview', redraw), bus.on('state', redraw)];
        const iv = setInterval(redraw, 4000);
        return () => { offs.forEach(f => { try { typeof f === 'function' && f(); } catch (e) { } }); clearInterval(iv); };
      },
    };
  }
  function openDevices() { Nav.tab = 'devices'; Nav.stack = []; Nav.search = ''; closeNowPlaying(); renderAll(); }
  function decorateSide() {
    const side = document.querySelector('#side'); if (!side || side.querySelector('.nav.devs-nav')) return;
    const n = devList().filter(phOnline).length, on = Nav.tab === 'devices' && !Nav.search;
    const b = h('button', { class: 'nav devs-nav' + (on ? ' on' : ''), onclick: openDevices, title: L('Dispositivos', 'Devices') }, icon('phone'), h('span', null, L('Dispositivos', 'Devices')), h('span', { class: 'cnt' }, n || ''));
    const sp = side.querySelector('.spacer'); side.insertBefore(b, sp || null);
  }

  /* ------------------------------------------------------------------ start */
  function start() {
    install();
    ROOTS.devices = devicesRoot;
    const rsd = window.renderSide;
    window.renderSide = function () { const r = rsd.apply(this, arguments); decorateSide(); return r; };
    bus.on('phones', () => { const b = document.querySelector('#side .devs-nav .cnt'); if (b) b.textContent = devList().filter(phOnline).length || ''; });
    if (document.querySelector('#side')) { try { renderSide(); } catch (e) { } }
    const ob = window.buildBar;
    window.buildBar = function () { const r = ob.apply(this, arguments); el.chip = null; buildChip(); paint(); return r; };
    const rf = Bar.refresh;
    Bar.refresh = function () { const r = rf.apply(this, arguments); if (remoteMode()) paint(); return r; };
    buildChip();
    Dev.ready = true; Dev.t0 = Date.now();
    if (store.get('tn.dev') === 'phone' && Dev.did) { Dev.active = 'phone'; document.documentElement.classList.add('dev-phone'); if (P.playing) local.pause(); }
    paintNow();
  }
  const wait = setInterval(() => {
    if (typeof P !== 'undefined' && typeof Bar !== 'undefined' && Bar.now && typeof Remote !== 'undefined' && typeof bus !== 'undefined' && document.querySelector('#bar .right')) { clearInterval(wait); start(); }
  }, 150);
})();
