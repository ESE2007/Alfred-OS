'use strict';
/* Tonada – Web Audio engine: decks, equalizer, bass, virtualizer, reverb, pitch, balance, output device */

const EQ_FREQS = {
  3: [100, 1000, 8000],
  5: [60, 230, 910, 3600, 14000],
  10: [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000],
  15: [25, 40, 63, 100, 160, 250, 400, 630, 1000, 1600, 2500, 4000, 6300, 10000, 16000],
  31: [20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000],
};
const PRESET10 = {
  'Flat': [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass boost': [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  'Treble boost': [0, 0, 0, 0, 0, 1, 2, 4, 5, 6],
  'Rock': [5, 4, 3, 1, -1, -1, 1, 3, 4, 5],
  'Pop': [-1, 1, 3, 4, 3, 0, -1, -1, 1, 2],
  'Jazz': [3, 2, 1, 2, -2, -2, 0, 1, 2, 3],
  'Classical': [4, 3, 3, 2, -1, -1, 0, 2, 3, 4],
  'Vocal': [-2, -3, -3, 1, 4, 4, 3, 1, 0, -1],
  'Electronic': [5, 4, 1, 0, -2, 2, 1, 1, 4, 5],
  'Hip hop': [5, 4, 1, 3, -1, -1, 2, -1, 2, 3],
  'Dance': [5, 7, 5, 0, 2, 3, 5, 4, 3, 0],
  'Acoustic': [4, 4, 3, 1, 2, 1, 3, 3, 3, 2],
  'Loudness': [6, 4, 0, 0, -2, 0, -1, -5, 5, 1],
  'Lounge': [-3, -1, 2, 1, 3, 1, 0, 0, 1, 0],
};
function resamplePreset(gains10, n) {
  const f10 = EQ_FREQS[10].map(Math.log);
  return EQ_FREQS[n].map(f => {
    const x = Math.log(f);
    if (x <= f10[0]) return gains10[0];
    if (x >= f10[9]) return gains10[9];
    let i = 0; while (f10[i + 1] < x) i++;
    const k = (x - f10[i]) / (f10[i + 1] - f10[i]);
    return +(gains10[i] * (1 - k) + gains10[i + 1] * k).toFixed(1);
  });
}
function newEqProfile() {
  const gains = {}; for (const n of [3, 5, 10, 15, 31]) gains[n] = new Array(n).fill(0);
  return { on: true, bands: 10, gains, preamp: 0, bass: 0, virt: 0, preset: 'Flat', reverb: { on: false, decay: 1.8, delay: 20, hf: 0.5, level: 0.25 } };
}

class Deck {
  constructor(ctx, bus) {
    this.el = new Audio();
    this.el.preload = 'auto';
    this.el.crossOrigin = 'anonymous';
    this.src = ctx.createMediaElementSource(this.el);
    this.rg = ctx.createGain();
    this.gain = ctx.createGain();
    this.src.connect(this.rg).connect(this.gain).connect(bus);
    this.track = null; this.tc = false;
  }
  setRG(db) { this.rg.gain.value = Math.pow(10, db / 20); }
}

const Engine = {
  ctx: null, decks: [], ready: false, nodes: {}, pitchNode: null, pitchOk: false, vizData: null,
  init() { return this._initP || (this._initP = this._init()); },
  async _init() {
    if (this.ready) return;
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'playback' });
    const n = this.nodes;
    n.bus = ctx.createGain();
    n.preamp = ctx.createGain();
    n.bass = ctx.createBiquadFilter(); n.bass.type = 'lowshelf'; n.bass.frequency.value = 90;
    n.eqIn = ctx.createGain(); n.eqOut = ctx.createGain();
    // virtualizer (mid/side widening)
    n.vSplit = ctx.createChannelSplitter(2); n.vMerge = ctx.createChannelMerger(2);
    n.vLL = ctx.createGain(); n.vRR = ctx.createGain(); n.vLR = ctx.createGain(); n.vRL = ctx.createGain();
    n.vIn = ctx.createGain(); n.vOut = ctx.createGain(); n.vDry = ctx.createGain();
    // reverb
    n.conv = ctx.createConvolver(); n.wet = ctx.createGain(); n.dry = ctx.createGain(); n.rOut = ctx.createGain(); n.wet.gain.value = 0;
    n.comp = ctx.createDynamicsCompressor(); n.comp.threshold.value = -2; n.comp.knee.value = 3; n.comp.ratio.value = 20; n.comp.attack.value = 0.003; n.comp.release.value = 0.12;
    n.pan = ctx.createStereoPanner();
    n.master = ctx.createGain();
    n.analyser = ctx.createAnalyser(); n.analyser.fftSize = 512; n.analyser.smoothingTimeConstant = 0.82;
    this.vizData = new Uint8Array(n.analyser.frequencyBinCount);
    // pitch shifter
    try {
      await ctx.audioWorklet.addModule('js/pitch-worklet.js');
      this.pitchNode = new AudioWorkletNode(ctx, 'pitch-shifter', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
      this.pitchOk = true;
    } catch (e) { console.warn('pitch worklet unavailable', e); }
    this.decks = [new Deck(ctx, n.bus), new Deck(ctx, n.bus)];
    n.pitchSwitch = ctx.createGain();
    this.filters = [];
    this.wire();
    this.ready = true;
  },
  wire() {
    const n = this.nodes;
    const dis = x => { try { x.disconnect(); } catch { } };
    [n.bus, n.preamp, n.bass, n.eqIn, n.eqOut, n.vIn, n.vOut, n.vDry, n.vSplit, n.vLL, n.vRR, n.vLR, n.vRL, n.vMerge, n.conv, n.wet, n.dry, n.rOut, n.comp, n.pan, n.master, n.analyser].forEach(dis);
    if (this.pitchNode) dis(this.pitchNode);
    this.filters.forEach(dis);
    let head = n.bus;
    if (this.pitchNode) { head.connect(this.pitchNode); head = this.pitchNode; }
    head.connect(n.preamp);
    n.preamp.connect(n.eqIn);
    let prev = n.eqIn;
    for (const f of this.filters) { prev.connect(f); prev = f; }
    prev.connect(n.bass); n.bass.connect(n.eqOut);
    // virtualizer: L' = L + k(L-R)/2 ... implemented with cross gains
    n.eqOut.connect(n.vIn); n.vIn.connect(n.vSplit);
    n.vSplit.connect(n.vLL, 0); n.vSplit.connect(n.vRL, 0); n.vSplit.connect(n.vRR, 1); n.vSplit.connect(n.vLR, 1);
    n.vLL.connect(n.vMerge, 0, 0); n.vRL.connect(n.vMerge, 0, 1); n.vRR.connect(n.vMerge, 0, 1); n.vLR.connect(n.vMerge, 0, 0);
    n.vMerge.connect(n.vOut);
    n.vIn.connect(n.vDry); n.vDry.connect(n.vOut);
    // reverb
    n.vOut.connect(n.dry); n.vOut.connect(n.conv); n.conv.connect(n.wet);
    n.dry.connect(n.rOut); n.wet.connect(n.rOut);
    n.rOut.connect(n.comp); n.comp.connect(n.pan); n.pan.connect(n.master); n.master.connect(n.analyser); n.master.connect(this.ctx.destination);
  },
  setPitch(semi) { if (this.pitchNode) this.pitchNode.parameters.get('pitch').value = Math.pow(2, semi / 12); },
  setMono(on) { try { this.ctx.destination.channelCount = on ? 1 : Math.min(2, this.ctx.destination.maxChannelCount || 2); } catch { } },
  setBalance(b) { this.nodes.pan.pan.value = clamp(b, -1, 1); },
  setVolume(v) { this.nodes.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.015); },
  masterRamp(to, sec) {
    const g = this.nodes.master.gain, t0 = this.ctx.currentTime;
    g.cancelScheduledValues(t0); g.setValueAtTime(g.value, t0); g.linearRampToValueAtTime(to, t0 + Math.max(.01, sec));
  },
  applyProfile(p, sinkMono) {
    if (!this.ready) return;
    const n = this.nodes, ctx = this.ctx;
    const on = p.on;
    const bands = p.bands, freqs = EQ_FREQS[bands];
    if (this.filters.length !== freqs.length || this._bands !== bands) {
      this.filters = freqs.map((f, i) => {
        const b = ctx.createBiquadFilter();
        b.type = i === 0 ? 'lowshelf' : i === freqs.length - 1 ? 'highshelf' : 'peaking';
        b.frequency.value = f; b.Q.value = bands <= 5 ? 0.9 : bands <= 10 ? 1.41 : bands <= 15 ? 2.1 : 4.3;
        return b;
      });
      this._bands = bands; this.wire();
    }
    const g = p.gains[bands] || [];
    this.filters.forEach((f, i) => { f.gain.value = on ? (g[i] || 0) : 0; });
    n.preamp.gain.value = Math.pow(10, (on ? p.preamp : 0) / 20);
    n.bass.gain.value = on ? p.bass : 0;
    // virtualizer
    const k = on ? clamp(p.virt, 0, 1) * 0.6 : 0;
    n.vLL.gain.value = 1 + k / 2; n.vRR.gain.value = 1 + k / 2; n.vLR.gain.value = -k / 2; n.vRL.gain.value = -k / 2;
    n.vDry.gain.value = k > 0 ? 0 : 1;
    n.vLL.gain.value = k > 0 ? 1 + k / 2 : 0; n.vRR.gain.value = k > 0 ? 1 + k / 2 : 0; n.vLR.gain.value = k > 0 ? -k / 2 : 0; n.vRL.gain.value = k > 0 ? -k / 2 : 0;
    // reverb
    const r = p.reverb || {};
    if (on && r.on) {
      const key = [r.decay, r.delay, r.hf].join();
      if (this._rkey !== key) { n.conv.buffer = this.makeIR(r.decay, r.delay, r.hf); this._rkey = key; }
      n.wet.gain.value = clamp(r.level, 0, 1); n.dry.gain.value = 1 - clamp(r.level, 0, 1) * 0.35;
    } else { n.wet.gain.value = 0; n.dry.gain.value = 1; }
  },
  makeIR(decay, delayMs, hf) {
    const ctx = this.ctx, sr = ctx.sampleRate, len = Math.max(1, Math.floor(sr * (decay + delayMs / 1000)));
    const buf = ctx.createBuffer(2, len, sr), pre = Math.floor(sr * delayMs / 1000);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c); let lp = 0;
      for (let i = pre; i < len; i++) {
        const tt = (i - pre) / sr, env = Math.exp(-6.9 * tt / decay);
        const a = clamp(0.05 + (1 - hf) * 0.9 * Math.min(1, tt / decay), 0.02, 0.97); // darker as it decays when hf ratio is low
        lp += (Math.random() * 2 - 1 - lp) * (1 - a);
        d[i] = lp * env * 1.6;
      }
    }
    return buf;
  },
  viz() { if (!this.ready) return null; this.nodes.analyser.getByteFrequencyData(this.vizData); return this.vizData; },
  async setSink(id) {
    if (!this.ctx || !this.ctx.setSinkId) return false;
    try { await this.ctx.setSinkId(id === 'default' ? '' : id); return true; } catch (e) { console.warn(e); return false; }
  },
  async outputs() {
    try {
      const list = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audiooutput');
      return list.map((d, i) => ({ id: d.deviceId, label: d.label || (d.deviceId === 'default' ? t('System default') : `${t('Output device')} ${i + 1}`), group: d.groupId }));
    } catch { return []; }
  },
};

