// Détection d'activité vocale par énergie, en trames de 20 ms, avec plancher de bruit adaptatif.
// Sert à deux choses :
//   1. mesurer précisément l'instant où l'interlocuteur s'arrête de parler (référence des latences) ;
//   2. découper la parole pour le moteur Whisper local, qui n'a pas de détection de fin de tour.

const FRAME = 320; // 20 ms à 16 kHz

export interface VadState {
  voiced: boolean;
  /** Secondes de silence continu depuis la dernière trame voisée. */
  silenceSec: number;
  /** Secondes de parole continue. */
  speechSec: number;
}

export class EnergyVad {
  private floor = 80;
  private samples = 0;
  private remainder: Int16Array = new Int16Array(0);
  private voicedRun = 0;
  private silentRun = 0;
  private inSpeech = false;
  /** Position (s) de la fin de la dernière trame voisée. */
  lastVoicedEnd = 0;
  /** Position (s) de la fin de la dernière plage de parole suivie d'au moins 150 ms de silence. */
  lastSpeechEnd = 0;

  constructor(private minRms = 250, private ratio = 3.5) {}

  /** Traite un bloc PCM. Renvoie l'état après le bloc. */
  push(pcm: Buffer): VadState {
    const incoming = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength >> 1);
    let data: Int16Array;
    if (this.remainder.length) {
      data = new Int16Array(this.remainder.length + incoming.length);
      data.set(this.remainder);
      data.set(incoming, this.remainder.length);
    } else {
      data = incoming;
    }
    let i = 0;
    for (; i + FRAME <= data.length; i += FRAME) {
      let sum = 0;
      for (let j = i; j < i + FRAME; j++) sum += data[j] * data[j];
      const rms = Math.sqrt(sum / FRAME);
      this.samples += FRAME;
      const threshold = Math.max(this.minRms, this.floor * this.ratio);
      const voiced = rms > threshold;
      if (voiced) {
        this.voicedRun++;
        this.silentRun = 0;
        if (this.voicedRun >= 2) this.inSpeech = true;
        this.lastVoicedEnd = this.samples / 16000;
      } else {
        this.silentRun++;
        this.voicedRun = 0;
        // Plancher de bruit : suit lentement le niveau des trames non voisées.
        this.floor = this.floor * 0.97 + Math.max(rms, 10) * 0.03;
        if (this.inSpeech && this.silentRun * 0.02 >= 0.15) {
          this.inSpeech = false;
          this.lastSpeechEnd = this.lastVoicedEnd;
        }
      }
    }
    this.remainder = data.slice(i);
    return {
      voiced: this.inSpeech,
      silenceSec: this.silentRun * 0.02,
      speechSec: this.voicedRun * 0.02,
    };
  }

  /** Secondes d'audio traitées. */
  get position(): number {
    return this.samples / 16000;
  }

  get speaking(): boolean {
    return this.inSpeech;
  }
}
