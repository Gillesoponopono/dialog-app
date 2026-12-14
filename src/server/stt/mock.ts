import fs from 'node:fs';
import { SttEmitter, type Transcriber } from './types.ts';
import type { Speaker } from '../../shared/protocol.ts';

// Moteur simulé, pour tester sans clé Deepgram ni Whisper.
// Il rejoue le script (texte + horodatage de chaque mot) d'un enregistrement de démo,
// cadencé par l'audio réellement reçu : un mot n'apparaît que lorsque l'audio
// correspondant est arrivé. Il imite le comportement de Flux :
//   résultats intermédiaires toutes les ~240 ms, « eager » 150 ms après le dernier mot,
//   fin de tour 260 ms après (délai annoncé par Deepgram pour Flux).
// Les latences mesurées avec ce moteur excluent donc la transcription réelle.

export interface ScriptWord {
  word: string;
  start: number;
  end: number;
}
export interface ScriptTurn {
  speaker: Speaker;
  text: string;
  start: number;
  end: number;
  words: ScriptWord[];
}
export interface DemoScript {
  duration: number;
  turns: ScriptTurn[];
}

export function loadScript(file: string): DemoScript | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as DemoScript;
  } catch {
    return null;
  }
}

export interface MockOptions {
  script: DemoScript;
  speaker: Speaker;
  eotDelayMs: number;
  eagerDelayMs: number; // 0 = pas d'eager
  updateEveryMs: number;
  label: string;
}

export class MockTranscriber extends SttEmitter implements Transcriber {
  readonly label: string;
  private turns: ScriptTurn[];
  private idx = 0;
  private samples = 0;
  private started = false;
  private eagerSent = false;
  private lastUpdate = -1;
  private lastWords = 0;

  constructor(private opts: MockOptions) {
    super();
    this.label = opts.label;
    this.turns = opts.script.turns.filter((t) => t.speaker === opts.speaker);
  }

  async start(): Promise<void> {}

  write(pcm: Buffer): void {
    this.samples += pcm.length / 2;
    const t = this.samples / 16000;
    while (this.idx < this.turns.length) {
      const turn = this.turns[this.idx];
      if (t < turn.start) return;
      if (!this.started) {
        this.started = true;
        this.emit({ kind: 'speech-start' });
      }
      const heard = turn.words.filter((w) => w.end <= t);
      if (heard.length > this.lastWords && (t - this.lastUpdate) * 1000 >= this.opts.updateEveryMs) {
        this.lastWords = heard.length;
        this.lastUpdate = t;
        this.emit({ kind: 'partial', text: heard.map((w) => w.word).join(' '), audioEnd: t });
      }
      const sinceEnd = (t - turn.end) * 1000;
      if (this.opts.eagerDelayMs > 0 && !this.eagerSent && sinceEnd >= this.opts.eagerDelayMs) {
        this.eagerSent = true;
        this.emit({ kind: 'eager', text: turn.text, lastWordEnd: turn.end });
      }
      if (sinceEnd >= this.opts.eotDelayMs) {
        this.emit({ kind: 'end', text: turn.text, lastWordEnd: turn.end });
        this.idx++;
        this.started = false;
        this.eagerSent = false;
        this.lastWords = 0;
        this.lastUpdate = -1;
        continue;
      }
      return;
    }
  }

  flush(): void {}
  async close(): Promise<void> {}
}
