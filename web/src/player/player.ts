// Thin wrapper over libmedia AVPlayer: local File playback, track listing/selection,
// play/pause/seek/rate with a serialized command queue so sync logic never overlaps async player calls.

// libmedia AVMediaType / AVCodecID (FFmpeg numbering)
const MEDIA_VIDEO = 0;
const MEDIA_AUDIO = 1;
const MEDIA_SUBTITLE = 3;

const CODEC_NAMES: Record<number, string> = {
  2: 'MPEG-2', 12: 'MPEG-4', 27: 'H.264', 139: 'VP8', 167: 'VP9', 173: 'HEVC', 196: 'VVC', 225: 'AV1',
  86017: 'MP3', 86018: 'AAC', 86019: 'AC3', 86020: 'DTS', 86021: 'Vorbis', 86028: 'FLAC', 86045: 'MLP',
  86056: 'E-AC3', 86060: 'TrueHD', 86076: 'Opus',
  94208: 'VobSub', 94210: 'Text', 94212: 'SSA', 94213: 'MOV text', 94214: 'PGS', 94225: 'SRT', 94226: 'WebVTT', 94230: 'ASS',
};
const UNSUPPORTED_AUDIO = new Set([86060, 86045]); // TrueHD/MLP: no wasm decoder in libmedia
const EXTERNAL_LANG = 'x-ext'; // marker language we give to external subtitle files

export interface Track {
  id: number;
  kind: 'video' | 'audio' | 'subtitle';
  codec: string;
  codecId: number;
  language: string;
  title: string;
  channels?: number;
  isDefault: boolean;
  isForced: boolean;
  external?: boolean;
  supported: boolean;
  label: string;
}

const LANG_NAMES: Record<string, string> = {
  rus: 'Русский', ru: 'Русский', eng: 'English', en: 'English', jpn: 'Japanese', ja: 'Japanese', ukr: 'Українська',
  ger: 'Deutsch', deu: 'Deutsch', fre: 'Français', fra: 'Français', spa: 'Español', ita: 'Italiano', chi: 'Chinese',
  zho: 'Chinese', kor: 'Korean', por: 'Português', pol: 'Polski', per: 'Persian', fas: 'Persian', ara: 'Arabic', tur: 'Türkçe',
  und: '',
};

function channelLabel(n?: number) {
  if (!n) return '';
  if (n === 1) return 'mono';
  if (n === 2) return '2.0';
  if (n === 6) return '5.1';
  if (n === 8) return '7.1';
  return n + 'ch';
}

type AVPlayerCtor = new (opts: any) => any;
let AVPlayerClass: AVPlayerCtor | null = null;
let AVEvents: Record<string, string> = {};

async function loadLib() {
  if (AVPlayerClass) return;
  const url = new URL('libmedia/avplayer.js', document.baseURI).href;
  const mod = await import(/* @vite-ignore */ url);
  AVPlayerClass = mod.default;
  AVEvents = (mod.default as any).Events ?? mod.Events;
  (mod.default as any).level = 2; // warn
}

export interface PlayerEvents {
  ended(): void;
  error(msg: string): void;
  audioSuspended(): void;
  tracksChanged(): void;
}

export class MediaPlayer {
  private av: any = null;
  private queue: Promise<unknown> = Promise.resolve();
  private paused = true;
  private seekingTo: number | null = null;
  private rate = 1;
  private volume = 1;
  private lastPos = 0;
  private started = false;
  file: File | null = null;
  duration = 0;
  tracks: Track[] = [];
  preferredAudio = -1;
  preferredSubtitle = -1; // -1 = auto, -2 = off
  subtitlesOn = true;

  constructor(private container: HTMLDivElement, private ev: Partial<PlayerEvents> = {}) {
    // libmedia internals sometimes reject without reaching our awaits; while loading, treat that as a load error
    window.addEventListener('unhandledrejection', (e) => {
      if (this.openError) this.openError(new Error(String(e.reason?.message ?? e.reason)));
    });
  }

  static async init() {
    await loadLib();
  }

