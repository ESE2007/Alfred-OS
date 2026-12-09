// Granular delay-line pitch shifter (independent of playback speed).
class PitchShifter extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'pitch', defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: 'k-rate' }]; }
  constructor() {
    super();
    this.N = 16384; this.W = 2205; this.bufs = []; this.w = 0; this.phase = 0;
  }
  process(inputs, outputs, params) {
    const inp = inputs[0], out = outputs[0];
    if (!inp.length) return true;
    const pitch = params.pitch[0], N = this.N, W = this.W;
    while (this.bufs.length < inp.length) this.bufs.push(new Float32Array(N));
    const len = out[0].length;
    if (Math.abs(pitch - 1) < 1e-4) { for (let c = 0; c < out.length; c++) out[c].set(inp[Math.min(c, inp.length - 1)]); // keep delay buffers warm
      for (let i = 0; i < len; i++) { for (let c = 0; c < inp.length; c++) this.bufs[c][(this.w + i) & (N - 1)] = inp[c][i]; }
      this.w = (this.w + len) & (N - 1); return true; }
    const inc = (1 - pitch) / W;
    for (let i = 0; i < len; i++) {
      const wi = (this.w + i) & (N - 1);
      for (let c = 0; c < inp.length; c++) this.bufs[c][wi] = inp[c][i];
      let p0 = this.phase, p1 = this.phase + 0.5; if (p1 >= 1) p1 -= 1;
      const g0 = 0.5 - 0.5 * Math.cos(2 * Math.PI * p0), g1 = 0.5 - 0.5 * Math.cos(2 * Math.PI * p1);
      const d0 = p0 * W + 1, d1 = p1 * W + 1;
      for (let c = 0; c < out.length; c++) {
        const b = this.bufs[Math.min(c, this.bufs.length - 1)];
        const r0 = wi - d0, r1 = wi - d1;
        const i0 = Math.floor(r0), f0 = r0 - i0, i1 = Math.floor(r1), f1 = r1 - i1;
        const s0 = b[i0 & (N - 1)] * (1 - f0) + b[(i0 + 1) & (N - 1)] * f0;
        const s1 = b[i1 & (N - 1)] * (1 - f1) + b[(i1 + 1) & (N - 1)] * f1;
        out[c][i] = s0 * g0 + s1 * g1;
      }
      this.phase += inc; if (this.phase >= 1) this.phase -= 1; else if (this.phase < 0) this.phase += 1;
    }
    this.w = (this.w + len) & (N - 1);
    return true;
  }
}
registerProcessor('pitch-shifter', PitchShifter);
