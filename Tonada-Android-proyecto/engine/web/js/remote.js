'use strict';
/* Tonada – mobile remote ("Spotify Connect"-like).
 * The phone app and this player talk through a public MQTT-over-WebSocket relay; every message is
 * AES-256-GCM encrypted end-to-end with a key shared by QR. See docs/PROTOCOL.md. */

const REMOTE_BROKERS = [
  ['wss://broker.hivemq.com:8884/mqtt', 'HiveMQ (public)'],
  ['wss://broker.emqx.io:8084/mqtt', 'EMQX (public)'],
  ['wss://test.mosquitto.org:8081/', 'Mosquitto test (public)'],
];
const R_TE = new TextEncoder(), R_TD = new TextDecoder();
const rb64 = {
  enc(u) { let s = ''; for (const b of u) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
  dec(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; },
};
const rhex = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');
const rnorm = s => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const rKeyF = tr => 'f:' + baseName(tr.p).toLowerCase() + '|' + tr.sz;
const rKeyT = tr => 't:' + rnorm(tr.ar) + '|' + rnorm(tr.t0 != null ? tr.t0 : tr.t);
const rEnt = tr => ({ k: rKeyF(tr), a: rKeyT(tr), t: tr.t0 != null ? tr.t0 : tr.t, ar: tr.ar || '', al: tr.al || '', d: Math.round(tr.d || 0) });
const rVar = n => { const o = []; do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 128; o.push(b); } while (n > 0); return o; };
const rStr = s => { const b = R_TE.encode(s); return [b.length >> 8, b.length & 255, ...b]; };

/* ---------- AES-GCM box ---------- */
class RCrypto {
  static async create(keyBytes) { const c = new RCrypto(); c.key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt', 'decrypt']); return c; }
  async seal(obj, topic) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: R_TE.encode(topic), tagLength: 128 }, this.key, R_TE.encode(JSON.stringify(obj))));
    const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12); return out;
  }
  async open(bytes, topic) {
    if (bytes.length < 12 + 16) return null;
    try {
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: R_TE.encode(topic), tagLength: 128 }, this.key, bytes.slice(12));
      return JSON.parse(R_TD.decode(pt));
    } catch { return null; }
  }
}

