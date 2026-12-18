/**
 * Generative Web Audio API Miniature Soundscape (zero external audio files).
 * Synthesizes gentle tactile rail clicks, soft music-box pentatonic chords,
 * miniature train whistles, and close-up chug rhythm.
 */
export class Soundscape {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private enabled = false;
  private chimeTimer = 3.2;
  private chugTimer = 0;

  // Warm C-major pentatonic scale frequencies (music-box miniature feel)
  private scale = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25];

  isEnabled(): boolean {
    return this.enabled;
  }

  toggle(): boolean {
    this.enabled = !this.enabled;
    if (this.enabled) {
      this.ensureContext();
      this.playTone(523.25, 0.16, 'sine', 0.08);
    } else if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.08);
    }
    return this.enabled;
  }

  private ensureContext(): AudioContext | null {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.32;
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    if (this.masterGain) {
      this.masterGain.gain.setTargetAtTime(0.32, this.ctx.currentTime, 0.08);
    }
    return this.ctx;
  }

  private playTone(
    freq: number,
    duration: number,
    type: OscillatorType = 'sine',
    volume = 0.08,
    delay = 0
  ): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playPinPlace(): void {
    this.playTone(440, 0.09, 'triangle', 0.09);
    this.playTone(659.25, 0.12, 'sine', 0.06, 0.03);
  }

  playRouteComplete(): void {
    // Cozy miniature station chime + soft two-tone whistle
    this.playTone(392.0, 0.28, 'sine', 0.09, 0.0);
    this.playTone(523.25, 0.34, 'sine', 0.09, 0.09);
    this.playTone(659.25, 0.45, 'triangle', 0.08, 0.18);
  }

  playPlantForest(): void {
    this.playTone(329.63, 0.14, 'sine', 0.07, 0);
    this.playTone(493.88, 0.18, 'sine', 0.06, 0.05);
  }

  playErase(): void {
    this.playTone(261.63, 0.14, 'triangle', 0.08, 0);
    this.playTone(220.0, 0.18, 'sine', 0.06, 0.06);
  }

  playFollowEngage(): void {
    this.playTone(587.33, 0.18, 'sine', 0.07, 0);
    this.playTone(783.99, 0.28, 'sine', 0.07, 0.07);
  }

  update(dt: number, macroFactor: number, ecoBalance: number, activeTrainCount: number): void {
    if (!this.enabled) return;

    // Gentle generative music-box ambient arpeggio
    this.chimeTimer -= dt;
    if (this.chimeTimer <= 0) {
      this.chimeTimer = 2.8 + Math.random() * 2.4;
      const idx = Math.floor(Math.random() * this.scale.length);
      const pitchShift = ecoBalance > 65 ? 1.0 : 0.94;
      this.playTone(this.scale[idx] * pitchShift, 1.35, 'sine', 0.042);
      if (Math.random() < 0.45) {
        const harmony = this.scale[(idx + 2) % this.scale.length];
        this.playTone(harmony * pitchShift, 1.15, 'triangle', 0.025, 0.24);
      }
    }

    // Subtle miniature rail-clack rhythm when zoomed close to running trains
    if (activeTrainCount > 0 && macroFactor > 0.55) {
      this.chugTimer -= dt;
      if (this.chugTimer <= 0) {
        this.chugTimer = 0.34;
        const vol = (macroFactor - 0.55) * 0.05;
        this.playTone(135 + Math.random() * 18, 0.055, 'triangle', vol);
        this.playTone(112, 0.05, 'sine', vol * 0.75, 0.11);
      }
    }
  }
}
