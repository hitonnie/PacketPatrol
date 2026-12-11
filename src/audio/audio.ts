import { makeRng, next, randomSeed } from '../core/rng';
import { shuffleTracks, type Track } from './soundtrack';

export const AUDIO_CHANNELS = [
  ['music', 'Background music'],
  ['office', 'Office ambience'],
  ['traffic', 'Street traffic'],
  ['typing', 'Terminal typing'],
  ['effects', 'Interaction and notification sounds'],
] as const;

type Channel = typeof AUDIO_CHANNELS[number][0];
type AudioPreferences = Record<Channel, number> & { muted: boolean };
const STORAGE_KEY = 'packet-patrol-audio-v1';
const defaults: AudioPreferences = { muted: false, music: 45, office: 38, traffic: 30, typing: 45, effects: 55 };

const feedback = {
  button: { notes: [78], duration: 0.05, level: 0.11 },
  person: { notes: [61, 66], duration: 0.075, level: 0.16 },
  device: { notes: [56, 68], duration: 0.055, level: 0.14 },
  notification: { notes: [74, 79], duration: 0.11, level: 0.18 },
  incident: { notes: [67, 63, 67], duration: 0.14, level: 0.21 },
  warning: { notes: [61, 58], duration: 0.18, level: 0.20 },
  success: { notes: [67, 71, 74], duration: 0.11, level: 0.17 },
} as const;

export type FeedbackSound = keyof typeof feedback;

function loadPreferences(): AudioPreferences {
  const result = { ...defaults };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (typeof saved?.muted === 'boolean') result.muted = saved.muted;
    for (const [key] of AUDIO_CHANNELS) {
      const value = saved?.[key];
      if (typeof value === 'number' && Number.isFinite(value)) result[key] = Math.max(0, Math.min(100, value));
    }
  } catch {
    // Storage may be disabled in a browser or embedded preview.
  }
  return result;
}

class GameAudio {
  private preferences = loadPreferences();
  private listeners = new Set<() => void>();
  private context: AudioContext | null = null;
  private master!: GainNode;
  private channels!: Record<Channel, GainNode>;
  private room!: GainNode;
  private street!: GainNode;
  private noise!: AudioBuffer;
  private playing = false;
  private staff = 0;
  private rng = makeRng(randomSeed());
  private queue: Track[] = [];
  private track: Track | null = null;
  private beatAt = 0;
  private step = 0;
  private carAt = 0;
  private officeAt = 0;
  private typedAt = -1;
  private controlAt = -1;
  private alertUntil = 0;
  private foreground = true;
  private initializing = false;

