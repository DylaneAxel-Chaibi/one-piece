import { AUDIO_CONFIG } from './config.js';

/**
 * Procedural Web Audio soundscape for Grand Line Log.
 * Zero external audio assets required; initializes cleanly on user interaction.
 */
export class GameAudio {
  constructor(options = {}) {
    this.ctx = null;
    this.muted = false;
    this.started = false;
    this.masterGain = null;
    this.seaGain = null;
    this.windGain = null;
    this.windFilter = null;
    this.bgm = null;
    this.bgmUrls = options.bgmUrls ?? AUDIO_CONFIG.bgmUrls ?? [];
    this.bgmVolume = options.bgmVolume ?? AUDIO_CONFIG.bgmVolume ?? 0.16;
    this._lifecycleBound = false;
    this._lastUpdateTime = 0;
    this._lastSeaLevel = -1;
    this._lastWindLevel = -1;
  }

  _bindPageLifecycle() {
    if (this._lifecycleBound || typeof window === 'undefined') return;
    this._lifecycleBound = true;

    this._onStopAll = () => {
      if (this.bgm) {
        this.bgm.pause();
        this.bgm.currentTime = 0;
      }
      if (this.ctx && this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      }
    };

    this._onVisibilityChange = () => {
      if (document.hidden) {
        if (this.bgm) this.bgm.pause();
        if (this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => {});
      } else if (this.started && !this.muted) {
        if (this.bgm && this.bgm.paused) this.bgm.play().catch(() => {});
        if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      }
    };

    window.addEventListener('pagehide', this._onStopAll);
    window.addEventListener('beforeunload', this._onStopAll);
    document.addEventListener('visibilitychange', this._onVisibilityChange);
  }

  init() {
    this._bindPageLifecycle();
    if (this.started) {
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      if (this.bgm && this.bgm.paused && !this.muted) this.bgm.play().catch(() => {});
      return;
    }
    if (!this.bgm && this.bgmUrls.length > 0 && typeof Audio !== 'undefined') {
      this.bgm = new Audio(this.bgmUrls[0]);
      this.bgm.loop = true;
      this.bgm.volume = this.bgmVolume;
      if (!this.muted) this.bgm.play().catch(() => {});
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : (AUDIO_CONFIG.masterGain ?? 0.45);
    this.masterGain.connect(this.ctx.destination);

    // Looping pink-ish noise buffer for ocean surf and sail wind.
    const len = this.ctx.sampleRate * 3;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.950 * b2 + white * 0.048;
      data[i] = (b0 + b1 + b2 + white * 0.08) * 0.5;
    }

    // Ocean hull wash loop
    const seaSrc = this.ctx.createBufferSource();
    seaSrc.buffer = buf;
    seaSrc.loop = true;
    const seaFilter = this.ctx.createBiquadFilter();
    seaFilter.type = 'lowpass';
    seaFilter.frequency.value = 340;
    this.seaGain = this.ctx.createGain();
    this.seaGain.gain.value = 0.14;
    seaSrc.connect(seaFilter).connect(this.seaGain).connect(this.masterGain);
    seaSrc.start();

    // Wind-in-sails loop (scales with ship speed)
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = buf;
    windSrc.loop = true;
    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 480;
    this.windFilter.Q.value = 0.8;
    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.04;
    windSrc.connect(this.windFilter).connect(this.windGain).connect(this.masterGain);
    windSrc.start();

    this.started = true;
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.45, this.ctx.currentTime, 0.05);
    }
    if (this.bgm) {
      this.bgm.muted = muted;
      if (!muted && this.bgm.paused) this.bgm.play().catch(() => {});
    }
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  updateSailing(speedRatio, waveIntensity = 0.3) {
    if (!this.started || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    // Throttle audio automation to ~12 Hz to avoid per-frame parameter scheduling overhead
    if (now - this._lastUpdateTime < 0.08) return;
    const seaLevel = 0.1 + Math.min(0.28, speedRatio * 0.18 + waveIntensity * 0.1);
    const windLevel = 0.02 + Math.min(0.26, speedRatio * 0.22);
    if (
      Math.abs(seaLevel - this._lastSeaLevel) < 0.008 &&
      Math.abs(windLevel - this._lastWindLevel) < 0.008
    ) {
      return;
    }
    this._lastUpdateTime = now;
    this._lastSeaLevel = seaLevel;
    this._lastWindLevel = windLevel;
    this.seaGain.gain.setTargetAtTime(seaLevel, now, 0.12);
    this.windGain.gain.setTargetAtTime(windLevel, now, 0.12);
    this.windFilter.frequency.setTargetAtTime(380 + speedRatio * 520, now, 0.15);
  }

  playGate(combo = 1) {
    if (!this.started || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    const base = 440 * Math.pow(1.06, Math.min(combo - 1, 8));
    [base, base * 1.25, base * 1.5].forEach((freq, idx) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + idx * 0.055);
      gain.gain.setValueAtTime(0.001, now + idx * 0.055);
      gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.055 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.055 + 0.38);
      osc.connect(gain).connect(this.masterGain);
      osc.start(now + idx * 0.055);
      osc.stop(now + idx * 0.055 + 0.42);
    });
  }

  playPickup(isRepair = false) {
    if (!this.started || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    const notes = isRepair ? [523.25, 659.25, 783.99] : [587.33, 880, 1174.66];
    notes.forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.045);
      gain.gain.setValueAtTime(0.16, now + i * 0.045);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.045 + 0.25);
      osc.connect(gain).connect(this.masterGain);
      osc.start(now + i * 0.045);
      osc.stop(now + i * 0.045 + 0.28);
    });
  }

  playBoost() {
    if (!this.started || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.25);
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    osc.connect(gain).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.35);
  }

  playImpact() {
    if (!this.started || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.35);
    gain.gain.setValueAtTime(0.32, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
    osc.connect(gain).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.4);
  }

  playVictory() {
    if (!this.started || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.11);
      gain.gain.setValueAtTime(0.22, now + i * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.11 + 0.55);
      osc.connect(gain).connect(this.masterGain);
      osc.start(now + i * 0.11);
      osc.stop(now + i * 0.11 + 0.6);
    });
  }

  dispose() {
    if (this._lifecycleBound && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this._onStopAll);
      window.removeEventListener('beforeunload', this._onStopAll);
      document.removeEventListener('visibilitychange', this._onVisibilityChange);
      this._lifecycleBound = false;
    }
    if (this.bgm) {
      this.bgm.pause();
      this.bgm = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.started = false;
  }
}
