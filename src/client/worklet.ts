// AudioWorklet : tourne sur le fil audio temps réel du navigateur (jamais ralenti, même
// si l'onglet est en arrière-plan). Convertit l'audio en PCM 16 bits / 16 kHz / mono et
// envoie des trames de 80 ms : petites trames = transcription qui démarre plus tôt.

declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const TARGET = 16000;
const FRAME = 1280; // 80 ms

class Pcm16kProcessor extends AudioWorkletProcessor {
  private ratio = sampleRate / TARGET;
  private buf = new Int16Array(FRAME);
  private n = 0;
  private pos = 0;
  private acc = 0;
  private accN = 0;
  private sumSq = 0;
  private started = false;

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (!input || input.length === 0) {
      // Source momentanément inactive : on continue d'émettre du silence pour que
      // l'horloge audio reste alignée sur l'horloge murale (mesure des latences).
      if (this.started) for (let i = 0; i < 128; i++) this.feed(0);
      return true;
    }
    this.started = true;
    const a = input[0];
    const b = input.length > 1 ? input[1] : null;
    for (let i = 0; i < a.length; i++) this.feed(b ? (a[i] + b[i]) * 0.5 : a[i]);
    return true;
  }

  private feed(s: number): void {
    if (this.ratio === 1) {
      this.push(s);
      return;
    }
    // Décimation par moyenne (filtre passe-bas simple) : suffisant pour la voix.
    this.acc += s;
    this.accN++;
    this.pos += 1;
    if (this.pos >= this.ratio) {
      this.pos -= this.ratio;
      this.push(this.acc / this.accN);
      this.acc = 0;
      this.accN = 0;
    }
  }

  private push(s: number): void {
    const v = Math.max(-1, Math.min(1, s));
    this.buf[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
    this.sumSq += v * v;
    if (this.n === FRAME) {
      const out = this.buf;
      this.port.postMessage({ pcm: out.buffer, rms: Math.sqrt(this.sumSq / FRAME) }, [out.buffer]);
      this.buf = new Int16Array(FRAME);
      this.n = 0;
      this.sumSq = 0;
    }
  }
}

registerProcessor('pcm16k', Pcm16kProcessor);
