export const SPECTRUM_BAR_COUNT = 128;
export const SPECTRUM_MIN_HZ = 20;
export const SPECTRUM_MAX_HZ = 20000;

const SPECTRUM_FFT_SIZE = 8192;
const SPECTRUM_MIN_DB = -84;
const SPECTRUM_MAX_DB = -20;
const SPECTRUM_SMOOTHING = 0.70;
const SPECTRUM_NOISE_GATE = 0.045;

export type WebAudioSourceMode =
  | 'none'
  | 'tab_audio'
  | 'local_file'
  | 'mic'
  | 'demo_chord'
  | 'desktop_relay';

export interface TabAudioToggleResult {
  ok: boolean;
  active: boolean;
  label?: string;
  reason?: 'unsupported' | 'no_audio_track' | 'cancelled';
}

export interface WebAudioDiagnostics {
  mode: WebAudioSourceMode;
  tabAudioActive: boolean;
  tabAudioLabel: string;
  isPlayingLocalFile: boolean;
  localFileName: string;
  micActive: boolean;
  demoActive: boolean;
  desktopRelayActive: boolean;
  isAudioActive: boolean;
  rmsEnergy: number;
  sampleRate: number;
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

export class WebAudioSpectrumEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;
  private rawBarScratch = new Float32Array(SPECTRUM_BAR_COUNT);
  private spatialBarScratch = new Float32Array(SPECTRUM_BAR_COUNT);
  private spectrumBins = new Float32Array(SPECTRUM_BAR_COUNT);
  private barMappings: BarFreqMapping[] = [];
  private mappedSampleRate = 0;
  private sensitivity = 1.0;
  private rmsEnergy = 0;

  // Browser tab / screen system audio capture source (getDisplayMedia)
  private tabStream: MediaStream | null = null;
  private tabSource: MediaStreamAudioSourceNode | null = null;
  private tabAudioLabel = '';
  public onSourceEnded: (() => void) | null = null;

  // Local audio file source
  private audioEl: HTMLAudioElement | null = null;
  private mediaElemSource: MediaElementAudioSourceNode | null = null;
  private localObjectUrl: string | null = null;
  private localFileName = '';

  // Microphone source
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;

  // Demo multi-tone synth chord
  private demoOscs: OscillatorNode[] = [];
  private demoGains: GainNode[] = [];
  private demoMasterGain: GainNode | null = null;
  private demoLfoTimer: number | null = null;

  // Desktop 32-band relay snapshot
  private relayTarget128 = new Float32Array(SPECTRUM_BAR_COUNT);
  private relayActiveUntil = 0;

  constructor() {
    this.rebuildBarMappings(48000);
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

  private ensureAnalyser(): { ctx: AudioContext; analyser: AnalyserNode } | null {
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
    if (!this.analyser) {
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = SPECTRUM_FFT_SIZE;
      analyser.minDecibels = SPECTRUM_MIN_DB;
      analyser.maxDecibels = SPECTRUM_MAX_DB;
      analyser.smoothingTimeConstant = SPECTRUM_SMOOTHING;
      this.analyser = analyser;
      this.freqData = new Uint8Array(analyser.frequencyBinCount);
    }
    return { ctx: this.ctx, analyser: this.analyser };
  }

  public setSensitivity(val: number): void {
    if (Number.isFinite(val)) {
      this.sensitivity = Math.max(0.2, Math.min(2.2, val));
    }
  }

  public async toggleTabAudio(): Promise<TabAudioToggleResult> {
    if (this.tabStream) {
      this.stopTabAudio();
      return { ok: true, active: false };
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      return { ok: false, active: false, reason: 'unsupported' };
    }
    const pair = this.ensureAnalyser();
    if (!pair) return { ok: false, active: false, reason: 'unsupported' };

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    } catch {
      return { ok: false, active: false, reason: 'cancelled' };
    }

    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      stream.getTracks().forEach((t) => t.stop());
      return { ok: false, active: false, reason: 'no_audio_track' };
    }

    this.stopLocalAudio();
    this.stopMicrophone();
    this.stopDemoChord();

    // Disable video frame pipeline (zero video rendering overhead) while keeping Chrome/Edge tab audio capture alive
    for (const vt of stream.getVideoTracks()) {
      vt.enabled = false;
    }

    const primaryAudio = audioTracks[0];
    const cleanLabel = (primaryAudio.label || '网页标签页音频').trim() || '网页标签页音频';
    this.tabStream = stream;
    this.tabAudioLabel = cleanLabel;

    const handleEnded = () => {
      if (this.tabStream === stream) {
        this.stopTabAudio();
        this.onSourceEnded?.();
      }
    };
    primaryAudio.addEventListener('ended', handleEnded, { once: true });
    const firstVideo = stream.getVideoTracks()[0];
    if (firstVideo) {
      firstVideo.addEventListener('ended', handleEnded, { once: true });
    }

