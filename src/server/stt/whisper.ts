import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { SttEmitter, type Transcriber } from './types.ts';
import { EnergyVad } from './vad.ts';

// Mode confidentiel : whisper.cpp en local (accéléré Metal sur Apple Silicon).
// Rien ne sort de la machine pour la transcription.
//
// whisper.cpp n'est pas un moteur de streaming : on découpe la parole avec un VAD
// local et on décode l'énoncé en cours :
//   - pendant la parole, toutes les ~900 ms → résultat intermédiaire ;
//   - après 250 ms de silence → décodage « eager » (spéculatif) ;
//   - après 550 ms de silence → fin de tour ; on réutilise le décodage eager si
//     l'interlocuteur n'a pas repris entre-temps (on gagne ~300 ms).
// Plus lent que Deepgram : chaque décodage prend 150 à 600 ms selon le modèle.

export interface WhisperOptions {
  serverUrl: string; // vide = on lance whisper-server nous-mêmes
  bin: string;
  model: string;
  port: number;
  language: string;
  threads: number;
  eagerMs: number;
  eotMs: number;
  partialEveryMs: number;
  label: string;
}

// Hallucinations classiques de Whisper sur du silence ou du bruit.
const HALLUCINATIONS = [
  /sous-titr/i,
  /amara\.org/i,
  /merci d'avoir regardé/i,
  /thanks? for watching/i,
  /^\[.*\]$/,
  /^\(.*\)$/,
  /^\*.*\*$/,
  /^\.+$/,
];

let sharedServer: { url: string; proc: ChildProcess | null; ready: Promise<void> } | null = null;