/* ---------- minimal MQTT 3.1.1 over WebSocket (QoS 0) ---------- */
class MqttWS {
  constructor(o) { Object.assign(this, o); this.buf = new Uint8Array(0); this.ws = null; this.alive = false; this.retry = 0; this.closed = false; this.lastRx = 0; this.timers = {}; }
  open() { this.closed = false; this._connect(); }
  _connect() {
    clearTimeout(this.timers.re); this.status('connecting');
    let ws; try { ws = new WebSocket(this.url, 'mqtt'); } catch (e) { this.status('error', e.message); return this._later(); }
    ws.binaryType = 'arraybuffer'; this.ws = ws; this.buf = new Uint8Array(0);
    ws.onopen = () => ws.send(this._connectPkt());
    ws.onmessage = ev => { if (this.ws === ws && ev.data instanceof ArrayBuffer) this._feed(new Uint8Array(ev.data)); };
    ws.onclose = () => { if (this.ws === ws) this._down(); };
    ws.onerror = () => { };
  }
  _down() { clearInterval(this.timers.ping); this.ws = null; this.alive = false; if (!this.closed) { this.status('offline'); this._later(); } }
  _later() { const d = Math.min(60000, 2000 * 2 ** Math.min(this.retry++, 5)) + Math.random() * 500; clearTimeout(this.timers.re); this.timers.re = setTimeout(() => { if (!this.closed) this._connect(); }, d); }
  close() {
    this.closed = true; clearTimeout(this.timers.re); clearInterval(this.timers.ping);
    const ws = this.ws; this.ws = null; this.alive = false;
    if (ws) { try { ws.send(new Uint8Array([0xE0, 0])); } catch { } try { ws.close(); } catch { } }
    this.status('off');
  }
  _connectPkt() {
    const w = this.will, vh = [0, 4, 0x4D, 0x51, 0x54, 0x54, 4, w ? 0x26 : 0x02, 0, 30];
    const pl = [...rStr(this.clientId)];
    if (w) pl.push(...rStr(w.topic), w.payload.length >> 8, w.payload.length & 255, ...w.payload);
    return new Uint8Array([0x10, ...rVar(vh.length + pl.length), ...vh, ...pl]);
  }
  _feed(u) {
    const nb = new Uint8Array(this.buf.length + u.length); nb.set(this.buf); nb.set(u, this.buf.length); this.buf = nb;
    for (;;) {
      if (this.buf.length < 2) return;
      let mul = 1, len = 0, i = 1, b;
      do { if (i >= this.buf.length) return; b = this.buf[i++]; len += (b & 127) * mul; mul *= 128; if (mul > 128 ** 4) { try { this.ws.close(); } catch { } return; } } while (b & 128);
      if (this.buf.length < i + len) return;
      const type = this.buf[0] >> 4, flags = this.buf[0] & 15, body = this.buf.slice(i, i + len);
      this.buf = this.buf.slice(i + len);
      this._pkt(type, flags, body);
    }
  }
  _pkt(type, flags, body) {
    this.lastRx = Date.now();
    if (type === 2) { // CONNACK
      if (body[1] !== 0) { this.status('error', 'broker refused the connection (' + body[1] + ')'); try { this.ws.close(); } catch { } return; }
      this.alive = true; this.retry = 0; this.status('online');
      const t = R_TE.encode(this.sub);
      this._send(new Uint8Array([0x82, ...rVar(2 + 2 + t.length + 1), 0, 1, t.length >> 8, t.length & 255, ...t, 0]));
      clearInterval(this.timers.ping); this.timers.ping = setInterval(() => this._ping(), 15000);
      if (this.onOpen) this.onOpen();
    } else if (type === 3) { // PUBLISH
      const qos = (flags >> 1) & 3, tl = (body[0] << 8) | body[1], topic = R_TD.decode(body.subarray(2, 2 + tl));
      let p = 2 + tl;
      if (qos > 0) { const pid = (body[p] << 8) | body[p + 1]; p += 2; if (qos === 1) this._send(new Uint8Array([0x40, 2, pid >> 8, pid & 255])); }
      this.onMessage(topic, body.slice(p));
    }
  }
  _ping() { if (!this.alive) return; if (Date.now() - this.lastRx > 50000) { try { this.ws.close(); } catch { } return; } this._send(new Uint8Array([0xC0, 0])); }
  _send(u) { try { if (this.ws && this.ws.readyState === 1) this.ws.send(u); } catch { } }
  publish(topic, payload, retain) {
    if (!this.alive) return false;
    const t = R_TE.encode(topic), hdr = [0x30 | (retain ? 1 : 0), ...rVar(2 + t.length + payload.length), t.length >> 8, t.length & 255];
    const out = new Uint8Array(hdr.length + t.length + payload.length); out.set(hdr); out.set(t, hdr.length); out.set(payload, hdr.length + t.length);
    this._send(out); return true;
  }
}

