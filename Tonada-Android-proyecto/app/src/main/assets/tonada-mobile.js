/* Tonada for Android: glue between the unchanged desktop UI and the Android shell.
   Injected by the app at document start, before the UI scripts run. It only adds behaviour; no UI file is edited.
   `window.TonadaAndroid` (JavascriptInterface) may be missing when this file is tried in a desktop browser. */
(function () {
  'use strict';
  const NATIVE = window.TonadaAndroid || null;
  const send = fn => { const n = window.TonadaAndroid; if (n) try { fn(n); } catch (e) { } };
  // at document start <html> may not exist yet
  const onRoot = fn => {
    if (document.documentElement) return fn(document.documentElement);
    const mo = new MutationObserver(() => { if (document.documentElement) { mo.disconnect(); fn(document.documentElement); } });
    mo.observe(document, { childList: true });
  };
  onRoot(root => {
    root.classList.add('android');
    /* ---------- 1. styles ---------- */
    if (window.__TN_CSS) {
      const st = document.createElement('style'); st.id = 'tonada-mobile-css'; st.textContent = window.__TN_CSS;
      root.appendChild(st);
    }
  });

  /* ---------- 2. Media Session -> Android notification / lock screen / headset buttons ---------- */
  const handlers = {};
  const msState = { title: '', artist: '', album: '', art: '', playing: false, pos: 0, dur: 0, rate: 1, has: false };
  let lastSent = '';
  const push = () => {
    if (window.__tnPcMode) return; // the PC is the playback device: connect.js feeds the notification
    const j = JSON.stringify(msState);
    if (j === lastSent) return; lastSent = j;
    send(n => n.media(j));
  };
  try {
    const ms = navigator.mediaSession;
    if (ms) {
      const origSet = ms.setActionHandler && ms.setActionHandler.bind(ms);
      ms.setActionHandler = function (a, f) { handlers[a] = f; try { origSet && origSet(a, f); } catch (e) { } };
      let md = null;
      Object.defineProperty(ms, 'metadata', {
        configurable: true,
        get() { return md; },
        set(v) {
          md = v;
          msState.has = !!v;
          msState.title = v ? String(v.title || '') : ''; msState.artist = v ? String(v.artist || '') : ''; msState.album = v ? String(v.album || '') : '';
          msState.art = v && v.artwork && v.artwork[0] ? String(v.artwork[0].src || '') : '';
          if (!v) { msState.playing = false; msState.pos = 0; msState.dur = 0; }
          push();
        },
      });
      let ps = 'none';
      Object.defineProperty(ms, 'playbackState', {
        configurable: true,
        get() { return ps; },
        set(v) { ps = v; msState.playing = v === 'playing'; push(); },
      });
      const origPos = ms.setPositionState && ms.setPositionState.bind(ms);
      let lastPos = -1, lastAt = 0;
      ms.setPositionState = function (s) {
        try { origPos && origPos(s); } catch (e) { }
        if (!s) return;
        const pos = +s.position || 0, dur = +s.duration || 0, rate = +s.playbackRate || 1, now = Date.now();
        const expected = lastPos + (msState.playing ? (now - lastAt) / 1000 * msState.rate : 0);
        const jump = lastPos < 0 || Math.abs(pos - expected) > 2.5 || dur !== msState.dur || rate !== msState.rate;
        lastPos = pos; lastAt = now;
        msState.pos = pos; msState.dur = dur; msState.rate = rate;
        if (jump) push();
      };
    }
  } catch (e) { }
  // called by the notification / headset buttons / audio focus changes
  window.__tnPushLocal = () => { lastSent = ''; push(); };
  window.__tnMedia = function (action, arg) {
    if (window.__tnMediaRoute && window.__tnMediaRoute(action, arg)) return true; // PC is the device
    if (action === 'noisy') action = 'pause';
    const f = handlers[action];
    if (!f) return false;
    try { f({ action, seekTime: +arg || 0, seekOffset: +arg || 10 }); } catch (e) { return false; }
    return true;
  };

  /* ---------- 3. Android Back button ---------- */
  window.__tnBack = function () {
    try {
      if (window.__tnRCBack && window.__tnRCBack()) return true;
      if (document.querySelector('.menu') && typeof closeMenu === 'function') { closeMenu(); return true; }
      if (typeof dialogs !== 'undefined' && dialogs.length) { dialogs[dialogs.length - 1].close(); return true; }
      if (typeof NP !== 'undefined' && NP.open) { if (typeof musBack === 'function' && musBack()) return true; closeNowPlaying(); return true; }
      if (typeof Nav !== 'undefined' && (Nav.search || (Nav.stack && Nav.stack.length))) {
        if (Nav.search) { Nav.search = ''; renderAll(); } else backView();
        return true;
      }
    } catch (e) { }
    return false;
  };

  /* ---------- 4. long press = right click (context menus) ---------- */
  (function () {
    let timer = 0, sx = 0, sy = 0, tgt = null, fired = 0;
    const clear = () => { clearTimeout(timer); timer = 0; tgt = null; };
    document.addEventListener('touchstart', e => {
      if (e.touches.length !== 1) return clear();
      const t0 = e.touches[0]; sx = t0.clientX; sy = t0.clientY; tgt = e.target;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!tgt) return;
        fired = Date.now();
        const el = tgt; clear();
        try { if (navigator.vibrate) navigator.vibrate(12); } catch (e) { }
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: sx, clientY: sy, button: 2 }));
      }, 480);
    }, { passive: true, capture: true });
    document.addEventListener('touchmove', e => { const t0 = e.touches[0]; if (t0 && (Math.abs(t0.clientX - sx) > 10 || Math.abs(t0.clientY - sy) > 10)) clear(); }, { passive: true, capture: true });
    document.addEventListener('touchend', clear, { passive: true, capture: true });
    document.addEventListener('touchcancel', clear, { passive: true, capture: true });
    // the browser's own long-press contextmenu would double the menu: swallow trusted ones right after ours
    document.addEventListener('contextmenu', e => { if (e.isTrusted) { if (Date.now() - fired < 900) { e.preventDefault(); e.stopImmediatePropagation(); } else if (!/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) { /* let the app's own handler run */ } } }, true);
    // a click that follows a long press must not trigger the row's default action
    document.addEventListener('click', e => { if (Date.now() - fired < 700) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  })();

  /* ---------- 5. app-level tweaks, once the UI scripts have run ---------- */
  const ready = () => {
    try {
      // Mini player (PiP window) makes no sense on a phone
      const hideMini = () => {
        const side = document.getElementById('side'); if (!side || typeof t !== 'function') return;
        const label = t('Mini player');
        side.querySelectorAll('.nav').forEach(b => { if (b.title === label) b.classList.add('hide-android'); });
      };
      new MutationObserver(hideMini).observe(document.getElementById('side'), { childList: true });
      hideMini();

      // Now playing: close button + swipe hint, jump to the second page for queue / lyrics shortcuts
      const np = document.getElementById('np');
      const decorate = () => {
        if (np.hidden || np.classList.contains('mus') || np.querySelector('.np-close')) return;
        const b = document.createElement('button'); b.className = 'ib np-close';
        b.appendChild(ic('x')); b.onclick = () => closeNowPlaying(); np.appendChild(b);
        const hnt = document.createElement('div'); hnt.className = 'np-hint';
        hnt.textContent = (typeof LANG !== 'undefined' && LANG === 'es') ? '‹ desliza para ver la cola y la letra' : '‹ swipe for queue and lyrics';
        (np.querySelector('.left') || np).appendChild(hnt);
      };
      new MutationObserver(decorate).observe(np, { childList: true });
      const page2 = () => setTimeout(() => np.scrollTo({ left: np.clientWidth, behavior: 'smooth' }), 60);
      const origOpen = window.openNowPlaying;
      if (typeof origOpen === 'function') window.openNowPlaying = function (tab) { const r = origOpen.apply(this, arguments); if (tab) page2(); return r; };
      if (typeof QUICK !== 'undefined') for (const k of ['lyrics', 'bookmark']) if (QUICK[k]) { const f = QUICK[k].run; QUICK[k].run = function () { const r = f.apply(this, arguments); page2(); return r; }; }

      // "Exit", the sleep timer and the idle timer ask the engine to quit: on Android that closes the whole app
      if (typeof api !== 'undefined' && api.post) {
        const origPost = api.post;
        api.post = function (u) { if (u === '/api/quit') { send(n => n.quit()); return Promise.resolve(null); } return origPost.apply(api, arguments); };
      }

      // overflow menu: remote control of a PC running Tonada
      if (typeof globalMenu === 'function') {
        const gm = globalMenu;
        window.globalMenu = function () {
          const m = gm.apply(this, arguments);
          const es = typeof LANG !== 'undefined' && LANG === 'es';
          m.unshift({ icon: 'phone', label: es ? 'Dispositivos vinculados…' : 'Linked devices…', run: () => { if (window.__tnRCApi && window.__tnRCApi.openLink) window.__tnRCApi.openLink(); else send(n => n.openRemote()); } }, { sep: true });
          return m;
        };
      }
    } catch (e) { console.warn('tonada-mobile', e); }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(ready, 0)); else setTimeout(ready, 0);

  /* ---------- 6. bridge used by the "Control my PC" screen (transfer playback both ways) ---------- */
  // What this phone is playing, in the format of docs/PROTOCOL.md
  window.__tnSnapshot = function () {
    try {
      const q = P.q, ord = q ? orderOf(q) : [], cur = P.track ? ord.indexOf(P.track.id) : -1;
      if (cur < 0) return '';
      const off = Math.max(0, Math.min(cur - 100, ord.length - 300)), ids = ord.slice(off, off + 300);
      const tr = ids.map(id => S.byId.get(id)).filter(Boolean);
      const items = tr.map(rEnt);
      const start = Math.max(0, tr.findIndex(x => x.id === P.track.id));
      return JSON.stringify({ items, start, pos: (P.deck && P.deck.el && P.deck.el.currentTime) || 0, playing: !!P.playing, name: q ? q.name : '' });
    } catch (e) { return ''; }
  };
  // Plays what the PC was playing (same entries as the PC's own `playTracks` command). Returns "ok:<missing>" or "err:<why>".
  window.__tnPlayEnts = function (json) {
    try {
      const m = JSON.parse(json), list = (m.items || []).slice(0, 3000).map(e => Remote.resolve(e)), tracks = list.filter(Boolean), miss = list.length - tracks.length;
      if (!tracks.length) return 'err:notfound';
      let start = null; for (let i = Math.max(0, m.start | 0); i < list.length; i++) if (list[i]) { start = list[i]; break; }
      const old = S.set.queueConflict; S.set.queueConflict = 'replace';
      Promise.resolve(P.playTracks(tracks, start && start.id, { name: String(m.name || 'PC').slice(0, 40), key: 'remote:pc' }))
        .then(() => { if (+m.pos > 1) P.seek(+m.pos); if (m.play === false) P.pause(true); })
        .catch(() => { }).finally(() => { S.set.queueConflict = old; });
      return 'ok:' + miss;
    } catch (e) { return 'err:' + (e && e.message || e); }
  };
})();