  getPreferences = (): AudioPreferences => this.preferences;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  setPreferences(update: Partial<AudioPreferences>): void {
    this.preferences = { ...this.preferences, ...update };
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.preferences)); } catch { /* session-only */ }
    this.applyMix();
    for (const listener of this.listeners) listener();
    if (!this.preferences.muted) this.unlock();
  }

  private gain(value: number, destination: AudioNode): GainNode {
    const node = this.context!.createGain();
    node.gain.value = value;
    node.connect(destination);
    return node;
  }

  unlock = (): void => {
    if (this.preferences.muted || typeof window.AudioContext !== 'function' || this.initializing) return;
    if (!this.context) {
      const context = this.context = new AudioContext();
      const limiter = context.createDynamicsCompressor();
      limiter.connect(context.destination);
      this.master = this.gain(0, limiter);
      this.channels = {
        music: this.gain(0, this.master), office: this.gain(0, this.master),
        traffic: this.gain(0, this.master), typing: this.gain(0, this.master),
        effects: this.gain(0, this.master),
      };
      this.room = this.gain(0, this.channels.office);
      this.street = this.gain(0, this.channels.traffic);
      this.noise = context.createBuffer(1, context.sampleRate * 4, context.sampleRate);
      const samples = this.noise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = next(this.rng) * 2 - 1;
      this.noiseBed(this.room, 200, 0.28);
      for (const [frequency, level] of [[54, 0.025], [108, 0.009]]) {
        const fan = context.createOscillator();
        fan.frequency.value = frequency;
        fan.connect(this.gain(level, this.room));
        fan.start();
      }
      this.noiseBed(this.street, 320, 0.10);
      this.beatAt = context.currentTime + 0.07;
      this.carAt = context.currentTime + 5;
      this.officeAt = context.currentTime + 2;
      window.setInterval(this.schedule, 160);
      this.applyMix();
    }
    const context = this.context;
    if (!this.foreground || context.state === 'running') return;
    this.initializing = true;
    void context.resume().then(() => {
      if (this.foreground) this.schedule();
      else this.pauseWhenHidden(context);
    }).catch(() => {}).finally(() => { this.initializing = false; });
  };

  private noiseBed(output: AudioNode, cutoff: number, level: number): void {
    const context = this.context!;
    const source = context.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;
    source.connect(filter);
    filter.connect(this.gain(level, output));
    source.start();
  }

  setOffice(playing: boolean, staff = 0): void {
    if (playing === this.playing && staff === this.staff) return;
    this.playing = playing;
    this.staff = staff;
    this.applyMix();
  }

  setForeground(visible: boolean): void {
    this.foreground = visible;
    this.applyMix();
    const context = this.context;
    if (context && !visible && context.state === 'running') this.pauseWhenHidden(context);
    if (context && visible && !this.preferences.muted) this.unlock();
  }

  private pauseWhenHidden(context: AudioContext): void {
    void context.suspend().then(() => {
      if (this.foreground) this.unlock();
    }).catch(() => {});
  }

  private applyMix(): void {
    if (!this.context) return;
    const now = this.context.currentTime;
    this.master.gain.setTargetAtTime(this.preferences.muted || !this.foreground ? 0 : 0.8, now, 0.045);
    for (const [id] of AUDIO_CHANNELS) {
      this.channels[id].gain.setTargetAtTime(this.preferences[id] / 100, now, 0.06);
    }
    this.room.gain.setTargetAtTime(this.playing ? 0.58 + Math.min(this.staff, 25) * 0.018 : 0, now, 0.6);
    this.street.gain.setTargetAtTime(this.playing ? 0.75 : 0, now, 0.6);
  }

  private tone(output: AudioNode, at: number, midi: number, duration: number, level: number, voice: OscillatorType): void {
    const context = this.context!;
    const osc = context.createOscillator();
    osc.type = voice;
    osc.frequency.value = 440 * 2 ** ((midi - 69) / 12);
    const envelope = this.gain(0.0001, output);
    envelope.gain.setValueAtTime(0.0001, at);
    envelope.gain.exponentialRampToValueAtTime(level, at + Math.min(0.035, duration / 4));
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    osc.connect(envelope);
    osc.start(at);
    osc.stop(at + duration + 0.015);
    osc.onended = () => { osc.disconnect(); envelope.disconnect(); };
  }

  private noiseBurst(output: AudioNode, at: number, duration: number, cutoff: number, level: number, type: BiquadFilterType, pan = 0): void {
    const context = this.context!;
    const source = context.createBufferSource();
    source.buffer = this.noise;
    const filter = context.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = cutoff;
    if (duration > 0.5) filter.frequency.exponentialRampToValueAtTime(cutoff * 0.65, at + duration);
    const panner = context.createStereoPanner();
    panner.pan.setValueAtTime(pan, at);
    if (duration > 1) panner.pan.linearRampToValueAtTime(-pan, at + duration);
    const envelope = this.gain(0.0001, output);
    envelope.gain.setValueAtTime(0.0001, at);
    envelope.gain.exponentialRampToValueAtTime(level, at + Math.min(0.65, duration * 0.20));
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    source.connect(filter);
    filter.connect(panner);
    panner.connect(envelope);
    source.start(at, next(this.rng) * Math.max(0, this.noise.duration - duration));
    source.stop(at + duration);
    source.onended = () => { source.disconnect(); filter.disconnect(); panner.disconnect(); envelope.disconnect(); };
  }

  keystroke(isEnter = false): void {
    const context = this.context;
    if (context?.state !== 'running' || this.preferences.muted || this.preferences.typing === 0 || !this.foreground) return;
    const at = context.currentTime;
    if (at - this.typedAt < 0.028) return;
    this.typedAt = at;
    this.noiseBurst(this.channels.typing, at, isEnter ? 0.067 : 0.041, isEnter ? 1000 : 1750 + next(this.rng) * 1000, 0.34, 'bandpass');
    this.tone(this.channels.typing, at, isEnter ? 44 : 50, 0.036, 0.071, 'sine');
  }

  playFeedback(sound: FeedbackSound): void {
    const context = this.context;
    if (!context || (context.state !== 'running' && !this.initializing) ||
        this.preferences.muted || this.preferences.effects === 0 || !this.foreground) return;
    const now = context.currentTime;
    const alert = sound === 'notification' || sound === 'incident' || sound === 'warning' || sound === 'success';
    const cue = feedback[sound];
    if (alert) {
      // An incident often triggers email and manager toasts in the same tick.
      if (now < this.alertUntil && sound === 'notification') return;
      this.alertUntil = now + 0.5;
    } else {
      if (now - this.controlAt < 0.06) return;
      this.controlAt = now;
    }
    cue.notes.forEach((note, index) => {
      this.tone(this.channels.effects, now + 0.015 + index * cue.duration * 0.7, note, cue.duration, cue.level, 'triangle');
    });
  }

  private musicStep(at: number, track: Track, step: number): number {
    const beat = 60 / track.bpm;
    const bar = Math.floor(step / 8);
    const tick = step % 8;
    const chord = track.chords[bar % track.chords.length];
    const output = this.channels.music;
    const arranged = bar >= 4 && bar < 28;
    if (tick === 0) {
      for (const note of chord) this.tone(output, at, note + 12, beat * 3.65, 0.032, 'sine');
    }
    if (track.bassPattern.includes(tick)) {
      this.tone(output, at, chord[0] - (tick === 0 ? 12 : 0), beat * 0.81, 0.114, 'triangle');
    }
    const lead = track.melody[(step + (bar >= 16 ? 4 : 0)) % track.melody.length];
    if (arranged && lead !== null) {
      const pitch = chord[lead % chord.length] + (lead >= 7 ? 24 : 12);
      this.tone(output, at, pitch, beat * 0.78, 0.105, track.voice);
      this.tone(output, at + beat * 0.75, pitch, beat * 0.62, 0.026, 'sine');
    }
    if (bar >= 8 && bar < 26 && (tick === 2 || tick === 6)) {
      this.noiseBurst(output, at, 0.045, 2900, 0.059, 'highpass');
    }
    return beat / 2;
  }

  private schedule = (): void => {
    const context = this.context;
    if (!context || context.state !== 'running') return;
    const now = context.currentTime;
    // Resuming after an OS interruption drops any backlog of unscheduled notes.
    this.beatAt = Math.max(this.beatAt, now + 0.025);
    while (this.beatAt < now + 0.32) {
      if (!this.track || this.step >= 32 * 8) {
        if (this.queue.length === 0) this.queue = shuffleTracks(this.rng, this.track);
        this.track = this.queue.shift()!;
        this.step = 0;
      }
      if (!this.preferences.muted && this.preferences.music > 0) {
        this.beatAt += this.musicStep(this.beatAt, this.track, this.step);
      } else this.beatAt += 30 / this.track.bpm;
      this.step++;
    }
    if (!this.playing || this.preferences.muted) return;
    if (now >= this.carAt) {
      this.carAt = now + 8 + next(this.rng) * 12;
      if (this.preferences.traffic > 0) this.noiseBurst(this.street, now + 0.025, 2.6, 490, 0.50, 'lowpass', next(this.rng) > 0.5 ? 0.8 : -0.8);
    }
    if (now >= this.officeAt) {
      this.officeAt = now + 3 + next(this.rng) * 8;
      if (this.staff && this.preferences.office > 0) {
        this.noiseBurst(this.room, now + 0.025, 0.72, 550 + next(this.rng) * 400, 0.22, 'bandpass', next(this.rng) - 0.5);
      }
    }
  };
}

export const gameAudio = new GameAudio();