/* ---------- the remote ---------- */
const Remote = {
  cfg: { enabled: false, room: '', key: '', broker: REMOTE_BROKERS[0][0], name: 'Tonada PC' },
  status: 'off', detail: '', mq: null, cx: null, seen: new Set(), peers: new Map(), ph: new Map(), artK: null, _chain: Promise.resolve(), _ix: null, _t: {},
  tPc() { return `tonada/v1/${this.cfg.room}/pc`; },
  tM() { return `tonada/v1/${this.cfg.room}/m`; },
  save() { KV.set('remote', this.cfg); },
  set(s, d) { this.status = s; this.detail = d || ''; bus.emit('remote'); },
  get online() { return !!(this.mq && this.mq.alive); },
  get phones() { const now = Date.now(); return [...this.peers.values()].filter(p => now - p.last < 100000); },

  async init() {
    const c = await KV.load('remote', null);
    if (c && typeof c === 'object') Object.assign(this.cfg, c);
    if (!this.cfg.name) this.cfg.name = 'Tonada PC';
    const s = () => this.sched();
    for (const e of ['state', 'shuffle', 'repeat', 'volume', 'fav', 'speed']) bus.on(e, s);
    bus.on('track', () => { this.sched(); this.pubArt(); this.schedQ(); });
    bus.on('queue', () => this.schedQ());
    bus.on('time', ct => { const exp = this._lp + (P.playing ? (Date.now() - this._lpAt) / 1000 : 0); if (this.online && Math.abs(ct - (exp || 0)) > 2.5) this.sched(); });
    setInterval(() => { if (this.online) this.pubState(); }, 5000);
    if (this.cfg.enabled && this.cfg.room && this.cfg.key) this.start();
  },
  ensureKeys() { if (!this.cfg.room || !this.cfg.key) { this.cfg.room = rhex(16); this.cfg.key = rb64.enc(crypto.getRandomValues(new Uint8Array(32))); this.save(); } },
  pairUrl() { const c = this.cfg; return `tonada://pair?v=1&r=${c.room}&k=${c.key}&b=${encodeURIComponent(c.broker)}&n=${encodeURIComponent((c.name || 'Tonada PC').slice(0, 24))}`; },

  async start() {
    this.stop(true);
    this.ensureKeys();
    if (!window.crypto || !crypto.subtle) { this.set('error', t('This window cannot encrypt (insecure context).')); return; }
    try {
      this.cx = await RCrypto.create(rb64.dec(this.cfg.key));
      const will = await this.cx.seal({ t: 'state', v: 1, off: 1, ts: 0 }, this.tPc());
      this.mq = new MqttWS({
        url: this.cfg.broker, clientId: 'tonada-pc-' + rhex(5), will: { topic: this.tPc(), payload: will }, sub: this.tM(),
        status: (s, d) => this.set(s, d), onMessage: (tp, p) => this.onRaw(tp, p), onOpen: () => { this.pubAll(); this.toPhone('*', 'sync'); },
      });
      this.mq.open();
    } catch (e) { this.set('error', e.message); }
  },
  async stop(silent) {
    const mq = this.mq; this.mq = null;
    if (mq) {
      if (mq.alive && this.cx && !silent) { try { mq.publish(this.tPc(), await this.cx.seal({ t: 'state', v: 1, off: 1, ts: Date.now() }, this.tPc()), true); } catch { } }
      mq.close();
    }
    if (!silent) { this.ph.clear(); this.set('off'); bus.emit('phones'); }
  },
  /** join the group of a code made by a PHONE ("create link" in the phone app): this PC then sees / controls those phones */
  async adopt(text) {
    let u; try { u = new URL(String(text).trim().replace(/^tonada:\/\/pair\?/, 'https://x/?')); } catch { return false; }
    const r = u.searchParams.get('r') || '', k = u.searchParams.get('k') || '', b = u.searchParams.get('b') || '';
    if (!/^[0-9a-f]{32}$/.test(r) || !/^[A-Za-z0-9_-]{43}$/.test(k) || !/^wss?:\/\//.test(b)) return false;
    await this.stop(true); Object.assign(this.cfg, { room: r, key: k, broker: b, enabled: true }); this.peers.clear(); this.ph.clear(); this.save();
    await this.start(); bus.emit('remote'); bus.emit('phones'); return true;
  },
  async setEnabled(on) { this.cfg.enabled = !!on; this.ensureKeys(); this.save(); if (on) await this.start(); else await this.stop(); },
  async setBroker(url) { this.cfg.broker = url; this.save(); if (this.cfg.enabled) await this.start(); else bus.emit('remote'); },
  async reset() { await this.stop(); this.cfg.room = ''; this.cfg.key = ''; this.peers.clear(); this.ph.clear(); this.ensureKeys(); this.save(); if (this.cfg.enabled) await this.start(); bus.emit('remote'); },

  /* --- publishing --- */
  async pub(obj, retain) { if (!this.online) return; try { this.mq.publish(this.tPc(), await this.cx.seal(obj, this.tPc()), retain); } catch (e) { console.warn(e); } },
  sched(ms = 200) { clearTimeout(this._t.s); this._t.s = setTimeout(() => this.pubState(), ms); },
  schedQ() { clearTimeout(this._t.q); this._t.q = setTimeout(() => this.pubQueue(), 400); },
  async pubState() {
    if (!this.online) return;
    const tr = P.track, q = P.q, ord = q ? orderOf(q) : [];
    this._lp = P.time || 0; this._lpAt = Date.now();
    await this.pub({
      t: 'state', v: 1, ts: Date.now(), name: this.cfg.name, playing: !!P.playing, pos: +(P.time || 0).toFixed(2), dur: +(P.duration || 0).toFixed(2),
      vol: +(P.vol || 0).toFixed(3), muted: !!P.muted, shuffle: !!P.shuffle, repeat: { queue: 'all', song: 'one' }[P.repeat] || 'off', speed: +(P.speed || 1).toFixed(2),
      fav: !!(tr && S.favorites.has(tr.id)), cur: tr ? rEnt(tr) : null, qi: tr ? ord.indexOf(tr.id) : -1, qn: ord.length, q: q ? q.name : '',
    }, true);
  },
  async pubQueue() {
    if (!this.online) return;
    const q = P.q, ord = q ? orderOf(q) : [], cur = q ? ord.indexOf(q.curId) : -1;
    const off = Math.max(0, Math.min(cur - 30, ord.length - 300)), items = ord.slice(off, off + 300).map(id => { const x = S.byId.get(id); return x ? rEnt(x) : { k: '', a: '', t: '?', ar: '', al: '', d: 0 }; });
    await this.pub({ t: 'queue', ts: Date.now(), off, total: ord.length, cur, name: q ? q.name : '', items });
  },
  async thumb(tr) {
    if (!S.set.loadArt) return '';
    const r = await fetch(artUrl(tr, 256)); if (!r.ok) return '';
    const bmp = await createImageBitmap(await r.blob()), c = document.createElement('canvas'); c.width = c.height = 256;
    const g = c.getContext('2d'), s = Math.min(bmp.width, bmp.height);
    g.drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, 256, 256);
    const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.8));
    return rb64.enc(new Uint8Array(await blob.arrayBuffer()));
  },
  async pubArt(force) {
    const tr = P.track; if (!tr || !this.online) return;
    const k = rKeyF(tr); if (!force && k === this.artK) return; this.artK = k;
    let d = ''; try { d = await this.thumb(tr); } catch { }
    if (P.track === tr) await this.pub({ t: 'art', ts: Date.now(), k, d });
  },
  async pubAll() { await this.pubState(); await this.pubQueue(); await this.pubArt(true); },

  /* --- commands --- */
  async onRaw(topic, payload) {
    if (topic !== this.tM() || !this.cx) return;
    const m = await this.cx.open(payload, topic);
    if (m && /^p(state|queue|art|ack)$/.test(m.t)) return this.onPhone(m);   // a phone's own player (see docs/PROTOCOL.md §6)
    if (!m || m.t !== 'cmd' || typeof m.c !== 'string') return;
    if (Math.abs(Date.now() - (+m.ts || 0)) > 300000 || !m.n || this.seen.has(m.n)) return;
    this.seen.add(m.n); if (this.seen.size > 500) this.seen.delete(this.seen.values().next().value);
    if (m.did) { const pp = this.ph.get(m.did); if (pp) pp.last = Date.now(); const known = this.peers.has(m.did); this.peers.set(m.did, { name: String(m.dn || 'Phone').slice(0, 40), last: Date.now() }); if (!known) bus.emit('remote'); }
    this._chain = this._chain.then(() => this.handle(m)).catch(e => console.warn(e));
  },
  index() {
    if (this._ix && this._ix.src === S.tracks && this._ix.n === S.tracks.length) return this._ix;
    const f = new Map(), tm = new Map();
    for (const tr of S.tracks) { f.set(rKeyF(tr), tr); const a = rKeyT(tr); (tm.get(a) || tm.set(a, []).get(a)).push(tr); }
    return (this._ix = { src: S.tracks, n: S.tracks.length, f, t: tm });
  },
  resolve(e) {
    if (!e || typeof e !== 'object') return null;
    const ix = this.index(), hit = ix.f.get(e.k); if (hit) return hit;
    const l = ix.t.get(e.a) || []; if (!l.length) return null;
    return l.find(x => Math.abs((x.d || 0) - (e.d || 0)) <= 3) || (l.length === 1 ? l[0] : null);
  },
  async handle(m) { return this.exec(m, obj => this.pub(obj), ms => this.sched(ms)); },
  /** Runs a command on THIS player. `reply` publishes the answer, `after` schedules a state publication.
   *  The phone app runs the very same code for the commands the PC sends to it (docs/PROTOCOL.md §6). */
  async exec(m, reply, after) {
    const ack = (ok, extra) => reply({ t: 'ack', ts: Date.now(), n: m.n, ok, ...extra });
    if (window.__tnDevEnter) __tnDevEnter(m);   // devices.js / tonada-connect.js: commands for THIS player must not be re-routed
    try {
      switch (m.c) {
        case 'hello': case 'sync': await this.pubAll(); return;
        case 'hb': return;
        case 'toggle': if (P.playing) P.pause(); else await P.play(); break;
        case 'play': await P.play(); break;
        case 'pause': P.pause(); break;
        case 'next': await P.next(); break;
        case 'prev': await P.prev(); break;
        case 'seek': P.seek(Math.max(0, +m.pos || 0)); break;
        case 'vol': P.setVolume(Math.max(0, Math.min(1, +m.v || 0))); break;
        case 'shuffle': P.setShuffle(!!m.on); break;
        case 'repeat': { const mode = { off: 'off', all: 'queue', one: 'song' }[m.m]; if (mode) P.setRepeat(mode); break; }
        case 'fav': if (P.track && !!m.on !== S.favorites.has(P.track.id)) toggleFavCur(); break;
        case 'jump': {
          const q = P.q; if (!q) return ack(false, { err: 'noqueue' });
          const ord = orderOf(q); let id = ord[m.i | 0]; const x = id && S.byId.get(id);
          if (!x || (m.k && rKeyF(x) !== m.k)) { id = ord.find(i => { const y = S.byId.get(i); return y && rKeyF(y) === m.k; }); }
          if (!id) return ack(false, { err: 'notfound' });
          await P.jumpTo(id); break;
        }
        case 'playTracks': {
          const list = (Array.isArray(m.items) ? m.items : []).slice(0, 3000).map(e => this.resolve(e)), tracks = list.filter(Boolean), miss = list.length - tracks.length;
          if (!tracks.length) return ack(false, { err: 'notfound', miss });
          let start = null; for (let i = Math.max(0, m.start | 0); i < list.length; i++) if (list[i]) { start = list[i]; break; }
          const old = S.set.queueConflict; S.set.queueConflict = 'replace';
          try { await P.playTracks(tracks, start && start.id, { name: String(m.name || 'Mobile').slice(0, 40), key: 'remote:mobile' }); } finally { S.set.queueConflict = old; }
          if (+m.pos > 1) P.seek(+m.pos);
          if (m.play === false) P.pause(true);
          return void (await ack(true, { miss }), after(0));
        }
        case 'enqueue': {
          const tracks = (Array.isArray(m.items) ? m.items : []).slice(0, 3000).map(e => this.resolve(e)).filter(Boolean);
          if (!tracks.length) return ack(false, { err: 'notfound' });
          P.addToQueue(tracks, m.where === 'next' ? 'next' : 'end'); break;
        }
        default: return ack(false, { err: 'unknown' });
      }
      await ack(true); after(50);
    } catch (e) { console.warn(e); await ack(false, { err: String(e && e.message || e) }); }
    finally { if (window.__tnDevLeave) __tnDevLeave(); }
  },

  /** What THIS player is playing, in the format of docs/PROTOCOL.md (used to hand the music over to another device). */
  snapshot() {
    try {
      const q = P.q, ord = q ? orderOf(q) : [], cur = P.track ? ord.indexOf(P.track.id) : -1;
      if (cur < 0) return null;
      const off = Math.max(0, Math.min(cur - 100, ord.length - 300)), tr = ord.slice(off, off + 300).map(id => S.byId.get(id)).filter(Boolean);
      return { items: tr.map(rEnt), start: Math.max(0, tr.findIndex(x => x.id === P.track.id)), pos: (P.deck && P.deck.el && P.deck.el.currentTime) || 0, playing: !!P.playing, name: q ? q.name : '' };
    } catch (e) { return null; }
  },
  /** Plays what another device was playing (same entries as the `playTracks` command). Resolves to {ok, miss} or {err}. */
  async playEnts(m) {
    const list = (m.items || []).slice(0, 3000).map(e => this.resolve(e)), tracks = list.filter(Boolean), miss = list.length - tracks.length;
    if (!tracks.length) return { err: 'notfound' };
    let start = null; for (let i = Math.max(0, m.start | 0); i < list.length; i++) if (list[i]) { start = list[i]; break; }
    const old = S.set.queueConflict; S.set.queueConflict = 'replace';
    try { await P.playTracks(tracks, start && start.id, { name: String(m.name || 'Remote').slice(0, 40), key: 'remote:other' }); } finally { S.set.queueConflict = old; }
    if (+m.pos > 1) P.seek(+m.pos);
    if (m.play === false) P.pause(true);
    return { ok: true, miss };
  },

  /* --- the PC as a controller of phones (docs/PROTOCOL.md §6) --- */
  onPhone(m) {
    const did = String(m.did || ''); if (!did) return;
    if (m.ts && Math.abs(Date.now() - m.ts) > 300000) return;   // stale or replayed
    let p = this.ph.get(did); const isNew = !p;
    if (!p) this.ph.set(did, p = { did, name: 'Phone', s: null, rx: 0, q: null, art: {}, last: 0, acks: new Map() });
    p.last = Date.now(); if (m.dn) p.name = String(m.dn).slice(0, 40);
    if (m.t === 'pstate') { p.s = m; p.rx = Date.now() - 0; }
    else if (m.t === 'pqueue') p.q = m;
    else if (m.t === 'part') { p.art[m.k] = m.d ? 'data:image/jpeg;base64,' + m.d.replace(/-/g, '+').replace(/_/g, '/') : ''; const ks = Object.keys(p.art); if (ks.length > 14) delete p.art[ks[0]]; }
    else if (m.t === 'pack') { if (!m.ok && !m.f && window.__tnPhoneAck) __tnPhoneAck(p, m); return; }   // m.f: the answer is for another phone's command
    bus.emit('phones', did, m.t, isNew);
  },
  /** phones alive recently: their app republishes every 5 s while it runs and sends a heartbeat every 40 s */
  phoneList() { const now = Date.now(); return [...this.ph.values()].filter(p => now - p.last < 55000 && p.s && !p.s.off); },
  async toPhone(did, c, params) {
    if (!this.online) return false;
    await this.pub({ t: 'pcmd', ts: Date.now(), n: rhex(8), to: did || '*', c, ...(params || {}) });
    return true;
  },
};