/* ---------- ReplayGain analysis (EBU R128 integrated loudness, K-weighted) ---------- */
async function analyseReplayGain(id, onProgress) {
  const buf = await (await fetch(`/audio/${id}`)).arrayBuffer().catch(() => null);
  let ab;
  const tryDecode = async data => { const c = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(2, 1, 44100); return await c.decodeAudioData(data); };
  try { ab = await tryDecode(buf.slice(0)); }
  catch {
    try { const b2 = await (await fetch(`/audio/${id}?tc=1`)).arrayBuffer(); ab = await tryDecode(b2); } catch { throw new Error(t('Could not decode this file')); }
  }
  const sr = ab.sampleRate, chs = Math.min(2, ab.numberOfChannels);
  // K-weighting biquads (BS.1770) for arbitrary sample rate
  const kw = (() => {
    const f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
    const K = Math.tan(Math.PI * f0 / sr), Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
    const a0 = 1 + K / Q + K * K;
    const s1 = { b: [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0], a: [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0] };
    const f1 = 38.13547087602444, Q2 = 0.5003270373238773, K2 = Math.tan(Math.PI * f1 / sr);
    const a02 = 1 + K2 / Q2 + K2 * K2;
    const s2 = { b: [1, -2, 1], a: [1, 2 * (K2 * K2 - 1) / a02, (1 - K2 / Q2 + K2 * K2) / a02] };
    return [s1, s2];
  })();
  const filt = (x, s) => {
    const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    const [b0, b1, b2] = s.b, [, a1, a2] = s.a;
    for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; y[i] = v; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; }
    return y;
  };
  let peak = 0;
  const filtered = [];
  for (let c = 0; c < chs; c++) {
    const d = ab.getChannelData(c);
    for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; }
    filtered.push(filt(filt(d, kw[0]), kw[1]));
    if (onProgress) onProgress((c + 1) / (chs + 1));
    await sleep(0);
  }
  const blk = Math.round(sr * 0.4), hop = Math.round(sr * 0.1), n = filtered[0].length;
  const ms = [];
  for (let s = 0; s + blk <= n; s += hop) {
    let sum = 0;
    for (let c = 0; c < chs; c++) { const f = filtered[c]; let a = 0; for (let i = s; i < s + blk; i++) a += f[i] * f[i]; sum += a / blk; }
    ms.push(sum);
  }
  if (!ms.length) { let sum = 0; for (let c = 0; c < chs; c++) { let a = 0; for (const v of filtered[c]) a += v * v; sum += a / Math.max(1, n); } ms.push(sum); }
  const lk = v => -0.691 + 10 * Math.log10(v);
  const abs = ms.filter(v => lk(v) > -70);
  const mean = a => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  const rel = lk(mean(abs)) - 10;
  const gated = abs.filter(v => lk(v) > rel);
  const L = lk(mean(gated.length ? gated : abs.length ? abs : ms));
  return { tg: +(-18 - L).toFixed(2), tp: +peak.toFixed(4), lufs: +L.toFixed(2) };
}