  get hasFile() {
    return !!this.av && this.started;
  }

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch((e) => console.warn('player op failed', e));
    return p;
  }

  private openError: ((e: Error) => void) | null = null;

  /**
   * Runs a loading step with a timeout. libmedia sometimes fails inside its workers without rejecting
   * (e.g. a missing wasm => "Uncaught (in promise)"), which would hang the UI and the command queue forever.
   */
  private guarded<T>(fn: () => Promise<T>, ms: number, what: string): Promise<T> {
    let timer = 0;
    const fail = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error(`${what}: плеер не ответил за ${ms / 1000} с`)), ms);
      this.openError = reject;
    });
    const p = Promise.race([this.run(fn), fail]).finally(() => {
      clearTimeout(timer);
      this.openError = null;
    });
    return p.catch(async (e) => {
      // unblock the queue and drop the broken instance
      this.queue = Promise.resolve();
      const av = this.av;
      this.av = null;
      this.started = false;
      try { await av?.destroy(); } catch {}
      this.container.innerHTML = '';
      throw e;
    });
  }

  private async createAv() {
    await loadLib();
    if (this.av) {
      try { await this.av.destroy(); } catch {}
      this.av = null;
    }
    this.container.innerHTML = '';
    const base = new URL('libmedia/wasm', document.baseURI).href;
    this.av = new AVPlayerClass!({
      container: this.container,
      wasmBaseUrl: base,
      enableHardware: true,
      enableWebCodecs: true,
      enableWorker: true,
      enableAudioWorklet: true,
      preLoadTime: 4,
      findBestStream: (streams: any[], mediaType: number) => this.pickStream(streams, mediaType),
    });
    this.av.on(AVEvents.ENDED ?? 'ended', () => {
      this.paused = true;
      this.ev.ended?.();
    });
    this.av.on(AVEvents.ERROR ?? 'error', (e: any) => {
      const msg = e?.message ?? String(e);
      if (this.openError) this.openError(new Error(msg));
      else this.ev.error?.(msg);
    });
    this.av.on(AVEvents.STREAM_UPDATE ?? 'streamUpdate', () => {
      this.readTracks();
      this.ev.tracksChanged?.();
    });
  }

  // Called by libmedia during play()/checkUseMSE (after load, so this.tracks is filled).
  // `streams` here carry raw wasm pointers in codecpar, so we match by stream id against our parsed tracks.
  private pickStream(streams: any[], mediaType: number) {
    const kind = mediaType === MEDIA_VIDEO ? 'video' : mediaType === MEDIA_AUDIO ? 'audio' : mediaType === MEDIA_SUBTITLE ? 'subtitle' : null;
    if (!kind) return undefined;
    const tracks = this.tracks.filter((t) => t.kind === kind && !t.external);
    const byId = (id: number) => streams.find((s) => s.id === id);
    const want = kind === 'audio' ? this.preferredAudio : kind === 'subtitle' ? this.preferredSubtitle : -1;
    // Subtitles "off" still starts the subtitle pipeline (hidden via setSubtitleEnable(false)),
    // otherwise libmedia can't switch subtitles on later.
    if (want >= 0 && byId(want)) return byId(want);
    const pick =
      tracks.find((t) => t.isDefault && t.supported) ?? tracks.find((t) => t.supported) ?? tracks[0];
    return pick ? byId(pick.id) : undefined;
  }

  private readTracks() {
    if (!this.av) return;
    const streams: any[] = this.av.getStreams();
    this.tracks = streams
      .map((s): Track | null => {
        const cp = s.codecparProxy ?? s.codecpar ?? {};
        const type = cp.codecType;
        const kind = type === MEDIA_VIDEO ? 'video' : type === MEDIA_AUDIO ? 'audio' : type === MEDIA_SUBTITLE ? 'subtitle' : null;
        if (!kind) return null;
        if (kind === 'video' && s.disposition & 0x400) return null;
        const md = s.metadata ?? {};
        let language = String(md.language ?? md.LANGUAGE ?? md.lang ?? '').toLowerCase();
        if (kind === 'subtitle' && language === EXTERNAL_LANG) {
          const name = String(md.title ?? 'файл');
          return {
            id: s.id, kind, codec: CODEC_NAMES[cp.codecId] ?? '', codecId: cp.codecId, language: '', title: name,
            isDefault: false, isForced: false, external: true, supported: true, label: `Внешние: ${name}`,
          };
        }
        // Matroska's default Language is "eng" and muxers omit it, so a missing language in MKV means English
        if (!language && kind !== 'video' && /\.(mkv|mka|mks|webm)$/i.test(this.file?.name ?? '')) language = 'eng';
        const title = String(md.title ?? md.TITLE ?? md.handlerName ?? '');
        const codecId = cp.codecId;
        const channels = cp.chLayout?.nbChannels ?? cp.channels;
        const codec = CODEC_NAMES[codecId] ?? `codec ${codecId}`;
        const supported = !(kind === 'audio' && UNSUPPORTED_AUDIO.has(codecId));
        const langName = LANG_NAMES[language] ?? language;
        const parts = [langName, title && title !== langName ? title : '', codec, kind === 'audio' ? channelLabel(channels) : '']
          .filter(Boolean);
        return {
          id: s.id,
          kind,
          codec,
          codecId,
          language,
          title,
          channels,
          isDefault: !!(s.disposition & 0x1),
          isForced: !!(s.disposition & 0x40),
          supported,
          label: parts.join(' · ') + (supported ? '' : ' (не поддерживается)'),
        };
      })
      .filter((t): t is Track => !!t);
  }

  /** Opens the file and reads its tracks. Does not start playback. */
  open(file: File) {
    return this.guarded(async () => {
      this.started = false;
      this.paused = true;
      this.seekingTo = null;
      this.lastPos = 0;
      this.file = file;
      await this.createAv();
      await this.av.load(file);
      this.duration = Number(this.av.getDuration()) / 1000;
      this.readTracks();
      return this.tracks;
    }, 60_000, 'Открытие файла');
  }

  /** Starts decoding with the preferred tracks, then pauses/seeks to the requested state. Must be called from a user gesture the first time (audio). */
  start(position: number, paused: boolean) {
    return this.guarded(async () => {
      this.av.setVolume(0);
      await this.av.play({ audio: true, video: true, subtitle: true });
      this.started = true;
      if (this.preferredSubtitle === -2) this.av.setSubtitleEnable(false);
      else if (this.preferredSubtitle >= 0 && this.av.getSelectedSubtitleStreamId() !== this.preferredSubtitle) {
        try { await this.av.selectSubtitle(this.preferredSubtitle); } catch (e) { console.warn('initial subtitle select failed', e); }
      }
      if (paused) await this.av.pause();
      this.paused = paused;
      if (position > 0.5) {
        this.seekingTo = position;
        try { await this.av.seek(BigInt(Math.round(position * 1000))); } finally { this.seekingTo = null; }
      }
      this.av.setVolume(this.volume);
      if (this.rate !== 1) this.av.setPlaybackRate(this.rate);
      if (this.av.isSuspended?.()) this.ev.audioSuspended?.();
    }, 45_000, 'Запуск воспроизведения');
  }

  getPosition(): number {
    if (this.seekingTo !== null) return this.seekingTo;
    if (!this.av || !this.started) return 0;
    const p = Number(this.av.currentTime) / 1000;
    if (isFinite(p) && p >= 0) this.lastPos = p;
    return this.lastPos;
  }

  isPaused() {
    return this.paused;
  }

  setPaused(paused: boolean) {
    if (!this.hasFile) return Promise.resolve();
    this.paused = paused;
    return this.run(async () => {
      if (paused) await this.av.pause();
      else {
        await this.av.play();
        if (this.av.isSuspended?.()) this.ev.audioSuspended?.();
      }
    });
  }

  seek(position: number) {
    if (!this.hasFile) return Promise.resolve();
    position = Math.max(0, Math.min(position, this.duration ? this.duration - 0.5 : position));
    this.seekingTo = position;
    this.lastPos = position;
    return this.run(async () => {
      try {
        await this.av.seek(BigInt(Math.round(position * 1000)));
      } finally {
        this.seekingTo = null;
      }
    });
  }

  setSpeed(rate: number) {
    this.rate = rate;
    if (this.hasFile) this.av.setPlaybackRate(rate);
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.av) this.av.setVolume(v);
  }

  getVolume() {
    return this.volume;
  }

  async resumeAudio() {
    if (this.av?.isSuspended?.()) await this.av.resume();
  }

  selectedAudio(): number {
    return this.av?.getSelectedAudioStreamId?.() ?? -1;
  }

  selectedSubtitle(): number {
    if (!this.subtitlesOn) return -2;
    return this.av?.getSelectedSubtitleStreamId?.() ?? -1;
  }

  selectAudio(id: number) {
    this.preferredAudio = id;
    if (!this.hasFile) return Promise.resolve();
    return this.run(() => this.av.selectAudio(id));
  }

  selectSubtitle(id: number) {
    this.preferredSubtitle = id;
    if (!this.hasFile) return Promise.resolve();
    return this.run(async () => {
      if (id === -2) {
        this.subtitlesOn = false;
        this.av.setSubtitleEnable(false);
        return;
      }
      this.subtitlesOn = true;
      this.av.setSubtitleEnable(true);
      if (this.av.getSelectedSubtitleStreamId() !== id) await this.av.selectSubtitle(id);
    });
  }

  addExternalSubtitle(file: File) {
    return this.run(async () => {
      const before = new Set(this.tracks.map((t) => t.id));
      await this.av.loadExternalSubtitle({ source: file, title: file.name, lang: EXTERNAL_LANG });
      this.readTracks();
      const t = this.tracks.find((x) => x.external && !before.has(x.id)) ?? this.tracks.filter((x) => x.external).pop();
      if (!t) throw new Error('субтитры не распознаны');
      this.preferredSubtitle = t.id;
      this.subtitlesOn = true;
      if (this.started) {
        this.av.setSubtitleEnable(true);
        await this.av.selectSubtitle(t.id);
      }
      return t.id;
    });
  }

  setSubtitleDelay(ms: number) {
    this.av?.setSubtitleDelay?.(ms);
  }

  resize() {
    if (!this.av) return;
    const r = this.container.getBoundingClientRect();
    if (r.width && r.height) this.av.resize(r.width, r.height);
  }

  stats() {
    try {
      return { mse: this.av?.isMSE?.(), stats: this.av?.getStats?.() };
    } catch {
      return null;
    }
  }

  async destroy() {
    await this.run(async () => {
      if (this.av) await this.av.destroy();
      this.av = null;
      this.started = false;
      this.file = null;
    });
  }
}