/* ---------- UI: settings section + pairing dialog ---------- */
function remoteStatusText() {
  const R = Remote;
  if (!R.cfg.enabled) return t('Off');
  const n = R.phones.length;
  switch (R.status) {
    case 'online': return t('Connected') + (n ? ' · ' + n + ' ' + (n === 1 ? t('phone') : t('phones')) : ' · ' + t('waiting for a phone'));
    case 'connecting': return t('Connecting…');
    case 'offline': return t('Reconnecting…');
    case 'error': return t('Error') + ': ' + R.detail;
    default: return t('Off');
  }
}
function remoteSettingsItems() {
  const R = Remote;
  const custom = (label, desc, ctl, wide) => ({ label, desc, ctl, wide });
  return [
    custom(t('Enable mobile remote'), t('Lets the Tonada mobile app see and control this player from anywhere. Everything is end-to-end encrypted.'), () => sw(R.cfg.enabled, v => R.setEnabled(v))),
    custom(t('Status'), null, () => { const el = h('span', { style: { color: 'var(--fg2)' } }, remoteStatusText()); const off = bus.on('remote', () => { if (!el.isConnected) { off(); return; } el.textContent = remoteStatusText(); }); return el; }),
    custom(t('Device name'), t('Shown in the phone app'), () => h('input', { type: 'text', value: R.cfg.name, maxlength: 24, style: { width: '230px' }, onchange: e => { R.cfg.name = e.target.value.trim() || 'Tonada PC'; R.save(); R.sched(0); } })),
    custom(t('Relay server'), t('A public MQTT server that only forwards encrypted messages: it cannot read them. After changing it, scan the QR code again on the phone.'), () => {
      const known = REMOTE_BROKERS.some(b => b[0] === R.cfg.broker);
      const sel = h('select', { onchange: async e => { if (e.target.value === '__custom') { const v = await promptBox(t('Relay server'), R.cfg.broker, 'wss://host:port/mqtt'); if (v && /^wss?:\/\//i.test(v)) R.setBroker(v.trim()); else toast(t('Enter a ws:// or wss:// address'), true); } else R.setBroker(e.target.value); } },
        REMOTE_BROKERS.map(([u, n]) => h('option', { value: u, selected: u === R.cfg.broker }, n)), h('option', { value: '__custom', selected: !known }, known ? t('Custom…') : R.cfg.broker));
      return sel;
    }, true),
    custom(t('Pair a phone'), t('Shows a QR code for the Tonada mobile app.'), () => h('button', { class: 'btn sm primary', onclick: openRemotePair }, ic('phone', 'sm'), t('Show QR code…'))),
    custom(t('Unpair all phones'), t('Creates a new secret: every phone has to be paired again.'), () => h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmBox(t('All paired phones will lose access. Continue?'), t('Unpair'), true)) { await R.reset(); toast(t('Done')); } } }, t('Unpair…'))),
  ];
}
async function openRemotePair() {
  const R = Remote;
  if (!R.cfg.enabled) await R.setEnabled(true); else R.ensureKeys();
  const url = R.pairUrl(), stat = h('div', { style: { fontSize: '13px', color: 'var(--fg2)', textAlign: 'center' } }, remoteStatusText());
  const off = bus.on('remote', () => { if (!stat.isConnected) { off(); return; } stat.textContent = remoteStatusText(); });
  let qr; try { qr = QR.canvas(url, 5); qr.style.cssText = 'width:min(100%,330px);height:auto;border-radius:12px;image-rendering:pixelated'; } catch (e) { qr = h('div', null, e.message); }
  const code = h('textarea', { readonly: true, rows: 3, style: { width: '100%', fontSize: '11px', fontFamily: 'monospace' }, onclick: e => e.target.select() }, url);
  const joinIn = h('input', { type: 'text', placeholder: 'tonada://pair?…', style: { flex: 1 } });
  dialog({
    title: t('Pair a phone'),
    body: h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', alignItems: 'center' } },
      h('div', { style: { color: 'var(--fg2)', fontSize: '13px', textAlign: 'center' } }, t('Open the Tonada mobile app, choose "Pair with PC" and scan this code.')),
      qr, stat,
      h('details', { style: { width: '100%' } }, h('summary', { style: { cursor: 'pointer', color: 'var(--fg2)', fontSize: '13px' } }, t('Can\'t scan? Use the text code')), code),
      h('div', { style: { fontSize: '12px', color: 'var(--fg3)', textAlign: 'center' } }, t('Keep this code private: whoever has it can control your player.')),
      h('details', { style: { width: '100%' } }, h('summary', { style: { cursor: 'pointer', color: 'var(--fg2)', fontSize: '13px' } }, t('Join the link of a phone instead')),
        h('div', { style: { display: 'flex', gap: '8px', marginTop: '8px' } }, joinIn,
          h('button', { class: 'btn', onclick: async () => { if (await Remote.adopt(joinIn.value)) { toast(t('Joined. This PC now sees the phones of that link.')); joinIn.value = ''; } else toast(t('That code is not valid.')); } }, t('Join'))))),
    buttons: [{ label: t('Close'), primary: true }],
  });
}

