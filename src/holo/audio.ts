/**
 * Subtle Web Audio synthesized chimes for Kemi state changes
 * + distinct Main Agent victory chord vs. Subagent gentle crystal progress ping
 * + real Electron System Audio Loopback (`getDisplayMedia` loopback)
 * + 128-band Hi-Fi 4096-FFT log-frequency holographic spectrum analyzer (ZERO fake/procedural waves!).
 */
export type ChimeKind = 'main_celebrate' | 'subagent_progress' | 'waiting_input' | 'error';

export const SPECTRUM_BAR_COUNT = 128;
const SPECTRUM_FFT_SIZE = 8192;
const SPECTRUM_MIN_DB = -84;
const SPECTRUM_MAX_DB = -20;
const SPECTRUM_SMOOTHING = 0.70;
export const SPECTRUM_MIN_HZ = 20;
export const SPECTRUM_MAX_HZ = 20000;
const SPECTRUM_NOISE_GATE = 0.045;

export interface TestToneSpec {
  hz: number;
  gain?: number;
  type?: OscillatorType;
}

export interface AudioDiagnostics {
  soundEnabled: boolean;
  loopbackConnected: boolean;
  fftSize: number;
  sampleRate: number;
  barCount: number;
  minFreqHz: number;
  maxFreqHz: number;
  spectrumSensitivity: number;
  isAudioActive: boolean;
  silenceDurationMs: number;
  rmsEnergy: number;
  testSignalActive: boolean;
  trackLabel: string;
  trackState: string;
  rebindCount: number;
  lastRebindReason: string | null;
  lastRebindAt: number;
  outputDevices: string[];
  lastPlayedKind: ChimeKind | null;
  lastPlayedAt: number;
  playCountByKind: Record<ChimeKind, number>;
}

interface BarFreqMapping {
  f0: number;
  fc: number;
  f1: number;
  idx0: number;
  idxCenter: number;
  idx1: number;
  tiltGain: number;
}

/**
 * Smooth Pink-Noise / A-Weighted frequency tilt compensation across full 20 Hz - 20,000 Hz human hearing range:
 * - 0.72x at 20 Hz, 0.78x at 40 Hz (prevents sub-bass mud from dominating)
 * - 1.45x at 1 kHz (vocals & lead melody!)
 * - 2.35x at 10 kHz -> 2.48x at 20 kHz (hi-hats, synths, air & ultra-high shimmer!)
 */
function computeFrequencyTiltGain(freqHz: number): number {
  const anchors: ReadonlyArray<readonly [number, number]> = [
    [20, 0.72],
    [40, 0.78],
    [120, 0.98],
    [440, 1.24],
    [1000, 1.45],
    [3500, 1.88],
    [10000, 2.35],
    [15000, 2.42],
    [20000, 2.48],
  ];
  if (freqHz <= anchors[0][0]) return anchors[0][1];
  const last = anchors[anchors.length - 1];
  if (freqHz >= last[0]) return last[1];

  const logF = Math.log2(freqHz);
  for (let i = 0; i < anchors.length - 1; i++) {
    const [fA, gA] = anchors[i];
    const [fB, gB] = anchors[i + 1];
    if (freqHz >= fA && freqHz <= fB) {
      const logA = Math.log2(fA);
      const logB = Math.log2(fB);
      const t = logB > logA ? (logF - logA) / (logB - logA) : 0;
      return gA + (gB - gA) * t;
    }
  }
  return 1.0;
}

