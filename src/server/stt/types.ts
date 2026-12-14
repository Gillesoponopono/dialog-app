// Interface commune à tous les moteurs de transcription (Deepgram Flux, Deepgram Nova,
// Whisper local, moteur simulé). Le reste de l'application ne connaît que ces événements.
//
// Un « tour » = une prise de parole continue d'un locuteur. Chaque moteur émet :
//   partial  : texte complet du tour en cours (résultat intermédiaire, peut encore changer)
//   eager    : fin de tour probable (permet de préparer la réponse en avance)
//   resumed  : finalement, le locuteur continue (annule l'« eager »)
//   end      : fin de tour confirmée, texte définitif
//   speech-start : début de parole détecté

export interface SttWord {
  word: string;
  start: number; // secondes depuis le début du flux audio
  end: number;
}

export type SttEvent =
  /** audioEnd : position (s) jusqu'à laquelle l'audio a été transcrit, si le moteur la donne. */
  | { kind: 'partial'; text: string; audioEnd?: number }
  | { kind: 'eager'; text: string; lastWordEnd?: number }
  | { kind: 'resumed' }
  | { kind: 'end'; text: string; lastWordEnd?: number }
  | { kind: 'speech-start' }
  | { kind: 'error'; message: string; fatal: boolean }
  | { kind: 'info'; message: string };

export type SttListener = (ev: SttEvent) => void;

export interface Transcriber {
  readonly label: string;
  /** Ouvre la connexion. L'audio reçu avant l'ouverture est mis en tampon, jamais perdu. */
  start(): Promise<void>;
  /** PCM 16 bits, 16 kHz, mono. */
  write(pcm: Buffer): void;
  /** Force la fin du tour en cours. */
  flush(): void;
  close(): Promise<void>;
  onEvent(listener: SttListener): void;
}

/** Petit utilitaire partagé : émetteur d'événements typé. */
export class SttEmitter {
  private listeners: SttListener[] = [];
  onEvent(listener: SttListener): void {
    this.listeners.push(listener);
  }
  protected emit(ev: SttEvent): void {
    for (const l of this.listeners) {
      try {
        l(ev);
      } catch (err) {
        console.error('[stt] listener error', err);
      }
    }
  }
}

export function lastWordEndOf(words: unknown): number | undefined {
  if (!Array.isArray(words) || words.length === 0) return undefined;
  const last = words[words.length - 1] as { end?: unknown };
  const end = Number(last?.end);
  return Number.isFinite(end) && end > 0 ? end : undefined;
}