/* ---------- RV: "what is playing on the OTHER device" (shared by the PC and the Android app) ----------
 * While another device is the active player (PC → phone, or phone → PC / other phone) the library lists and the
 * Now Playing screen must show THAT device's song, not the idle local player's. devices.js (PC) and
 * tonada-connect.js (Android) install a provider; everything else only reads. */
const RV = window.RV = {
  provider: null,
  _ec: new WeakMap(),
  sig: '',
  /** { cur:{k,a,t,ar,al,d}, playing, name, did, art } of the remote device, or null when this device is the player */
  get() { try { return RV.provider ? RV.provider() : null; } catch (e) { return null; } },
  active() { return !!RV.get(); },
  /** does library track `tr` correspond to the song the other device is playing? */
  match(tr) {
    const v = RV.get(), c = v && v.cur; if (!c || !tr) return false;
    let e = RV._ec.get(tr); if (!e) { e = rEnt(tr); RV._ec.set(tr, e); }
    if (c.k && c.k === e.k) return true;
    return !!(c.a && c.a === e.a && Math.abs((c.d || 0) - (e.d || 0)) <= 3);
  },
  /** library track for ANY entity {k,a,d} (cached), or null */
  locate(c) {
    if (!c) return null; const key = (c.k || '') + '|' + (c.a || '') + '|' + S.tracks.length; RV._lc = RV._lc || new Map();
    if (RV._lc.has(key)) return RV._lc.get(key);
    let r = null; for (const tr of S.tracks) { let e = RV._ec.get(tr); if (!e) { e = rEnt(tr); RV._ec.set(tr, e); } if ((c.k && c.k === e.k) || (c.a && c.a === e.a && Math.abs((c.d || 0) - (e.d || 0)) <= 3)) { r = tr; break; } }
    if (RV._lc.size > 200) RV._lc.clear(); RV._lc.set(key, r); return r;
  },
  /** the library track the remote song corresponds to (or null: it is not in this library) */
  find() {
    const v = RV.get(), c = v && v.cur; if (!c) return null;
    const key = (c.k || '') + '|' + (c.a || '') + '|' + S.tracks.length;
    if (RV._fk === key) return RV._fr;
    let r = null; for (const tr of S.tracks) if (RV.match(tr)) { r = tr; break; }
    RV._fk = key; RV._fr = r; return r;
  },
  /** call whenever the remote song / device / play state may have changed: lists repaint only on a real change */
  poke() {
    const v = RV.get(), s = v ? (v.did || '') + '|' + ((v.cur && (v.cur.k || v.cur.a)) || '') + '|' + (v.playing ? 1 : 0) + '|' + ((v.cur && v.art && v.art(v.cur)) ? 1 : 0) : '';
    if (s === RV.sig) return; RV.sig = s; bus.emit('rview');
  },
};