export class HoloAudioEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private loopbackSource: MediaStreamAudioSourceNode | null = null;
  private captureStream: MediaStream | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;
  private rawBarScratch = new Float32Array(SPECTRUM_BAR_COUNT);
  private spatialBarScratch = new Float32Array(SPECTRUM_BAR_COUNT);
  private spectrumBins = new Float32Array(SPECTRUM_BAR_COUNT);
  private barMappings: BarFreqMapping[] = [];
  private mappedSampleRate = 0;

  private soundEnabled = true;
  private audioReactive = false;
  private spectrumActive = true;
  private musicMonitorActive = true;
  private spectrumSensitivity = 1.0;
  private loopbackAttempted = false;
  private loopbackConnected = false;
  private rebindInFlight: Promise<AudioDiagnostics> | null = null;
  private deviceChangeDebounceTimer: number | null = null;
  private rebindCount = 0;
  private lastRebindReason: string | null = null;
  private lastRebindAt = 0;
  private trackLabel = '';
  private trackState = 'none';
  private outputDevices: string[] = [];
  private musicHintPlaying = false;
  private zeroSignalSinceMs = 0;
  private lastWatchdogRebindAt = 0;
  private disposed = false;

  private lastActiveAudioAt = 0;
  private currentRmsEnergy = 0;
  private testOscillators: OscillatorNode[] = [];
  private testGainNodes: GainNode[] = [];

  private lastPlayedKind: ChimeKind | null = null;
  private lastPlayedAt = 0;
  private lastChimeAtByKind: Record<string, number> = {};
  private playCountByKind: Record<ChimeKind, number> = {
    main_celebrate: 0,
    subagent_progress: 0,
    waiting_input: 0,
    error: 0,
  };

  private readonly onDeviceChange = (): void => {
    if (this.disposed) return;
    void this.refreshOutputDeviceLabels();
    const needCapture = this.audioReactive || this.spectrumActive || this.musicMonitorActive;
    if (!needCapture) return;
    if (this.deviceChangeDebounceTimer !== null) {
      window.clearTimeout(this.deviceChangeDebounceTimer);
    }
    this.deviceChangeDebounceTimer = window.setTimeout(() => {
      this.deviceChangeDebounceTimer = null;
      void this.rebindLoopback('devicechange');
    }, 450);
  };

  constructor() {
    this.rebuildBarMappings(48000);
    if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
      try {
        navigator.mediaDevices.addEventListener('devicechange', this.onDeviceChange);
      } catch {
        // ignore
      }
      void this.refreshOutputDeviceLabels();
    }
  }

  private async refreshOutputDeviceLabels(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      this.outputDevices = list
        .filter((d) => d.kind === 'audiooutput')
        .map((d) => d.label || d.deviceId || 'audiooutput');
    } catch {
      // ignore
    }
  }

  public notifyMusicPlayingHint(isPlaying: boolean): void {
    const prev = this.musicHintPlaying;
    this.musicHintPlaying = Boolean(isPlaying);
    if (!prev && this.musicHintPlaying) {
      this.zeroSignalSinceMs = Date.now();
    } else if (!this.musicHintPlaying) {
      this.zeroSignalSinceMs = 0;
    }
  }

  private rebuildBarMappings(sampleRate: number): void {
    const sr = sampleRate > 8000 ? sampleRate : 48000;
    if (this.mappedSampleRate === sr && this.barMappings.length === SPECTRUM_BAR_COUNT) {
      return;
    }
    this.mappedSampleRate = sr;
    const binHz = sr / SPECTRUM_FFT_SIZE;
    const maxBin = SPECTRUM_FFT_SIZE / 2 - 1;
    const logRatio = SPECTRUM_MAX_HZ / SPECTRUM_MIN_HZ;
    const mappings: BarFreqMapping[] = [];

    for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
      const f0 = SPECTRUM_MIN_HZ * Math.pow(logRatio, i / SPECTRUM_BAR_COUNT);
      const fc = SPECTRUM_MIN_HZ * Math.pow(logRatio, (i + 0.5) / SPECTRUM_BAR_COUNT);
      const f1 = SPECTRUM_MIN_HZ * Math.pow(logRatio, (i + 1) / SPECTRUM_BAR_COUNT);
      // Dynamically map against live AudioContext sampleRate (44.1 / 48 / 96 / 192 kHz!)
      mappings.push({
        f0,
        fc,
        f1,
        idx0: Math.min(maxBin, Math.max(1, f0 / binHz)),
        idxCenter: Math.min(maxBin, Math.max(1, fc / binHz)),
        idx1: Math.min(maxBin, Math.max(1, f1 / binHz)),
        tiltGain: computeFrequencyTiltGain(fc),
      });
    }
    this.barMappings = mappings;
  }

  public setSoundEnabled(enabled: boolean): void {
    this.soundEnabled = enabled;
  }

  public setAudioReactive(enabled: boolean): void {
    this.audioReactive = enabled;
    this.syncCaptureState();
  }

  public setSpectrumCaptureEnabled(enabled: boolean): void {
    this.spectrumActive = enabled;
    this.syncCaptureState();
  }

  public setMusicMonitorEnabled(enabled: boolean): void {
    this.musicMonitorActive = enabled;
    this.syncCaptureState();
  }

  public setSpectrumSensitivity(sensitivity: number): void {
    if (Number.isFinite(sensitivity)) {
      this.spectrumSensitivity = Math.min(2.2, Math.max(0.2, sensitivity));
    }
  }

  private syncCaptureState(): void {
    const needCapture = this.audioReactive || this.spectrumActive || this.musicMonitorActive;
    if (needCapture && !this.loopbackAttempted) {
      void this.initSystemLoopbackCapture();
    } else if (!needCapture && this.captureStream) {
      if (this.loopbackSource) {
        try {
          this.loopbackSource.disconnect();
        } catch {
          // ignore
        }
        this.loopbackSource = null;
      }
      this.captureStream.getTracks().forEach((t) => t.stop());
      this.captureStream = null;
      this.loopbackConnected = false;
      this.loopbackAttempted = false;
      this.spectrumBins.fill(0);
      this.currentRmsEnergy = 0;
    }
  }

  public isLoopbackConnected(): boolean {
    return this.loopbackConnected || this.testOscillators.length > 0;
  }

  public getSilenceDurationMs(): number {
    if (this.lastActiveAudioAt <= 0) {
      return 999_999;
    }
    return Math.max(0, Date.now() - this.lastActiveAudioAt);
  }

  public isSilentFor(thresholdMs = 1200): boolean {
    return this.getSilenceDurationMs() > thresholdMs;
  }

  public isAudioActive(thresholdMs = 1200): boolean {
    return !this.isSilentFor(thresholdMs);
  }

  public getContext(): AudioContext | null {
    return this.ensureContext();
  }

  public getAnalyser(): AnalyserNode | null {
    return this.ensureAnalyser();
  }

  public getDiagnostics(): AudioDiagnostics {
    const activeTrack = this.captureStream?.getAudioTracks()[0] ?? null;
    return {
      soundEnabled: this.soundEnabled,
      loopbackConnected: this.loopbackConnected,
      fftSize: this.analyser?.fftSize ?? SPECTRUM_FFT_SIZE,
      sampleRate: this.ctx?.sampleRate ?? this.mappedSampleRate,
      barCount: SPECTRUM_BAR_COUNT,
      minFreqHz: SPECTRUM_MIN_HZ,
      maxFreqHz: SPECTRUM_MAX_HZ,
      spectrumSensitivity: this.spectrumSensitivity,
      isAudioActive: this.isAudioActive(1200),
      silenceDurationMs: this.getSilenceDurationMs(),
      rmsEnergy: Number(this.currentRmsEnergy.toFixed(4)),
      testSignalActive: this.testOscillators.length > 0,
      trackLabel: activeTrack?.label || this.trackLabel || 'system-loopback',
      trackState: activeTrack ? `${activeTrack.readyState}${activeTrack.muted ? ':muted' : ''}` : this.trackState,
      rebindCount: this.rebindCount,
      lastRebindReason: this.lastRebindReason,
      lastRebindAt: this.lastRebindAt,
      outputDevices: [...this.outputDevices],
      lastPlayedKind: this.lastPlayedKind,
      lastPlayedAt: this.lastPlayedAt,
      playCountByKind: { ...this.playCountByKind },
    };
  }

  private recordPlayed(kind: ChimeKind): void {
    this.lastPlayedKind = kind;
    this.lastPlayedAt = Date.now();
    this.playCountByKind[kind] = (this.playCountByKind[kind] ?? 0) + 1;
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    this.rebuildBarMappings(this.ctx.sampleRate);
    return this.ctx;
  }

  private ensureAnalyser(): AnalyserNode | null {
    const ctx = this.ensureContext();
    if (!ctx) return null;
    if (!this.analyser) {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = SPECTRUM_FFT_SIZE;
      analyser.minDecibels = SPECTRUM_MIN_DB;
      analyser.maxDecibels = SPECTRUM_MAX_DB;
      analyser.smoothingTimeConstant = SPECTRUM_SMOOTHING;
      this.analyser = analyser;
      this.freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      this.rebuildBarMappings(ctx.sampleRate);
    }
    return this.analyser;
  }

  /**
   * Cleanly tears down the old WASAPI loopback stream AND recreates a fresh native-sampleRate
   * `AudioContext` (NO hardcoded `sampleRate`) before re-acquiring `getDisplayMedia` loopback.
   *
   * This solves TWO Windows multi-device audio bugs simultaneously:
   * 1. Chromium WASAPI loopback stays bound to whichever endpoint was default at creation time
   *    (e.g. Bluetooth) when switching to `耳机 (Realtek(R) Audio)` or `扬声器 (USBAudio2.0)`.
   * 2. Switching between `44.1/48 kHz` Bluetooth and `96/192 kHz` Hi-Res Realtek/USB DACs requires
   *    a freshly constructed `AudioContext` so `ctx.sampleRate` matches the new hardware endpoint!
   */
  public async rebindLoopback(reason = 'manual'): Promise<AudioDiagnostics> {
    if (this.disposed) return this.getDiagnostics();
    if (this.rebindInFlight) return this.rebindInFlight;

    const run = async (): Promise<AudioDiagnostics> => {
      try {
        const hadTestSignal = this.testOscillators.length > 0;
        if (hadTestSignal) {
          this.stopTestMultiTone();
        }
        this.teardownLoopbackAndContext();
        await this.refreshOutputDeviceLabels();
        this.rebindCount++;
        this.lastRebindReason = reason;
        this.lastRebindAt = Date.now();
        this.zeroSignalSinceMs = Date.now();
        await this.initSystemLoopbackCapture();
        if (hadTestSignal) {
          this.startTestMultiTone();
        }
      } finally {
        this.rebindInFlight = null;
      }
      return this.getDiagnostics();
    };

    this.rebindInFlight = run();
    return this.rebindInFlight;
  }

  private teardownLoopbackAndContext(): void {
    if (this.loopbackSource) {
      try {
        this.loopbackSource.disconnect();
      } catch {
        // ignore
      }
      this.loopbackSource = null;
    }
    if (this.captureStream) {
      for (const t of this.captureStream.getTracks()) {
        t.onended = null;
        t.onmute = null;
        try {
          t.stop();
        } catch {
          // ignore
        }
      }
      this.captureStream = null;
    }
    this.analyser = null;
    this.freqData = null;
    if (this.ctx) {
      const oldCtx = this.ctx;
      this.ctx = null;
      void oldCtx.close().catch(() => {});
    }
    this.loopbackConnected = false;
    this.loopbackAttempted = false;
    this.trackState = 'closed';
  }

  /**
   * Captures real Windows system output audio (NetEase Cloud Music / QQMusic / Spotify / browser)
   * via Electron's `setDisplayMediaRequestHandler({ audio: 'loopback' })`, immediately stopping
   * the dummy video track so GPU overhead is zero!
   */
  private async initSystemLoopbackCapture(): Promise<void> {
    this.loopbackAttempted = true;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices) return;

    try {
      let stream: MediaStream | null = null;
      if (navigator.mediaDevices.getDisplayMedia) {
        try {
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: true,
          });
          // Immediately stop dummy video track — we only want the system loopback audio track!
          stream.getVideoTracks().forEach((vt) => vt.stop());
        } catch {
          stream = null;
        }
      }

      if (!stream || stream.getAudioTracks().length === 0) {
        if (stream) stream.getTracks().forEach((t) => t.stop());
        this.loopbackConnected = false;
        this.trackState = 'no-audio-track';
        return;
      }

      // Create fresh AudioContext AFTER stream acquisition so Chromium picks up the active endpoint's native sampleRate!
      const ctx = this.ensureContext();
      const analyser = this.ensureAnalyser();
      if (!ctx || !analyser) {
        stream.getTracks().forEach((t) => t.stop());
        this.loopbackConnected = false;
        return;
      }

      const audioTracks = stream.getAudioTracks();
      const primaryTrack = audioTracks[0];
      this.trackLabel = primaryTrack?.label || 'system-loopback';
      this.trackState = primaryTrack?.readyState || 'live';

      if (primaryTrack) {
        primaryTrack.onended = () => {
          if (this.disposed) return;
          this.loopbackConnected = false;
          this.trackState = 'ended';
          const needCapture = this.audioReactive || this.spectrumActive || this.musicMonitorActive;
          if (needCapture) {
            window.setTimeout(() => {
              if (!this.disposed) void this.rebindLoopback('track-ended');
            }, 500);
          }
        };
      }

      const audioOnlyStream = new MediaStream(audioTracks);
      this.captureStream = audioOnlyStream;
      this.loopbackSource = ctx.createMediaStreamSource(audioOnlyStream);
      this.loopbackSource.connect(analyser);
      this.rebuildBarMappings(ctx.sampleRate);
      this.loopbackConnected = true;
    } catch {
      this.loopbackConnected = false;
      this.trackState = 'error';
    }
  }

  /**
   * Feeds a genuine Web Audio multi-tone oscillator mix into the 4096-point AnalyserNode
   * for automated Hi-Fi full-spectrum verification without requiring audible speaker output.
   */
  public startTestMultiTone(tones?: TestToneSpec[], audible = false): boolean {
    this.stopTestMultiTone();
    const ctx = this.ensureContext();
    const analyser = this.ensureAnalyser();
    if (!ctx || !analyser) return false;

    const specs: TestToneSpec[] =
      tones && tones.length > 0
        ? tones
        : [
            { hz: 24, gain: 0.065, type: 'sine' },
            { hz: 42, gain: 0.060, type: 'triangle' },
            { hz: 65, gain: 0.058, type: 'sawtooth' },
            { hz: 110, gain: 0.052, type: 'sawtooth' },
            { hz: 196, gain: 0.044, type: 'sawtooth' },
            { hz: 330, gain: 0.038, type: 'sawtooth' },
            { hz: 440, gain: 0.042, type: 'triangle' },
            { hz: 659.25, gain: 0.034, type: 'sawtooth' },
            { hz: 987.77, gain: 0.030, type: 'sawtooth' },
            { hz: 1500, gain: 0.028, type: 'triangle' },
            { hz: 2637, gain: 0.022, type: 'sawtooth' },
            { hz: 4400, gain: 0.018, type: 'sawtooth' },
            { hz: 6000, gain: 0.017, type: 'sine' },
            { hz: 9500, gain: 0.014, type: 'triangle' },
            { hz: 14000, gain: 0.012, type: 'sine' },
            { hz: 18500, gain: 0.011, type: 'sine' },
          ];

    for (const sp of specs) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = sp.type ?? 'sine';
      osc.frequency.setValueAtTime(Math.max(20, Math.min(20000, sp.hz)), ctx.currentTime);
      gain.gain.setValueAtTime(Math.max(0.0001, Math.min(0.5, sp.gain ?? 0.025)), ctx.currentTime);
      osc.connect(gain);
      gain.connect(analyser);
      if (audible) {
        gain.connect(ctx.destination);
      }
      osc.start();
      this.testOscillators.push(osc);
      this.testGainNodes.push(gain);
    }
    return true;
  }

  public stopTestMultiTone(): void {
    for (const osc of this.testOscillators) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // ignore
      }
    }
    for (const g of this.testGainNodes) {
      try {
        g.disconnect();
      } catch {
        // ignore
      }
    }
    this.testOscillators = [];
    this.testGainNodes = [];
  }

  /**
   * Rich 4-note sparkling victory arpeggio for Main Agent task completion.
   */
  public playCelebrateChime(): void {
    if (!this.soundEnabled) return;
    this.recordPlayed('main_celebrate');
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    this.playTone(ctx, 523.25, now, 0.14, 0.085, 'sine');
    this.playTone(ctx, 659.25, now + 0.09, 0.14, 0.085, 'sine');
    this.playTone(ctx, 783.99, now + 0.18, 0.16, 0.09, 'triangle');
    this.playTone(ctx, 1046.5, now + 0.27, 0.32, 0.095, 'sine');
  }

  /**
   * Soft, calm single crystal droplet ping for Subagent progress completion —
   * clearly distinguishable from the Main Agent victory chord and non-intrusive while working.
   */
  public playSubagentProgressChime(): void {
    if (!this.soundEnabled) return;
    this.recordPlayed('subagent_progress');
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    this.playTone(ctx, 880.0, now, 0.22, 0.052, 'sine');
    this.playTone(ctx, 1318.51, now + 0.015, 0.18, 0.024, 'sine');
  }

  /**
   * Plays non-completion state chimes (`waiting_input`, `error`), or `celebrate` fallback.
   * Normal focus states (`idle`, `thinking`, `working`, `subagents`) play ZERO sound.
   */
  public playStateChime(state: string, force = false): void {
    if (!this.soundEnabled) return;
    if (state === 'celebrate') {
      this.playCelebrateChime();
      return;
    }
    if (state !== 'waiting_input' && state !== 'error') {
      return;
    }
    const nowPerf = performance.now();
    const lastChimeAt = this.lastChimeAtByKind[state];
    if (!force && lastChimeAt !== undefined && nowPerf - lastChimeAt < 4500) {
      return;
    }
    const ctx = this.ensureContext();
    if (!ctx) return;

    this.lastChimeAtByKind[state] = nowPerf;
    this.recordPlayed(state);

    const now = ctx.currentTime;
    if (state === 'waiting_input') {
      this.playTone(ctx, 659.25, now, 0.14, 0.08, 'sine');
      this.playTone(ctx, 880.0, now + 0.11, 0.2, 0.09, 'triangle');
    } else if (state === 'error') {
      this.playTone(ctx, 392.0, now, 0.16, 0.09, 'triangle');
      this.playTone(ctx, 277.18, now + 0.14, 0.26, 0.08, 'sawtooth');
    }
  }

  private playTone(
    ctx: AudioContext,
    freq: number,
    startTime: number,
    duration: number,
    gainValue: number,
    type: OscillatorType
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(gainValue, startTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  /**
   * Samples the 2048-bin FFT array across [idx0..idx1]:
   * - Fractional Catmull-Rom / smooth interpolation at the low end (38 Hz - 550 Hz) so neighboring
   *   bass bars never duplicate identical steps.
   * - Peak-weighted bin range integration at the mid/high end (550 Hz - 15 kHz) so both broadband
   *   percussion/air and narrow musical harmonics / sine tones register with silky-rich clarity!
   */
  private sampleLogBandNormalized(
    data: Uint8Array,
    maxValidBin: number,
    m: BarFreqMapping
  ): number {
    const span = m.idx1 - m.idx0;
    if (span <= 1.25) {
      const center = Math.min(maxValidBin - 1, Math.max(1, m.idxCenter));
      const b1 = Math.floor(center);
      const t = center - b1;
      const b0 = Math.max(1, b1 - 1);
      const b2 = Math.min(maxValidBin, b1 + 1);
      const b3 = Math.min(maxValidBin, b1 + 2);

      const p0 = data[b0];
      const p1 = data[b1];
      const p2 = data[b2];
      const p3 = data[b3];

      // Smooth Catmull-Rom spline clamped to non-overshooting neighbor range
      const t2 = t * t;
      const t3 = t2 * t;
      const catmull =
        0.5 *
        (2 * p1 +
          (-p0 + p2) * t +
          (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
          (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
      const lo = Math.min(p1, p2);
      const hi = Math.max(p1, p2);
      return Math.min(hi, Math.max(lo, catmull)) / 255;
    }

    const startIdx = Math.max(1, Math.floor(m.idx0));
    const endIdx = Math.min(maxValidBin, Math.ceil(m.idx1));
    let weightedSum = 0;
    let weightTotal = 0;
    let peak = 0;

    for (let k = startIdx; k <= endIdx; k++) {
      const binLeft = k - 0.5;
      const binRight = k + 0.5;
      const overlap = Math.max(0, Math.min(m.idx1, binRight) - Math.max(m.idx0, binLeft));
      const w = overlap > 0 ? overlap : 0.15;
      const v = data[k];
      if (v > peak) peak = v;
      weightedSum += v * w;
      weightTotal += w;
    }

    const mean = weightTotal > 0 ? weightedSum / weightTotal : 0;
    return (peak * 0.68 + mean * 0.32) / 255;
  }

  /**
   * Computes 128 normalized [0..1] holographic spectrum equalizer bins strictly from REAL
   * 4096-point FFT energy. ZERO fake / procedural sine-wave fallbacks!
   * When silent or paused, every bar decays cleanly and snaps to exact 0.000 height.
   */
  public getSpectrumBins(): Float32Array {
    const analyser = this.analyser;
    const data = this.freqData;

    if (!analyser || !data) {
      this.currentRmsEnergy = 0;
      for (let b = 0; b < SPECTRUM_BAR_COUNT; b++) {
        const next = this.spectrumBins[b] * 0.52;
        this.spectrumBins[b] = next < 0.0012 ? 0 : next;
      }
      return this.spectrumBins;
    }

    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    if (this.ctx && this.ctx.sampleRate !== this.mappedSampleRate) {
      this.rebuildBarMappings(this.ctx.sampleRate);
    }

    analyser.getByteFrequencyData(data);

    const maxValidBin = data.length - 1;
    let sumSq = 0;
    let maxGatedRaw = 0;

    // 1. Log-frequency band extraction + noise floor gating
    for (let b = 0; b < SPECTRUM_BAR_COUNT; b++) {
      const m = this.barMappings[b];
      const raw = this.sampleLogBandNormalized(data, maxValidBin, m);
      const gated =
        raw <= SPECTRUM_NOISE_GATE ? 0 : (raw - SPECTRUM_NOISE_GATE) / (1 - SPECTRUM_NOISE_GATE);
      this.rawBarScratch[b] = gated;
      sumSq += gated * gated;
      if (gated > maxGatedRaw) maxGatedRaw = gated;
    }

    const rms = Math.sqrt(sumSq / SPECTRUM_BAR_COUNT);
    this.currentRmsEnergy = rms;

    // True silence / below noise floor -> decay all 128 bars cleanly to exact ZERO!
    if (maxGatedRaw < 0.012 && rms < 0.004) {
      const now = Date.now();
      if (this.zeroSignalSinceMs <= 0) {
        this.zeroSignalSinceMs = now;
      }
      const activeTrack = this.captureStream?.getAudioTracks()[0];
      const trackDead = !activeTrack || activeTrack.readyState === 'ended';
      // Smart Silent-Stream Watchdog: if GSMTC/Window reports music actively playing (or track died)
      // yet WASAPI loopback has been dead-zero for >= 6.5s, rebind once (rate-limited to 16s cooldown)
      // in case Windows switched default output endpoint without firing `devicechange`!
      if (
        this.testOscillators.length === 0 &&
        !this.rebindInFlight &&
        now - this.lastWatchdogRebindAt > 16_000 &&
        (trackDead || (this.musicHintPlaying && now - this.zeroSignalSinceMs > 6500))
      ) {
        this.lastWatchdogRebindAt = now;
        void this.rebindLoopback(trackDead ? 'watchdog-track-dead' : 'watchdog-silent-while-playing');
      }

      for (let b = 0; b < SPECTRUM_BAR_COUNT; b++) {
        const next = this.spectrumBins[b] * 0.54;
        this.spectrumBins[b] = next < 0.0012 ? 0 : next;
      }
      return this.spectrumBins;
    }

    this.zeroSignalSinceMs = 0;
    this.lastActiveAudioAt = Date.now();

    // 2. Subtle 3-tap spatial micro-kernel so isolated single-bin harmonics form crisp laser peaks
    //    while preserving 128-bar ultra-fine separation across complex music
    for (let b = 0; b < SPECTRUM_BAR_COUNT; b++) {
      const c = this.rawBarScratch[b];
      const l = b > 0 ? this.rawBarScratch[b - 1] : c;
      const r = b < SPECTRUM_BAR_COUNT - 1 ? this.rawBarScratch[b + 1] : c;
      this.spatialBarScratch[b] = Math.max(c * 0.88, l * 0.16 + c * 0.68 + r * 0.16);
    }

    const sens = this.spectrumSensitivity;

    // 3. Responsive power curve (gated^1.26) + Pink-Noise Frequency Tilt + Calibrated 1.24x Gain + Soft-Knee Headroom
    for (let b = 0; b < SPECTRUM_BAR_COUNT; b++) {
      const gated = this.spatialBarScratch[b];
      let target = 0;
      if (gated > 0.002) {
        const boosted = Math.pow(gated, 1.26) * this.barMappings[b].tiltGain * (sens * 1.24);
        // Linear up to 0.72, smooth hyperbolic soft-knee from 0.72..1.00 so loud peaks retain dynamic crest detail
        target =
          boosted <= 0.72 ? boosted : 0.72 + 0.28 * Math.tanh((boosted - 0.72) / 0.48);
      }

      const prev = this.spectrumBins[b];
      // Snappy transient attack (0.76), smooth natural decay (0.44)
      const alpha = target > prev ? 0.76 : 0.44;
      const blended = prev + (target - prev) * alpha;
      this.spectrumBins[b] = blended < 0.0012 ? 0 : Math.min(1.0, blended);
    }

    return this.spectrumBins;
  }

  /**
   * Returns normalized 0..1 REAL audio energy for optional aura ring pulse (0 when silent).
   */
  public getAudioLevel(): number {
    if (!this.audioReactive) return 0;
    if (this.currentRmsEnergy <= 0.004) return 0;
    return Math.min(1, this.currentRmsEnergy * 2.2 * this.spectrumSensitivity);
  }

  public dispose(): void {
    this.disposed = true;
    if (this.deviceChangeDebounceTimer !== null) {
      window.clearTimeout(this.deviceChangeDebounceTimer);
      this.deviceChangeDebounceTimer = null;
    }
    if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
      try {
        navigator.mediaDevices.removeEventListener('devicechange', this.onDeviceChange);
      } catch {
        // ignore
      }
    }
    this.stopTestMultiTone();
    this.teardownLoopbackAndContext();
  }
}
