import type { Speaker } from '../shared/protocol.ts';

// Capture des deux flux, gardés séparés pour savoir qui parle sans diarisation :
//   « Moi » : le micro (getUserMedia) ;
//   « Eux » : l'audio de l'onglet Google Meet (getDisplayMedia, partage d'onglet + audio).
// L'image de l'onglet Meet, fournie avec ce partage, est seulement affichée dans la page
// (onVideo) : elle n'est envoyée nulle part.
// Mode test : un fichier audio rejoué à la place de l'onglet (et du micro pour la démo à 2 voix).

export type FrameHandler = (speaker: Speaker, pcm: ArrayBuffer, rms: number) => void;

/** CaptureController (Chrome 109+) : garder Dialog devant après le choix de l'onglet. */
interface FocusController {
  setFocusBehavior(behavior: 'focus-captured-surface' | 'no-focus-change'): void;
}
declare const CaptureController: { new (): FocusController } | undefined;

export class AudioCapture {
  private ctx: AudioContext | null = null;
  private nodes: Partial<Record<Speaker, AudioWorkletNode>> = {};
  private streams: MediaStream[] = [];
  private sources: AudioBufferSourceNode[] = [];
  private sink: GainNode | null = null;
  onFrame: FrameHandler = () => {};
  onEnded: (reason: string, replay: boolean) => void = () => {};
  /** Image de l'onglet partagé (null à l'arrêt). */
  onVideo: (stream: MediaStream | null) => void = () => {};

  private async context(): Promise<AudioContext> {
    if (this.ctx) return this.ctx;
    let ctx: AudioContext;
    try {
      // Contexte à 16 kHz : Chrome rééchantillonne lui-même, avec un bon filtre.
      ctx = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' });
    } catch {
      ctx = new AudioContext({ latencyHint: 'interactive' });
    }
    await ctx.audioWorklet.addModule('/build/worklet.js');
    // Les nœuds doivent être reliés à la sortie pour être cadencés ; gain 0 = muet.
    this.sink = ctx.createGain();
    this.sink.gain.value = 0;
    this.sink.connect(ctx.destination);
    this.ctx = ctx;
    return ctx;
  }

  private node(ctx: AudioContext, speaker: Speaker): AudioWorkletNode {
    const node = new AudioWorkletNode(ctx, 'pcm16k', { numberOfInputs: 1, numberOfOutputs: 1 });
    node.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => this.onFrame(speaker, e.data.pcm, e.data.rms);
    node.connect(this.sink!);
    this.nodes[speaker] = node;
    return node;
  }

  /** Démarrage réel : demande le micro puis le partage de l'onglet Meet avec son audio. */
  async startLive(withMic: boolean): Promise<void> {
    const ctx = await this.context();
    await ctx.resume();
    if (withMic) {
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      this.streams.push(mic);
      ctx.createMediaStreamSource(mic).connect(this.node(ctx, 'moi'));
    }
    const controller = typeof CaptureController === 'function' ? new CaptureController() : undefined;
    const tab = await navigator.mediaDevices.getDisplayMedia({
      // L'image de l'onglet est affichée dans Dialog : une image fluide, plafonnée pour ménager le processeur.
      video: { displaySurface: 'browser', frameRate: { ideal: 24, max: 30 }, width: { max: 1280 }, height: { max: 800 } } as MediaTrackConstraints,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false } as MediaTrackConstraints,
      preferCurrentTab: false,
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include',
      systemAudio: 'exclude',
      controller,
    } as DisplayMediaStreamOptions);
    // Chrome bascule sinon sur l'onglet Meet ; à appeler juste après le choix.
    try {
      controller?.setFocusBehavior('no-focus-change');
    } catch {
      /* trop tard ou non pris en charge : Chrome affiche l'onglet Meet */
    }
    this.streams.push(tab);
    const audioTracks = tab.getAudioTracks();
    if (!audioTracks.length) {
      this.stop();
      throw new Error('No audio shared: choose the Google Meet tab and turn on “Also share tab audio”.');
    }
    for (const t of tab.getTracks()) t.addEventListener('ended', () => this.onEnded('Tab sharing stopped.', false));
    ctx.createMediaStreamSource(new MediaStream(audioTracks)).connect(this.node(ctx, 'eux'));
    const videoTracks = tab.getVideoTracks();
    if (videoTracks.length) this.onVideo(new MediaStream(videoTracks));
  }

  /** Mode test : rejoue un enregistrement comme s'il venait de l'onglet Meet (et du micro). */
  async startReplay(eux: ArrayBuffer, moi: ArrayBuffer | null, micForMoi: boolean): Promise<void> {
    const ctx = await this.context();
    await ctx.resume();
    const euxBuf = await ctx.decodeAudioData(eux);
    const moiBuf = moi ? await ctx.decodeAudioData(moi) : null;
    const euxNode = this.node(ctx, 'eux');
    const when = ctx.currentTime + 0.15;
    const play = (buf: AudioBuffer, target: AudioWorkletNode) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(target);
      src.connect(ctx.destination); // on entend la démo
      src.start(when);
      this.sources.push(src);
      return src;
    };
    const main = play(euxBuf, euxNode);
    main.onended = () => this.onEnded('Replay finished.', true);
    if (moiBuf) play(moiBuf, this.node(ctx, 'moi'));
    else if (micForMoi) {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      this.streams.push(mic);
      ctx.createMediaStreamSource(mic).connect(this.node(ctx, 'moi'));
    }
  }

  stop(): void {
    for (const s of this.sources) {
      s.onended = null;
      try {
        s.stop();
      } catch {
        /* déjà arrêté */
      }
    }
    this.sources = [];
    for (const st of this.streams) for (const t of st.getTracks()) t.stop();
    this.streams = [];
    this.onVideo(null);
    for (const n of Object.values(this.nodes)) {
      n.port.onmessage = null;
      n.disconnect();
    }
    this.nodes = {};
  }
}
