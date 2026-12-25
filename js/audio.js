// Web Audio API 合成音效引擎（零外部音檔，純程式即時合成）

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
  }

  get enabled() {
    return !this.muted;
  }

  set enabled(val) {
    this.muted = !val;
  }

  ensureContext() {
    if (this.muted || !this.enabled) return null;
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();
      } catch (_) {
        return null;
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  toggleMute() {
    this.muted = !this.muted;
    return this.muted;
  }

  // 揮棒風聲
  playSwing(isPower = false) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const dur = isPower ? 0.22 : 0.16;

    const bufferSize = Math.floor(ctx.sampleRate * dur);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.sin((i / bufferSize) * Math.PI);
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(isPower ? 320 : 480, now);
    filter.frequency.exponentialRampToValueAtTime(isPower ? 1200 : 1500, now + dur * 0.6);
    filter.Q.value = 1.6;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(isPower ? 0.26 : 0.18, now + dur * 0.35);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    noise.connect(filter).connect(gain).connect(ctx.destination);
    noise.start(now);
  }

  // 球棒擊球清脆木棒聲（quality: 0.2 擦棒 ~ 1.0 完美爆擊）
  playBatCrack(quality = 0.8) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    // 1. 木棒共振高頻敲擊
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    const baseFreq = 650 + quality * 520;
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(160, now + 0.09);

    const oscGain = ctx.createGain();
    oscGain.gain.setValueAtTime(0.35 + quality * 0.35, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

    osc.connect(oscGain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.12);

    // 2. 短促爆裂噪音（撞擊瞬間）
    const dur = 0.06 + quality * 0.06;
    const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) {
      ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ch.length * 0.25));
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 900;

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.45 * (0.4 + quality * 0.6), now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    noise.connect(hp).connect(nGain).connect(ctx.destination);
    noise.start(now);

    // 3. 完美擊球額外低頻衝擊
    if (quality > 0.82) {
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(140, now);
      sub.frequency.exponentialRampToValueAtTime(42, now + 0.2);
      const sGain = ctx.createGain();
      sGain.gain.setValueAtTime(0.38, now);
      sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      sub.connect(sGain).connect(ctx.destination);
      sub.start(now);
      sub.stop(now + 0.23);
    }
  }

  // 捕手手套接球「啪」聲
  playMittPop() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(210, now);
    osc.frequency.exponentialRampToValueAtTime(55, now + 0.075);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.32, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.085);

    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  // 投球出手音效
  playPitchRelease() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(180, now + 0.09);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.08, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  // 好球 / 三振 / 出局提示音
  playUmpireCall(type = 'strike') {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const notes = type === 'strikeout'
      ? [440, 330, 220]
      : type === 'walk'
      ? [523, 659]
      : type === 'strike'
      ? [587]
      : [392];

    notes.forEach((freq, idx) => {
      const t = now + idx * 0.09;
      const osc = ctx.createOscillator();
      osc.type = type === 'strikeout' ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.11, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      osc.connect(g).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.17);
    });
  }

  // 全壘打與得分球場管風琴 + 歡呼
  playHomeRunFanfare() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    // 經典球場號角旋律 C5 - E5 - G5 - C6!
    const melody = [
      { f: 523.25, t: 0.0, d: 0.13 },
      { f: 659.25, t: 0.14, d: 0.13 },
      { f: 783.99, t: 0.28, d: 0.13 },
      { f: 1046.5, t: 0.43, d: 0.55 }
    ];

    melody.forEach((n) => {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(n.f, now + n.t);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 2400;

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now + n.t);
      g.gain.linearRampToValueAtTime(0.16, now + n.t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, now + n.t + n.d);

      osc.connect(filter).connect(g).connect(ctx.destination);
      osc.start(now + n.t);
      osc.stop(now + n.t + n.d + 0.02);
    });

    this.playCrowdCheer(1.6, 0.22);
  }

  // 觀眾歡呼聲（濾波粉紅雜訊）
  playCrowdCheer(duration = 1.0, volume = 0.14) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const len = Math.floor(ctx.sampleRate * duration);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);

    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.950 * b2 + white * 0.048;
      data[i] = (b0 + b1 + b2 + white * 0.06) * 2.2;
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(950, now);
    bp.frequency.linearRampToValueAtTime(1450, now + duration * 0.4);
    bp.Q.value = 0.9;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(volume, now + 0.15);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);

    src.connect(bp).connect(g).connect(ctx.destination);
    src.start(now);
  }

  // 得分清脆音效
  playRunScored() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [659.25, 880, 1174.66].forEach((f, i) => {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now + i * 0.08);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.14, now + i * 0.08);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.08 + 0.2);
      osc.connect(g).connect(ctx.destination);
      osc.start(now + i * 0.08);
      osc.stop(now + i * 0.08 + 0.22);
    });
  }

  // 觀眾可惜／危機嘆息聲
  playCrowdGroan(duration = 0.85, volume = 0.14) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const len = Math.floor(ctx.sampleRate * duration);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);

    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.04 * white) / 1.04;
      data[i] = last * 3.5;
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(420, now);
    bp.frequency.exponentialRampToValueAtTime(190, now + duration);
    bp.Q.value = 1.4;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(volume, now + 0.12);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);

    src.connect(bp).connect(g).connect(ctx.destination);
    src.start(now);
  }

  // 守備員手套接殺聲
  playFielderCatch() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(260, now);
    osc.frequency.exponentialRampToValueAtTime(72, now + 0.085);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.32, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.095);

    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  // 守備傳球破風聲
  playThrowWhoosh() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const dur = 0.16;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.sin((i / len) * Math.PI);
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(520, now);
    bp.frequency.exponentialRampToValueAtTime(1650, now + dur * 0.7);
    bp.Q.value = 1.8;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.18, now + dur * 0.35);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);

    src.connect(bp).connect(g).connect(ctx.destination);
    src.start(now);
  }

  // 撲壘／滑壘紅土摩擦聲
  playBaseSlide() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const dur = 0.28;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const env = Math.pow(1 - i / len, 0.7);
      data[i] = (Math.random() * 2 - 1) * env;
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;

    const hp = ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(1100, now);
    hp.frequency.exponentialRampToValueAtTime(420, now + dur);
    hp.Q.value = 0.9;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.22, now + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);

    src.connect(hp).connect(g).connect(ctx.destination);
    src.start(now);
  }

  // 電視輔助判決重播轉場音效
  playReplaySting() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const freqs = [392, 523.25, 783.99];
    freqs.forEach((f, idx) => {
      const t = now + idx * 0.055;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, t);
      osc.frequency.exponentialRampToValueAtTime(f * 1.04, t + 0.16);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.14, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      osc.connect(g).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.26);
    });
  }

  // 電視輔助判決最終裁決音效（改判激昂和弦 / 維持原判低沉確認音）
  playVerdictCall(overturned = false) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = overturned
      ? [
          { f: 523.25, t: 0.0, d: 0.14, type: 'triangle' },
          { f: 659.25, t: 0.09, d: 0.14, type: 'triangle' },
          { f: 783.99, t: 0.18, d: 0.16, type: 'triangle' },
          { f: 1046.5, t: 0.27, d: 0.42, type: 'sawtooth' }
        ]
      : [
          { f: 392.0, t: 0.0, d: 0.14, type: 'triangle' },
          { f: 293.66, t: 0.13, d: 0.30, type: 'triangle' }
        ];

    notes.forEach((n) => {
      const osc = ctx.createOscillator();
      osc.type = n.type;
      osc.frequency.setValueAtTime(n.f, now + n.t);
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = overturned ? 2600 : 1400;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now + n.t);
      g.gain.linearRampToValueAtTime(0.16, now + n.t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, now + n.t + n.d);
      osc.connect(filter).connect(g).connect(ctx.destination);
      osc.start(now + n.t);
      osc.stop(now + n.t + n.d + 0.02);
    });
  }

  // 換局球場管風琴短句
  playInningOrgan() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [
      { f: 523.25, t: 0.0, d: 0.11 },
      { f: 587.33, t: 0.11, d: 0.11 },
      { f: 659.25, t: 0.22, d: 0.11 },
      { f: 783.99, t: 0.34, d: 0.16 },
      { f: 659.25, t: 0.52, d: 0.11 },
      { f: 783.99, t: 0.65, d: 0.28 }
    ];
    notes.forEach((n) => {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(n.f, now + n.t);
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1800;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now + n.t);
      g.gain.linearRampToValueAtTime(0.1, now + n.t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, now + n.t + n.d);
      osc.connect(filter).connect(g).connect(ctx.destination);
      osc.start(now + n.t);
      osc.stop(now + n.t + n.d + 0.02);
    });
  }
}

export const sound = new SoundEngine();
