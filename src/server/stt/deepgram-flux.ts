import WebSocket from 'ws';
import { SttEmitter, lastWordEndOf, type Transcriber } from './types.ts';

// Deepgram Flux (wss://api.deepgram.com/v2/listen) : modèle conversationnel avec
// détection de fin de tour intégrée (~260 ms annoncés), et un événement
// « EagerEndOfTurn » qui arrive encore plus tôt. C'est le moteur par défaut :
// la fin de tour est le point de départ de toute la chaîne de latence.
//
// Doc : https://developers.deepgram.com/reference/speech-to-text/listen-flux

export interface FluxOptions {
  apiKey: string;
  host: string;
  model: string; // flux-general-multi (FR, EN, ES, DE… avec détection auto) ou flux-general-en
  languageHints: string[];
  eotThreshold: number;
  eagerEotThreshold: number; // 0 = désactivé
  eotTimeoutMs: number;
  keyterms: string[];
  label: string;
}

export class DeepgramFluxTranscriber extends SttEmitter implements Transcriber {
  readonly label: string;
  private ws: WebSocket | null = null;
  private open = false;
  private pending: Buffer[] = [];
  private closed = false;
  private lastText = '';

  constructor(private opts: FluxOptions) {
    super();
    this.label = opts.label;
  }

  start(): Promise<void> {
    const p = new URLSearchParams({
      model: this.opts.model,
      encoding: 'linear16',
      sample_rate: '16000',
      eot_threshold: String(this.opts.eotThreshold),
      eot_timeout_ms: String(this.opts.eotTimeoutMs),
    });
    if (this.opts.eagerEotThreshold > 0) p.set('eager_eot_threshold', String(this.opts.eagerEotThreshold));
    if (this.opts.model.endsWith('-multi')) {
      for (const h of this.opts.languageHints) p.append('language_hint', h);
    }
    for (const term of this.opts.keyterms.slice(0, 100)) p.append('keyterm', term);

    const url = `wss://${this.opts.host}/v2/listen?${p.toString()}`;
    return new Promise((resolve) => {
      const ws = new WebSocket(url, { headers: { Authorization: `Token ${this.opts.apiKey}` } });
      this.ws = ws;
      ws.on('open', () => {
        this.open = true;
        // Vide le tampon accumulé pendant la poignée de main : aucun échantillon perdu.
        for (const chunk of this.pending) ws.send(chunk);
        this.pending = [];
        resolve();
      });
      ws.on('message', (data, isBinary) => {
        if (isBinary) return;
        this.handle(data.toString());
      });
      ws.on('unexpected-response', (_req, res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          const hint = res.statusCode === 401 ? ' (invalid DEEPGRAM_API_KEY?)' : '';
          this.emit({ kind: 'error', message: `Deepgram Flux refused the connection: HTTP ${res.statusCode}${hint} ${body.slice(0, 200)}`, fatal: true });
          resolve();
        });
      });
      ws.on('error', (err) => {
        if (!this.closed) this.emit({ kind: 'error', message: `Deepgram Flux: ${err.message}`, fatal: true });
        resolve();
      });
      ws.on('close', (code, reason) => {
        this.open = false;
        if (!this.closed && code !== 1000) {
          this.emit({ kind: 'error', message: `Deepgram Flux closed (${code}) ${reason.toString()}`, fatal: true });
        }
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
    switch (msg.type) {
      case 'TurnInfo': {
        const transcript: string = (msg.transcript ?? '').trim();
        const lastWordEnd = lastWordEndOf(msg.words);
        const audioEnd = Number(msg.audio_window_end);
        const end = Number.isFinite(audioEnd) ? audioEnd : undefined;
        switch (msg.event) {
          case 'StartOfTurn':
            this.lastText = '';
            this.emit({ kind: 'speech-start' });
            if (transcript) this.emitPartial(transcript, end);
            break;
          case 'Update':
            if (transcript) this.emitPartial(transcript, end);
            break;
          case 'EagerEndOfTurn':
            if (transcript) this.emit({ kind: 'eager', text: transcript, lastWordEnd });
            break;
          case 'TurnResumed':
            this.emit({ kind: 'resumed' });
            if (transcript) this.emitPartial(transcript, end);
            break;
          case 'EndOfTurn':
            if (transcript) this.emit({ kind: 'end', text: transcript, lastWordEnd });
            this.lastText = '';
            break;
        }
        break;
      }
      case 'Error':
        this.emit({ kind: 'error', message: `Deepgram Flux: ${msg.code ?? ''} ${msg.description ?? ''}`, fatal: true });
        break;
      case 'Warning':
        this.emit({ kind: 'info', message: `Deepgram Flux: ${msg.description ?? msg.code}` });
        break;
    }
  }

  private emitPartial(text: string, audioEnd?: number): void {
    // Texte identique mais couverture audio plus longue : utile pour savoir que la phrase est complète.
    if (text === this.lastText && audioEnd === undefined) return;
    this.lastText = text;
    this.emit({ kind: 'partial', text, audioEnd });
  }

  write(pcm: Buffer): void {
    if (this.closed) return;
    if (this.open && this.ws) this.ws.send(pcm);
    else this.pending.push(pcm);
  }

  flush(): void {
    if (this.open && this.ws) this.ws.send(JSON.stringify({ type: 'ForceEndTurn' }));
  }

  async close(): Promise<void> {
    this.closed = true;
    const ws = this.ws;
    if (!ws) return;
    try {
      if (this.open) ws.send(JSON.stringify({ type: 'CloseStream' }));
    } catch {
      /* déjà fermé */
    }
    setTimeout(() => ws.terminate(), 1500).unref();
  }
}
