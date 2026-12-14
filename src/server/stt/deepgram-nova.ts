import WebSocket from 'ws';
import { SttEmitter, lastWordEndOf, type Transcriber } from './types.ts';

// Deepgram Nova-3 (wss://api.deepgram.com/v1/listen) : alternative à Flux.
// Fin de phrase par silence (endpointing) + filet de sécurité UtteranceEnd.
// Pas d'événement « eager » : la spéculation n'est pas possible avec ce moteur.
//
// Doc : https://developers.deepgram.com/reference/speech-to-text/listen-streaming

export interface NovaOptions {
  apiKey: string;
  host: string;
  model: string;
  language: string; // 'multi' = détection automatique et alternance de langues
  endpointingMs: number;
  utteranceEndMs: number;
  keyterms: string[];
  label: string;
}

export class DeepgramNovaTranscriber extends SttEmitter implements Transcriber {
  readonly label: string;
  private ws: WebSocket | null = null;
  private open = false;
  private closed = false;
  private pending: Buffer[] = [];
  private segments: string[] = [];
  private lastWordEnd: number | undefined;
  private keepAlive: NodeJS.Timeout | null = null;
  private lastPartial = '';

  constructor(private opts: NovaOptions) {
    super();
    this.label = opts.label;
  }

  start(): Promise<void> {
    const p = new URLSearchParams({
      model: this.opts.model,
      language: this.opts.language,
      encoding: 'linear16',
      sample_rate: '16000',
      channels: '1',
      interim_results: 'true',
      punctuate: 'true',
      smart_format: 'true',
      endpointing: String(this.opts.endpointingMs),
      utterance_end_ms: String(Math.max(1000, this.opts.utteranceEndMs)),
      vad_events: 'true',
    });
    for (const term of this.opts.keyterms.slice(0, 100)) p.append('keyterm', term);
    const url = `wss://${this.opts.host}/v1/listen?${p.toString()}`;

    return new Promise((resolve) => {
      const ws = new WebSocket(url, { headers: { Authorization: `Token ${this.opts.apiKey}` } });
      this.ws = ws;
      ws.on('open', () => {
        this.open = true;
        for (const chunk of this.pending) ws.send(chunk);
        this.pending = [];
        this.keepAlive = setInterval(() => {
          if (this.open) ws.send(JSON.stringify({ type: 'KeepAlive' }));
        }, 8000);
        resolve();
      });
      ws.on('message', (data, isBinary) => {
        if (!isBinary) this.handle(data.toString());
      });
      ws.on('unexpected-response', (_req, res) => {
        this.emit({ kind: 'error', message: `Deepgram Nova refused the connection: HTTP ${res.statusCode}`, fatal: true });
        resolve();
      });
      ws.on('error', (err) => {
        if (!this.closed) this.emit({ kind: 'error', message: `Deepgram Nova: ${err.message}`, fatal: true });
        resolve();
      });
      ws.on('close', (code) => {
        this.open = false;
        if (this.keepAlive) clearInterval(this.keepAlive);
        if (!this.closed && code !== 1000) this.emit({ kind: 'error', message: `Deepgram Nova closed (${code})`, fatal: true });
      });
    });
  }

  private handle(text: string): void {
    let msg: any;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (msg.type === 'SpeechStarted') {
      this.emit({ kind: 'speech-start' });
      return;
    }
    if (msg.type === 'UtteranceEnd') {
      this.endTurn();
      return;
    }
    if (msg.type !== 'Results') return;
    const alt = msg.channel?.alternatives?.[0];
    const transcript: string = (alt?.transcript ?? '').trim();
    const audioEnd = Number(msg.start) + Number(msg.duration);
    const end = Number.isFinite(audioEnd) ? audioEnd : undefined;
    if (msg.is_final) {
      if (transcript) {
        this.segments.push(transcript);
        this.lastWordEnd = lastWordEndOf(alt?.words) ?? this.lastWordEnd;
      }
      const full = this.segments.join(' ');
      if (full) this.partial(full, end);
      if (msg.speech_final) this.endTurn();
    } else if (transcript) {
      this.partial([...this.segments, transcript].join(' '), end);
    }
  }

  private partial(text: string, audioEnd?: number): void {
    if (text === this.lastPartial && audioEnd === undefined) return;
    this.lastPartial = text;
    this.emit({ kind: 'partial', text, audioEnd });
  }

  private endTurn(): void {
    const full = this.segments.join(' ').trim();
    if (!full) return;
    this.emit({ kind: 'end', text: full, lastWordEnd: this.lastWordEnd });
    this.segments = [];
    this.lastPartial = '';
    this.lastWordEnd = undefined;
  }

  write(pcm: Buffer): void {
    if (this.closed) return;
    if (this.open && this.ws) this.ws.send(pcm);
    else this.pending.push(pcm);
  }

  flush(): void {
    if (this.open && this.ws) this.ws.send(JSON.stringify({ type: 'Finalize' }));
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.keepAlive) clearInterval(this.keepAlive);
    const ws = this.ws;
    if (!ws) return;
    try {
      if (this.open) ws.send(JSON.stringify({ type: 'CloseStream' }));
    } catch {
      /* ignore */
    }
    setTimeout(() => ws.terminate(), 1500).unref();
  }
}
