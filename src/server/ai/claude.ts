import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.ts';
import { now } from '../time.ts';
import { buildUserMessage, SUMMARY_SYSTEM, type TurnContext } from './prompt.ts';

// Chemin « intelligent » : Claude Haiku 5.5 en streaming.
//
// Choix guidés par la latence (temps jusqu'au premier mot affiché) :
//  - Haiku : le modèle le plus rapide de la gamme ;
//  - réflexion désactivée + effort « low » : le premier jeton de texte arrive sans
//    phase de réflexion préalable (configurable via AI_THINKING / AI_EFFORT) ;
//  - prompt système (consignes + dossier + fiches) mis en cache et « réchauffé » par
//    une requête max_tokens: 0 au démarrage de la session : le premier appel lit le cache
//    au lieu de traiter tout le dossier ; la connexion HTTPS reste ouverte (keep-alive),
//    donc pas de poignée de main TLS sur le chemin critique ;
//  - entretien du cache pendant les silences (> 4 min sans requête) : le cache dure 5 min ;
//  - seule la transcription récente (2-3 min) + un résumé glissant sont envoyés à froid ;
//  - sortie courte (format imposé, max_tokens 400) et diffusée mot à mot.
//
// L'API Messages d'Anthropic est en HTTP + SSE (pas de WebSocket) : le serveur garde la
// connexion chaude et relaie chaque jeton au navigateur par le WebSocket local.

export interface SuggestCallbacks {
  onFirstToken(at: number): void;
  onText(delta: string): void;
  onStartUsage?(usage: Anthropic.Usage): void;
}

export interface SuggestResult {
  stopReason: string | null;
  usage: Anthropic.Usage;
  /** Temps jusqu'au premier jeton de chaque requête parallèle (ms), null si inconnu. */
  ttfts: (number | null)[];
}

/** Cumul des jetons et du coût de toutes les requêtes Claude depuis le démarrage du serveur. */
export interface ClaudeUsage {
  requests: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  usd: number;
  /** Requêtes interrompues dont la sortie a été estimée. */
  estimated: number;
}

export class ClaudeEngine {
  readonly client: Anthropic;
  private system: Anthropic.TextBlockParam[];
  warm = false;
  warmInfo = '';
  cachedTokens = 0;
  private lastRequestAt = 0;
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private keepAliveUsers = 0;
  private warming: Promise<void> | null = null;
  private totals: ClaudeUsage = { requests: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, usd: 0, estimated: 0 };