async function ensureServer(opts: WhisperOptions): Promise<string> {
  if (opts.serverUrl) return opts.serverUrl.replace(/\/$/, '');
  if (sharedServer) {
    await sharedServer.ready;
    return sharedServer.url;
  }
  if (!fs.existsSync(opts.model)) {
    throw new Error(`Whisper model not found: ${opts.model}. Run “npm run whisper:setup”.`);
  }
  const url = `http://127.0.0.1:${opts.port}`;
  const args = ['-m', opts.model, '--host', '127.0.0.1', '--port', String(opts.port), '-l', opts.language, '-t', String(opts.threads), '-nt'];
  const proc = spawn(opts.bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr?.on('data', (d) => (stderr = (stderr + d.toString()).slice(-2000)));
  const ready = new Promise<void>((resolve, reject) => {
    proc.on('error', (err) =>
      reject(new Error(`Couldn’t start ${opts.bin} (${err.message}). Install whisper.cpp: “brew install whisper.cpp”.`)),
    );
    proc.on('exit', (code) => {
      if (sharedServer?.proc === proc) sharedServer = null;
      reject(new Error(`whisper-server stopped (code ${code}). ${stderr.slice(-400)}`));
    });
    const started = Date.now();
    const poll = async () => {
      try {
        const res = await fetch(url + '/');
        if (res.ok || res.status === 404) return resolve();
      } catch {
        /* pas encore prêt */
      }
      if (Date.now() - started > 90_000) return reject(new Error('whisper-server not responding after 90 s.'));
      setTimeout(poll, 300);
    };
    poll();
  });
  sharedServer = { url, proc, ready };
  process.once('exit', () => proc.kill());
  await ready;
  return url;
}

function wav(pcm: Buffer): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

export class WhisperTranscriber extends SttEmitter implements Transcriber {
  readonly label: string;
  private url = '';
  private vad = new EnergyVad();
  private utterance: Buffer[] = [];
  private utteranceBytes = 0;
  private preRoll: Buffer[] = [];
  private speaking = false;
  private lastPartialAt = 0;
  private busy: Promise<void> = Promise.resolve();
  private decoding = false;
  private eager: { bytes: number; text: Promise<string> } | null = null;
  private eagerSent = false;
  private closed = false;
  private lastSpeechEnd = 0;

  constructor(private opts: WhisperOptions) {
    super();
    this.label = opts.label;
  }

  async start(): Promise<void> {
    try {
      this.url = await ensureServer(this.opts);
    } catch (err) {
      this.emit({ kind: 'error', message: (err as Error).message, fatal: true });
    }
  }

  write(pcm: Buffer): void {
    if (this.closed || !this.url) return;
    const st = this.vad.push(pcm);
    if (!this.speaking) {
      // Garde 300 ms avant le début de parole pour ne pas couper la première syllabe.
      this.preRoll.push(pcm);
      if (this.preRoll.length > 4) this.preRoll.shift();
      if (st.voiced) {
        this.speaking = true;
        this.utterance = [...this.preRoll];
        this.utteranceBytes = this.utterance.reduce((n, b) => n + b.length, 0);
        this.preRoll = [];
        this.lastPartialAt = Date.now();
        this.emit({ kind: 'speech-start' });
      }
      return;
    }

    this.utterance.push(pcm);
    this.utteranceBytes += pcm.length;

    if (st.voiced) {
      if (this.eagerSent) {
        this.eagerSent = false;
        this.eager = null;
        this.emit({ kind: 'resumed' });
      }
      this.eager = null;
      const now = Date.now();
      if (now - this.lastPartialAt >= this.opts.partialEveryMs && !this.decoding) {
        this.lastPartialAt = now;
        const audio = Buffer.concat(this.utterance);
        this.queue(async () => {
          const text = await this.decode(audio);
          if (text && this.speaking) this.emit({ kind: 'partial', text });
        });
      }
      // Énoncé trop long : on coupe à 20 s.
      if (this.utteranceBytes > 20 * 32000) this.finishTurn();
      return;
    }

    const silenceMs = st.silenceSec * 1000;
    if (silenceMs >= this.opts.eagerMs && !this.eager) {
      const audio = Buffer.concat(this.utterance);
      this.lastSpeechEnd = this.vad.lastVoicedEnd;
      const textP = this.enqueueDecode(audio);
      this.eager = { bytes: audio.length, text: textP };
      textP.then((text) => {
        if (this.eager && this.eager.text === textP && text && this.speaking) {
          this.eagerSent = true;
          this.emit({ kind: 'eager', text, lastWordEnd: this.lastSpeechEnd });
        }
      });
    }
    if (silenceMs >= this.opts.eotMs) this.finishTurn();
  }

  private finishTurn(): void {
    const eager = this.eager;
    const audio = Buffer.concat(this.utterance);
    const lastSpeechEnd = this.vad.lastVoicedEnd;
    this.speaking = false;
    this.utterance = [];
    this.utteranceBytes = 0;
    this.eager = null;
    this.eagerSent = false;
    // Réutilise le décodage eager : seules des trames de silence ont été ajoutées depuis.
    const textP = eager ? eager.text : this.enqueueDecode(audio);
    textP.then((text) => {
      if (text) this.emit({ kind: 'end', text, lastWordEnd: lastSpeechEnd });
    });
  }

  private enqueueDecode(audio: Buffer): Promise<string> {
    return new Promise((resolve) => {
      this.queue(async () => resolve(await this.decode(audio)));
    });
  }

  private queue(job: () => Promise<void>): void {
    this.busy = this.busy.then(job).catch((err) => this.emit({ kind: 'error', message: `Whisper: ${err.message}`, fatal: false }));
  }

  private async decode(pcm: Buffer): Promise<string> {
    if (this.closed || pcm.length < 16000) return ''; // < 0,5 s : rien d'utile
    this.decoding = true;
    try {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(wav(pcm))], { type: 'audio/wav' }), 'audio.wav');
      form.append('response_format', 'json');
      form.append('temperature', '0');
      form.append('language', this.opts.language);
      const res = await fetch(this.url + '/inference', { method: 'POST', body: form });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { text?: string };
      const text = (json.text ?? '').replace(/\s+/g, ' ').trim();
      if (!text || HALLUCINATIONS.some((re) => re.test(text))) return '';
      return text;
    } finally {
      this.decoding = false;
    }
  }

  flush(): void {
    if (this.speaking) this.finishTurn();
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}
