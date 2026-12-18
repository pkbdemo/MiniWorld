/** 程式合成的小音效：不需要任何音檔。 */
export class Sound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  muted: boolean;

  constructor() {
    this.muted = localStorage.getItem('miniworld.muted') === '1';
  }

  /** 瀏覽器要求在使用者互動後才能啟動音訊 */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    this.ctx = new Ctx();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.35;
    this.master.connect(this.ctx.destination);
  }

  setMuted(m: boolean): void {
    this.muted = m;
    localStorage.setItem('miniworld.muted', m ? '1' : '0');
  }

  private tone(freq: number, start: number, dur: number, type: OscillatorType, vol: number, slideTo?: number): void {
    if (!this.ctx || !this.master || this.muted) return;
    const t0 = this.ctx.currentTime + start;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  private noise(start: number, dur: number, vol: number, freq: number): void {
    if (!this.ctx || !this.master || this.muted) return;
    const t0 = this.ctx.currentTime + start;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    const g = this.ctx.createGain();
    g.gain.value = vol;
    src.connect(filter).connect(g).connect(this.master);
    src.start(t0);
  }

  click(): void {
    this.tone(880, 0, 0.05, 'triangle', 0.12);
  }

  build(): void {
    this.noise(0, 0.07, 0.6, 900);
    this.noise(0.09, 0.07, 0.5, 700);
    this.tone(220, 0, 0.12, 'triangle', 0.15);
  }

  station(): void {
    this.tone(784, 0, 0.35, 'sine', 0.18);
    this.tone(988, 0.16, 0.45, 'sine', 0.16);
  }

  whistle(): void {
    this.tone(660, 0, 0.5, 'square', 0.035, 700);
    this.tone(830, 0, 0.5, 'square', 0.03, 880);
    this.tone(660, 0.58, 0.32, 'square', 0.035);
    this.tone(830, 0.58, 0.32, 'square', 0.03);
  }

  coin(): void {
    this.tone(1318, 0, 0.09, 'square', 0.04);
    this.tone(1760, 0.07, 0.18, 'square', 0.04);
  }

  error(): void {
    this.tone(220, 0, 0.14, 'sawtooth', 0.05, 180);
  }

  goal(): void {
    [523, 659, 784, 1047].forEach((f, i) => this.tone(f, i * 0.09, 0.3, 'triangle', 0.14));
  }
}