  constructor(systemPrompt: string) {
    this.client = new Anthropic({
      apiKey: config.ai.apiKey,
      authToken: null,
      baseURL: config.ai.baseURL,
      maxRetries: 1,
      timeout: 30_000,
    });
    this.system = [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }];
  }

  usage(): ClaudeUsage {
    return { ...this.totals };
  }

  /** Ajoute une requête au compteur. `estimatedOutput` : requête interrompue, sortie estimée. */
  private record(u: Partial<Anthropic.Usage> | undefined, estimatedOutput?: number): void {
    if (!u) return;
    const input = u.input_tokens ?? 0;
    const cacheRead = u.cache_read_input_tokens ?? 0;
    const cacheWrite = u.cache_creation_input_tokens ?? 0;
    const output = estimatedOutput ?? u.output_tokens ?? 0;
    const p = config.ai.prices;
    const mult = input + cacheRead + cacheWrite > 100_000 ? 5 : 1;
    const t = this.totals;
    t.requests++;
    t.input += input;
    t.cacheRead += cacheRead;
    t.cacheWrite += cacheWrite;
    t.output += output;
    t.usd += (mult * (input * p.input + cacheRead * p.cacheRead + cacheWrite * p.cacheWrite + output * p.output)) / 1e6;
    if (estimatedOutput !== undefined) t.estimated++;
  }

  get model(): string {
    return config.ai.model;
  }

  /** Paramètres communs : identiques entre réchauffage et vraies requêtes, sinon le cache ne sert pas. */
  private common() {
    return {
      model: config.ai.model,
      system: this.system,
      thinking: config.ai.thinking === 'off' ? ({ type: 'disabled' } as const) : ({ type: 'adaptive' } as const),
      output_config: { effort: config.ai.effort },
    };
  }

  /** Écrit (ou rafraîchit) le cache du prompt système, sans générer de texte. */
  prewarm(): Promise<void> {
    if (this.warming) return this.warming;
    this.warming = (async () => {
      const t0 = now();
      try {
        const res = await this.client.messages.create({
          ...this.common(),
          max_tokens: 0,
          messages: [{ role: 'user', content: 'échauffement' }],
        });
        this.lastRequestAt = Date.now();
        const u = res.usage;
        this.record(u);
        const written = u.cache_creation_input_tokens ?? 0;
        const read = u.cache_read_input_tokens ?? 0;
        this.cachedTokens = written + read;
        this.warm = this.cachedTokens > 0;
        this.warmInfo = this.warm
          ? `${this.cachedTokens.toLocaleString('en-US')} tokens cached (${read ? 'already warm' : 'written'}) · ${Math.round(now() - t0)} ms`
          : `prompt not cached (too short?) · ${u.input_tokens} tokens`;
      } finally {
        this.warming = null;
      }
    })();
    return this.warming;
  }

  /** Garde le cache chaud tant qu'au moins une session écoute. */
  acquireKeepAlive(): void {
    this.keepAliveUsers++;
    if (this.keepAliveTimer) return;
    this.keepAliveTimer = setInterval(() => {
      if (Date.now() - this.lastRequestAt > config.ai.keepAliveMs) {
        this.prewarm().catch((err) => console.warn('[ia] entretien du cache :', describeError(err)));
      }
    }, 20_000);
    this.keepAliveTimer.unref();
  }

  releaseKeepAlive(): void {
    this.keepAliveUsers = Math.max(0, this.keepAliveUsers - 1);
    if (this.keepAliveUsers === 0 && this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  /**
   * Suggestion en streaming. Avec AI_HEDGE=2, deux requêtes identiques partent en parallèle :
   * la première qui produit un jeton est affichée, l'autre est abandonnée dès son premier jeton
   * (ce qui permet aussi de mesurer, dans la même session, le gain sur la traîne de latence).
   */
  async suggest(ctx: TurnContext, signal: AbortSignal, cb: SuggestCallbacks, hedge = config.ai.hedge): Promise<SuggestResult> {
    this.lastRequestAt = Date.now();
    const n = Math.max(1, Math.min(3, hedge));
    const params = {
      ...this.common(),
      max_tokens: config.ai.maxTokens,
      messages: [{ role: 'user' as const, content: buildUserMessage(ctx) }],
    };
    const ctrls = Array.from({ length: n }, () => new AbortController());
    const abortAll = () => ctrls.forEach((c) => c.abort());
    if (signal.aborted) abortAll();
    signal.addEventListener('abort', abortAll, { once: true });
    const t0 = now();
    const ttfts: (number | null)[] = new Array(n).fill(null);
    const usages: (Anthropic.Usage | undefined)[] = [];
    let winner = -1;

    const runOne = async (i: number): Promise<Anthropic.Message | null> => {
      const stream = this.client.messages.stream(params, { signal: ctrls[i].signal });
      let final: Anthropic.Message | null = null;
      let chars = 0;
      try {
        for await (const ev of stream) {
          if (ev.type === 'message_start') {
            usages[i] = ev.message.usage;
          } else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') {
            if (ttfts[i] === null) {
              const at = now();
              ttfts[i] = at - t0;
              if (winner === -1) {
                winner = i;
                if (usages[i]) cb.onStartUsage?.(usages[i]!);
                cb.onFirstToken(at);
              } else {
                ctrls[i].abort(); // perdant : on n'avait besoin que de son temps de réponse
                return null;
              }
            }
            chars += ev.delta.text.length;
            if (winner === i) cb.onText(ev.delta.text);
          }
        }
        final = await stream.finalMessage();
        if (winner === i) ctrls.forEach((c, j) => j !== i && c.abort());
        return final;
      } catch (err) {
        if (ctrls[i].signal.aborted && !signal.aborted) return null;
        throw err;
      } finally {
        // Requête interrompue : entrée connue (début du flux), sortie estimée (~3 caractères par jeton).
        if (final) this.record(final.usage);
        else this.record(usages[i], Math.ceil(chars / 3));
      }
    };

    const results = await Promise.allSettled(ctrls.map((_, i) => runOne(i)));
    signal.removeEventListener('abort', abortAll);
    if (signal.aborted) {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    }
    const pick = winner >= 0 ? results[winner] : results.find((r) => r.status === 'fulfilled' && r.value) ?? results[0];
    if (pick.status === 'rejected') throw pick.reason;
    if (!pick.value) throw new Error('no response');
    return { stopReason: pick.value.stop_reason, usage: pick.value.usage, ttfts };
  }

  /** Résumé glissant du début de l'appel (en tâche de fond, jamais sur le chemin critique). */
  async summarize(previous: string, text: string): Promise<string> {
    const res = await this.client.messages.create({
      model: config.ai.model,
      max_tokens: 700,
      thinking: { type: 'disabled' },
      output_config: { effort: 'low' },
      system: SUMMARY_SYSTEM,
      messages: [
        {
          role: 'user',
          content: `${previous ? `Résumé précédent :\n${previous}\n\n` : ''}Suite de la transcription à intégrer :\n${text}\n\nDonne le résumé mis à jour.`,
        },
      ],
    });
    this.record(res.usage);
    let out = '';
    for (const block of res.content) if (block.type === 'text') out += block.text;
    return out.trim() || previous;
  }
}

export function describeError(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) return 'ANTHROPIC_API_KEY rejected (401)';
  if (err instanceof Anthropic.PermissionDeniedError) return `access denied to model ${config.ai.model} (403)`;
  if (err instanceof Anthropic.NotFoundError) return `model not found: ${config.ai.model} (404)`;
  if (err instanceof Anthropic.RateLimitError) return 'rate limit reached (429)';
  if (err instanceof Anthropic.BadRequestError) return `request rejected (400): ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return `couldn’t connect to the API: ${err.message}`;
  if (err instanceof Anthropic.APIError) return `API error ${err.status ?? ''}: ${err.message}`;
  return (err as Error)?.message ?? String(err);
}

export function isAbort(err: unknown): boolean {
  return err instanceof Anthropic.APIUserAbortError || (err as Error)?.name === 'AbortError';
}