    await pair.ctx.resume();
    // Disconnect analyser from destination so captured tab/system audio never echoes twice through speakers
    try {
      pair.analyser.disconnect();
    } catch {}
    const audioOnlyStream = new MediaStream([primaryAudio]);
    this.tabSource = pair.ctx.createMediaStreamSource(audioOnlyStream);
    this.tabSource.connect(pair.analyser);
    this.rebuildBarMappings(pair.ctx.sampleRate);

    return { ok: true, active: true, label: cleanLabel };
  }

  public stopTabAudio(): void {
    if (this.tabSource) {
      try {
        this.tabSource.disconnect();
      } catch {}
      this.tabSource = null;
    }
    if (this.tabStream) {
      this.tabStream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      this.tabStream = null;
    }
    this.tabAudioLabel = '';
    if (this.mediaElemSource && this.analyser && this.ctx) {
      try {
        this.analyser.connect(this.ctx.destination);
      } catch {}
    }
  }

  public async playLocalAudioFile(file: File): Promise<boolean> {
    this.stopTabAudio();
    this.stopMicrophone();
    this.stopDemoChord();
    const pair = this.ensureAnalyser();
    if (!pair) return false;

    if (!this.audioEl) {
      this.audioEl = new Audio();
      this.audioEl.crossOrigin = 'anonymous';
      this.audioEl.loop = true;
      this.mediaElemSource = pair.ctx.createMediaElementSource(this.audioEl);
      this.mediaElemSource.connect(pair.analyser);
      pair.analyser.connect(pair.ctx.destination);
    }

    if (this.localObjectUrl) {
      URL.revokeObjectURL(this.localObjectUrl);
    }
    this.localObjectUrl = URL.createObjectURL(file);
    this.localFileName = file.name;
    this.audioEl.src = this.localObjectUrl;
    try {
      await pair.ctx.resume();
      await this.audioEl.play();
      return true;
    } catch {
      return false;
    }
  }

  public toggleLocalAudioPause(): boolean {
    if (!this.audioEl || !this.localObjectUrl) return false;
    if (this.audioEl.paused) {
      void this.ctx?.resume();
      void this.audioEl.play();
      return true;
    }
    this.audioEl.pause();
    return false;
  }

  public stopLocalAudio(): void {
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.removeAttribute('src');
      this.audioEl.load();
    }
    if (this.localObjectUrl) {
      URL.revokeObjectURL(this.localObjectUrl);
      this.localObjectUrl = null;
    }
    this.localFileName = '';
  }

  public async toggleMicrophone(): Promise<boolean> {
    if (this.micStream) {
      this.stopMicrophone();
      return false;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      return false;
    }
    this.stopTabAudio();
    this.stopLocalAudio();
    this.stopDemoChord();
    const pair = this.ensureAnalyser();
    if (!pair) return false;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: true,
        },
        video: false,
      });
      await pair.ctx.resume();
      this.micStream = stream;
      this.micSource = pair.ctx.createMediaStreamSource(stream);
      // Do NOT connect mic analyser to ctx.destination to prevent speaker feedback啸叫!
      try {
        pair.analyser.disconnect();
      } catch {}
      this.micSource.connect(pair.analyser);
      return true;
    } catch {
      return false;
    }
  }

  public stopMicrophone(): void {
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {}
      this.micSource = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    // Reconnect local audio output to destination if local audio element exists
    if (this.mediaElemSource && this.analyser && this.ctx) {
      try {
        this.analyser.connect(this.ctx.destination);
      } catch {}
    }
  }

  public startDemoChord(audible = false): boolean {
    this.stopTabAudio();
    this.stopDemoChord();
    this.stopMicrophone();
    const pair = this.ensureAnalyser();
    if (!pair) return false;

    const { ctx, analyser } = pair;
    void ctx.resume();
    try {
      analyser.disconnect();
    } catch {}

    const master = ctx.createGain();
    master.gain.value = 1.0;
    master.connect(analyser);
    if (audible) {
      const outGain = ctx.createGain();
      outGain.gain.value = 0.08;
      master.connect(outGain);
      outGain.connect(ctx.destination);
    }
    this.demoMasterGain = master;

    // Rich full-spectrum harmonic chord spanning 55 Hz bass -> 12 kHz crystal shimmer
    const freqs: Array<{ hz: number; gain: number; type: OscillatorType }> = [
      { hz: 65.41, gain: 0.42, type: 'sine' },     // C2 bass
      { hz: 130.81, gain: 0.36, type: 'triangle' }, // C3
      { hz: 261.63, gain: 0.28, type: 'sine' },     // C4
      { hz: 329.63, gain: 0.26, type: 'triangle' }, // E4
      { hz: 392.0, gain: 0.25, type: 'sine' },      // G4
      { hz: 587.33, gain: 0.22, type: 'sine' },     // D5
      { hz: 1046.5, gain: 0.16, type: 'triangle' }, // C6
      { hz: 2637.0, gain: 0.10, type: 'sine' },     // E7
      { hz: 6272.0, gain: 0.06, type: 'sine' },     // G8 air
      { hz: 11800.0, gain: 0.045, type: 'sine' },   // Shimmer
    ];

    for (const f of freqs) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = f.type;
      osc.frequency.value = f.hz;
      g.gain.value = f.gain;
      osc.connect(g);
      g.connect(master);
      osc.start();
      this.demoOscs.push(osc);
      this.demoGains.push(g);
    }

    let step = 0;
    this.demoLfoTimer = window.setInterval(() => {
      step += 1;
      this.demoGains.forEach((g, idx) => {
        const base = freqs[idx]?.gain ?? 0.15;
        const pulse = 0.55 + 0.45 * Math.sin(step * 0.42 + idx * 0.85);
        g.gain.value = base * pulse;
      });
    }, 90);

    return true;
  }

  public stopDemoChord(): void {
    if (this.demoLfoTimer !== null) {
      window.clearInterval(this.demoLfoTimer);
      this.demoLfoTimer = null;
    }
    for (const osc of this.demoOscs) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {}
    }
    for (const g of this.demoGains) {
      try {
        g.disconnect();
      } catch {}
    }
    this.demoOscs = [];
    this.demoGains = [];
    if (this.demoMasterGain) {
      try {
        this.demoMasterGain.disconnect();
      } catch {}
      this.demoMasterGain = null;
    }
    if (this.mediaElemSource && this.analyser && this.ctx) {
      try {
        this.analyser.connect(this.ctx.destination);
      } catch {}
    }
  }

  public ingestDesktopRelayBands(bands: number[] | null | undefined, isActive: boolean): void {
    if (!isActive || !Array.isArray(bands) || bands.length === 0) {
      this.relayTarget128.fill(0);
      this.relayActiveUntil = 0;
      return;
    }
    const n = bands.length;
    let anyNonZero = false;
    for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
      const pos = (i / (SPECTRUM_BAR_COUNT - 1)) * (n - 1);
      const i0 = Math.floor(pos);
      const i1 = Math.min(n - 1, i0 + 1);
      const frac = pos - i0;
      const v = (Number(bands[i0]) || 0) * (1 - frac) + (Number(bands[i1]) || 0) * frac;
      const clamped = v > 0.005 ? Math.min(1, Math.max(0, v)) : 0;
      if (clamped > 0) anyNonZero = true;
      this.relayTarget128[i] = clamped;
    }
    this.relayActiveUntil = anyNonZero ? Date.now() + 4500 : 0;
  }

  public getActiveMode(): WebAudioSourceMode {
    if (this.tabStream) {
      const hasLiveAudio = this.tabStream.getAudioTracks().some((t) => t.readyState === 'live');
      if (hasLiveAudio) return 'tab_audio';
      this.stopTabAudio();
    }
    if (this.demoOscs.length > 0) return 'demo_chord';
    if (this.micStream) return 'mic';
    if (this.audioEl && this.localObjectUrl && !this.audioEl.paused) return 'local_file';
    return 'none';
  }

  public sampleSpectrumBins(dt: number): { bins: Float32Array; audioLevel: number } {
    const mode = this.getActiveMode();

    // Path A: Real Web Audio 8192-FFT Analyzer (Browser Tab Loopback / Local File / Mic / Synth Demo)
    if (
      (mode === 'tab_audio' || mode === 'local_file' || mode === 'mic' || mode === 'demo_chord') &&
      this.analyser &&
      this.freqData
    ) {
      this.analyser.getByteFrequencyData(this.freqData);
      const data = this.freqData;
      const maxBin = data.length - 1;

      let sumSq = 0;
      for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
        const m = this.barMappings[i];
        const bw = m.idx1 - m.idx0;
        let normVal = 0;

        if (bw <= 1.25) {
          const baseIdx = Math.floor(m.idxCenter);
          const frac = m.idxCenter - baseIdx;
          const v0 = data[Math.min(maxBin, baseIdx)] / 255;
          const v1 = data[Math.min(maxBin, baseIdx + 1)] / 255;
          normVal = v0 + (v1 - v0) * frac;
        } else {
          const start = Math.max(1, Math.floor(m.idx0));
          const end = Math.min(maxBin, Math.ceil(m.idx1));
          let peak = 0;
          let sum = 0;
          let count = 0;
          for (let b = start; b <= end; b++) {
            const v = data[b] / 255;
            if (v > peak) peak = v;
            sum += v;
            count++;
          }
          const avg = count > 0 ? sum / count : 0;
          normVal = peak * 0.68 + avg * 0.32;
        }

        const gated =
          normVal <= SPECTRUM_NOISE_GATE
            ? 0
            : (normVal - SPECTRUM_NOISE_GATE) / (1 - SPECTRUM_NOISE_GATE);
        const shaped =
          gated > 0
            ? Math.min(1.0, Math.pow(gated, 1.26) * m.tiltGain * this.sensitivity)
            : 0;
        this.rawBarScratch[i] = shaped;
        sumSq += shaped * shaped;
      }

      for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
        const prev = i > 0 ? this.rawBarScratch[i - 1] : this.rawBarScratch[i];
        const curr = this.rawBarScratch[i];
        const next =
          i < SPECTRUM_BAR_COUNT - 1 ? this.rawBarScratch[i + 1] : this.rawBarScratch[i];
        const filtered = prev * 0.17 + curr * 0.66 + next * 0.17;
        const curSmooth = this.spectrumBins[i];
        const alpha =
          filtered > curSmooth
            ? 1 - Math.exp(-dt * 28)
            : 1 - Math.exp(-dt * 13);
        const nextVal = curSmooth + (filtered - curSmooth) * alpha;
        this.spectrumBins[i] = nextVal < 0.002 ? 0 : nextVal;
      }

      this.rmsEnergy = Math.sqrt(sumSq / SPECTRUM_BAR_COUNT);
      return {
        bins: this.spectrumBins,
        audioLevel: Math.min(1, this.rmsEnergy * 1.35),
      };
    }

    // Path B: Live Desktop Relay Energy Snapshot
    if (mode === 'desktop_relay') {
      let sumSq = 0;
      for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
        const target = Math.min(1, this.relayTarget128[i] * this.sensitivity);
        this.spatialBarScratch[i] = target;
      }
      for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
        const prev = i > 0 ? this.spatialBarScratch[i - 1] : this.spatialBarScratch[i];
        const curr = this.spatialBarScratch[i];
        const next =
          i < SPECTRUM_BAR_COUNT - 1 ? this.spatialBarScratch[i + 1] : this.spatialBarScratch[i];
        const filtered = prev * 0.2 + curr * 0.6 + next * 0.2;
        const cur = this.spectrumBins[i];
        const alpha = filtered > cur ? 1 - Math.exp(-dt * 16) : 1 - Math.exp(-dt * 10);
        const nextVal = cur + (filtered - cur) * alpha;
        this.spectrumBins[i] = nextVal < 0.002 ? 0 : nextVal;
        sumSq += this.spectrumBins[i] * this.spectrumBins[i];
      }
      this.rmsEnergy = Math.sqrt(sumSq / SPECTRUM_BAR_COUNT);
      return {
        bins: this.spectrumBins,
        audioLevel: Math.min(1, this.rmsEnergy * 1.3),
      };
    }

    // Path C: Strictly Silent -> decay cleanly to exact 0.0000 (ZERO fake procedural waves!)
    let anyResidual = false;
    const decay = 1 - Math.exp(-dt * 16);
    for (let i = 0; i < SPECTRUM_BAR_COUNT; i++) {
      if (this.spectrumBins[i] > 0) {
        this.spectrumBins[i] -= this.spectrumBins[i] * decay;
        if (this.spectrumBins[i] < 0.0015) {
          this.spectrumBins[i] = 0;
        } else {
          anyResidual = true;
        }
      }
    }
    if (!anyResidual) {
      this.rmsEnergy = 0;
    }
    return { bins: this.spectrumBins, audioLevel: 0 };
  }

  public getDiagnostics(): WebAudioDiagnostics {
    const mode = this.getActiveMode();
    return {
      mode,
      tabAudioActive: mode === 'tab_audio',
      tabAudioLabel: this.tabAudioLabel,
      isPlayingLocalFile: Boolean(this.audioEl && this.localObjectUrl && !this.audioEl.paused),
      localFileName: this.localFileName,
      micActive: Boolean(this.micStream),
      demoActive: this.demoOscs.length > 0,
      desktopRelayActive: false,
      isAudioActive: mode !== 'none' && this.rmsEnergy > 0.002,
      rmsEnergy: Number(this.rmsEnergy.toFixed(4)),
      sampleRate: this.ctx?.sampleRate ?? this.mappedSampleRate,
    };
  }

  public dispose(): void {
    this.stopTabAudio();
    this.stopDemoChord();
    this.stopMicrophone();
    this.stopLocalAudio();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
