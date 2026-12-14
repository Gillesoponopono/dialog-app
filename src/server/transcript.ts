import { config } from './config.ts';
import type { Speaker } from '../shared/protocol.ts';
import type { ClaudeEngine } from './ai/claude.ts';

// Transcription gardée en mémoire uniquement (sauvegarde disque seulement sur option).
// Pour garder les requêtes IA courtes : on envoie les 2-3 dernières minutes en clair,
// et un résumé glissant de ce qui précède, mis à jour en tâche de fond.

export interface Segment {
  speaker: Speaker;
  text: string;
  startAt: number;
  endAt: number;
}

const MAX_UNSUMMARIZED_MS = 6 * 60_000;

export class TranscriptStore {
  readonly segments: Segment[] = [];
  summary = '';
  private summarizedUpTo = 0;
  private summarizing = false;
  readonly startedAt = Date.now();

  add(seg: Segment): void {
    this.segments.push(seg);
  }

  private stamp(at: number): string {
    const s = Math.max(0, Math.round((at - this.startedAt) / 1000));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  line(seg: Segment): string {
    return `[${this.stamp(seg.startAt)}] ${seg.speaker === 'eux' ? 'Eux' : 'Moi'} : ${seg.text}`;
  }

  /** Fenêtre récente + segments anciens pas encore couverts par le résumé (jamais de trou). */
  recentText(at: number): string {
    const windowStart = at - config.ai.windowSeconds * 1000;
    const hardStart = at - MAX_UNSUMMARIZED_MS;
    return this.segments
      .filter((s, i) => s.endAt >= windowStart || (i >= this.summarizedUpTo && s.endAt >= hardStart))
      .map((s) => this.line(s))
      .join('\n');
  }

  /** Lance un résumé quand assez de texte est sorti de la fenêtre récente. */
  maybeSummarize(engine: ClaudeEngine | null, at: number): void {
    if (!engine || this.summarizing) return;
    const windowStart = at - config.ai.windowSeconds * 1000;
    let end = this.summarizedUpTo;
    while (end < this.segments.length && this.segments[end].endAt < windowStart) end++;
    const slice = this.segments.slice(this.summarizedUpTo, end);
    const chars = slice.reduce((n, s) => n + s.text.length, 0);
    if (!slice.length || chars < config.ai.summaryEveryChars) return;
    this.summarizing = true;
    engine
      .summarize(this.summary, slice.map((s) => this.line(s)).join('\n'))
      .then((summary) => {
        this.summary = summary;
        this.summarizedUpTo = end;
      })
      .catch((err) => console.warn('[résumé] échec :', err?.message ?? err))
      .finally(() => (this.summarizing = false));
  }

  toMarkdown(): string {
    return this.segments.map((s) => `- **${s.speaker === 'eux' ? 'Eux' : 'Moi'}** [${this.stamp(s.startAt)}] ${s.text}`).join('\n');
  }
}
