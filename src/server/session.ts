import fs from 'node:fs';
import path from 'node:path';
import type WebSocket from 'ws';
import { config, PATHS, type SttEngine } from './config.ts';
import { now } from './time.ts';
import {
  FRAME_MS,
  FRAME_SAMPLES,
  SPEAKER_OF_BYTE,
  type ClientMsg,
  type ServerMsg,
  type Speaker,
  type StatusPayload,
  type CardJobStatus,
  type ThemeStatus,
  type TurnLatency,
  type UpdateInfo,
  type UsagePayload,
} from '../shared/protocol.ts';
import { classifyStart } from '../shared/suggestion-format.ts';
import { createTranscriber, engineLabel, sttProblem, type SttEvent, type Transcriber } from './stt/index.ts';
import { EnergyVad } from './stt/vad.ts';
import { TranscriptStore } from './transcript.ts';
import type { Passage, PassageIndex } from './ai/passages.ts';
import { tail as lastWords } from '../shared/text.ts';
import type { CardMatcher, Match } from './cards/search.ts';
import { normalize } from './cards/text.ts';
import { describeError, isAbort, type ClaudeEngine, type ClaudeUsage } from './ai/claude.ts';
import { readPcm16k } from './audio-file.ts';

// Une session = un onglet « Dialog » connecté. Elle orchestre :
//   audio → transcription (2 flux séparés : Moi / Eux)
//         → chemin rapide : recherche locale dans les fiches à chaque résultat intermédiaire d'Eux
//         → chemin IA : Claude à chaque fin de tour d'Eux (lancé en avance sur « fin de tour probable »,
//           affiché seulement quand la fin de tour est confirmée ; annulé si Eux reprend la parole)
//   et mesure les latences de bout en bout.

export interface Shared {
  matcher: CardMatcher | null;
  claude: ClaudeEngine | null;
  dossierDocs: number;
  /** Avertissements généraux (clés manquantes…). */
  warnings: string[];
  /** Avertissements du thème actif (documents illisibles, dossier volumineux…). */
  themeWarnings: string[];
  replays: () => string[];
  /** Termes rares du thème actif, envoyés au moteur de transcription. */
  keyterms: string[];
  theme: ThemeStatus | null;
  themeLoading: string | null;
  themeStep: string | null;
  /** Extraits du texte complet des documents synthétisés du thème actif. */
  passages: PassageIndex | null;
  cardJob: CardJobStatus | null;
  /** Nouvelle version publiée, sinon null (voir version.ts). */
  update: UpdateInfo | null;
  /** Appels en cours| null;
  /** Appels en cours (le thème ne change pas pendant un appel). */
  activeCalls: number;
  /** Appelé quand le dernier appel se termine. */
  onIdle?: () => void;
  /** Prévient les onglets connectés qu'un état partagé a changé (sans message : renvoyer l'état). */
  listeners: Set<(msg?: ServerMsg) => void>;
}

interface TurnState {
  id: string;
  speaker: Speaker;
  startedAt: number;
  text: string;
  /** Position audio (s) couverte par la dernière transcription intermédiaire. */
  audioEnd?: number;
  cardsShown: Set<string>;
  searching: boolean;
  pending: string | null;
}

interface AiReq {
  ref: string;
  turnId: string;
  basis: string;
  controller: AbortController;
  visible: boolean;
  speculative: boolean;
  buffer: string;
  sent: number;
  decision: 'unknown' | 'empty' | 'content';
  announced: boolean;
  finished: boolean;
  status?: 'done' | 'empty' | 'cancelled' | 'error';
  error?: string;
}

// Interventions qui n'appellent aucune suggestion : on n'interroge même pas Claude.
const TRIVIAL = new Set(
  [
    'oui', 'ok', 'okay', 'd accord', 'daccord', 'tres bien', 'bien', 'merci', 'merci beaucoup', 'bonjour',
    'bonsoir', 'au revoir', 'exactement', 'absolument', 'voila', 'hm', 'hmm', 'mmh', 'euh', 'ah', 'oh',
    'super', 'parfait', 'entendu', 'ca marche', 'je vois', 'tout a fait', 'bien sur', 'oui oui', 'allo',
    'yes', 'yeah', 'right', 'sure', 'thanks', 'thank you', 'hello', 'hi', 'great', 'perfect', 'got it', 'i see',
  ].map((s) => normalize(s)),
);

function isTrivial(text: string): boolean {
  const n = normalize(text);
  if (!n || TRIVIAL.has(n)) return true;
  return n.split(' ').length < 2 && !['non', 'no', 'pourquoi', 'why', 'combien'].includes(n);
}

function sameUtterance(a: string, b: string): boolean {
  return normalize(a) === normalize(b);
}

export class CallSession {
  private listening = false;
  private paused = false;
  private engine: SttEngine = config.stt.engine;
  private channels: Speaker[] = [];
  private replayName: string | undefined;
  private transcribers: Partial<Record<Speaker, Transcriber>> = {};
  private captureStart: Partial<Record<Speaker, number>> = {};
  private vads: Record<Speaker, EnergyVad> = { moi: new EnergyVad(), eux: new EnergyVad() };
  private current: Record<Speaker, TurnState | null> = { moi: null, eux: null };
  private turnSeq = 0;
  private refSeq = 0;
  private store = new TranscriptStore();
  private latencies = new Map<string, TurnLatency>();
  private refs = new Map<string, { turnId: string; kind: 'card' | 'ai' }>();
  private aiRefOfTurn = new Map<string, string>();
  private lastCardAt = new Map<string, number>();
  private ai: AiReq | null = null;
  private saveSession = false;
  private sessionDir: string | null = null;
  private replayTimer: NodeJS.Timeout | null = null;
  private keepAliveHeld = false;
  // Compteur de consommation de l'appel (jetons Claude, minutes de transcription).
  private usageBase: ClaudeUsage | null = null;
  private sttSeconds = 0;
  private usageTimer: NodeJS.Timeout | null = null;
  private lastUsageSent = '';

  private readonly onShared = (msg?: ServerMsg) => (msg ? this.send(msg) : this.sendStatus());

  constructor(
    private ws: WebSocket,
    private shared: Shared,
  ) {
    shared.listeners.add(this.onShared);
  }

  // ---------------------------------------------------------------- messages

  handle(data: Buffer, isBinary: boolean): void {
    if (isBinary) {
      const speaker = SPEAKER_OF_BYTE[data[0]];
      // Copie alignée (Int16) du PCM qui suit l'octet de canal.
      if (speaker) this.ingest(speaker, Buffer.from(data.subarray(1)));
      return;
    }
    let msg: ClientMsg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    switch (msg.type) {
      case 'hello':
        this.sendStatus();
        if (this.shared.claude && !this.shared.claude.warm) {
          this.shared.claude.prewarm().then(() => this.sendStatus()).catch((err) => this.warnAi(err));
        }
        break;
      case 'start':
        this.start(msg).catch((err) => this.send({ type: 'error', message: (err as Error).message }));
        break;
      case 'stream-start':
        this.captureStart[msg.speaker] = msg.captureStartAt;
        break;
      case 'stop':
        this.stop();
        break;
      case 'pause':
        this.setPaused(msg.paused);
        break;
      case 'rendered':
        this.onRendered(msg.ref, msg.kind, msg.at);
        break;
      case 'server-replay':
        this.serverReplay(msg.name, msg.saveSession).catch((err) => this.send({ type: 'error', message: (err as Error).message }));
        break;
    }
  }

  close(): void {
    this.stop();
    this.shared.listeners.delete(this.onShared);
  }

  private send(msg: ServerMsg): void {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  private status(): StatusPayload {
    const claude = this.shared.claude;
    const problem = sttProblem(this.engine);
    return {
      listening: this.listening,
      paused: this.paused,
      stt: engineLabel(this.engine),
      ai: claude ? `Claude ${claude.model}` : 'AI disabled',
      aiReady: !!claude,
      aiWarm: !!claude?.warm,
      aiWarmInfo: claude?.warmInfo,
      cards: this.shared.matcher?.size ?? 0,
      semantic: !!this.shared.matcher?.semanticReady,
      dossierDocs: this.shared.dossierDocs,
      saveSession: this.listening ? this.saveSession : config.saveSessions,
      warnings: [...this.shared.warnings, ...this.shared.themeWarnings, ...(problem ? [problem] : [])],
      replays: this.shared.replays(),
      theme: this.shared.theme,
      themeLoading: this.shared.themeLoading,
      themeStep: this.shared.themeStep,
      cardJob: this.shared.cardJob,
      update: this.shared.update,
    };
  }

  private sendStatus(): void {
    this.send({ type: 'status', status: this.status() });
  }

  /** Envoie le compteur de l'appel au navigateur (seulement s'il a changé). */
  private sendUsage(): void {
    if (!this.usageBase && !this.sttSeconds) return;
    const cur = this.shared.claude?.usage();
    const base = this.usageBase;
    const d = (k: keyof ClaudeUsage) => (cur && base ? cur[k] - base[k] : 0);
    const usage: UsagePayload = {
      requests: d('requests'),
      inputTokens: d('input'),
      cacheReadTokens: d('cacheRead'),
      cacheWriteTokens: d('cacheWrite'),
      outputTokens: d('output'),
      claudeUsd: d('usd'),
      sttSeconds: Math.round(this.sttSeconds),
      sttUsd: (this.sttSeconds / 60) * (config.stt.pricePerMinute[this.engine] ?? 0),
      estimated: d('estimated') > 0,
    };
    const key = JSON.stringify(usage);
    if (key === this.lastUsageSent) return;
    this.lastUsageSent = key;
    this.send({ type: 'usage', usage });
  }

  /**
   * Extraits du texte complet des documents synthétisés, proches de ce qui vient d'être dit
   * (dernière intervention + fin de la transcription). Local, quelques millisecondes.
   */
  private passagesFor(text: string, transcript: string): Passage[] {
    const index = this.shared.passages;
    if (!index || config.digests.passages <= 0) return [];
    return index.search(`${text}\n${lastWords(transcript, 30)}`, config.digests.passages);
  }

  private warnAi(err: unknown): void {
    this.send({ type: 'error', message: `AI: ${describeError(err)}` });
  }

  // ---------------------------------------------------------------- cycle de vie

  private async start(msg: Extract<ClientMsg, { type: 'start' }>): Promise<void> {
    if (this.listening) this.stop();
    this.engine = config.stt.engine;
    const problem = sttProblem(this.engine);
    if (problem && msg.mode === 'replay' && msg.replayName && fs.existsSync(path.join(PATHS.samples, `${msg.replayName}.script.json`))) {
      // Démo sans clé : on bascule sur le moteur simulé, en le disant.
      this.engine = 'mock';
      this.send({ type: 'info', message: `${problem} → using the simulated engine for this replay.` });
    } else if (problem) {
      this.send({ type: 'error', message: problem });
      this.sendStatus(); // le navigateur relâche micro et partage d'onglet
      return;
    }
    if (this.shared.themeLoading) {
      this.send({ type: 'error', message: `Topic “${this.shared.themeLoading}” is loading: try again in a moment.` });
      this.sendStatus();
      return;
    }
    this.listening = true;
    this.shared.activeCalls++;
    this.paused = false;
    this.channels = msg.channels;
    this.replayName = msg.replayName;
    this.saveSession = msg.saveSession ?? config.saveSessions;
    this.store = new TranscriptStore();
    this.latencies.clear();
    this.refs.clear();
    this.aiRefOfTurn.clear();
    this.lastCardAt.clear();
    this.current = { moi: null, eux: null };
    this.sessionDir = this.saveSession ? this.openSessionDir() : null;
    this.openTranscribers();

    const claude = this.shared.claude;
    this.usageBase = claude?.usage() ?? null;
    this.sttSeconds = 0;
    this.lastUsageSent = '';
    if (this.usageTimer) clearInterval(this.usageTimer);
    this.usageTimer = setInterval(() => this.sendUsage(), 3000);
    this.usageTimer.unref();
    if (claude) {
      claude.acquireKeepAlive();
      this.keepAliveHeld = true;
      // Réchauffe le cache dès le début de la session (si ce n'est pas déjà fait).
      claude.prewarm().then(() => this.sendStatus()).catch((err) => this.warnAi(err));
    }
    this.sendStatus();
  }

  private openTranscribers(): void {
    for (const speaker of this.channels) {
      if (speaker === 'moi' && !config.stt.transcribeMoi) continue;
      let t: Transcriber;
      try {
        t = createTranscriber(this.engine, speaker, this.replayName, this.shared.keyterms);
      } catch (err) {
        this.send({ type: 'error', message: (err as Error).message });
        continue;
      }
      t.onEvent((ev) => this.onStt(speaker, ev));
      this.transcribers[speaker] = t;
      this.vads[speaker] = new EnergyVad();
      this.captureStart[speaker] = undefined;
      t.start().catch((err) => this.send({ type: 'error', message: `Transcription (${speaker === 'moi' ? 'Me' : 'Them'}): ${(err as Error).message}` }));
    }
  }

  private closeTranscribers(): void {
    for (const t of Object.values(this.transcribers)) t?.close().catch(() => {});
    this.transcribers = {};
  }

  private stop(): void {
    if (this.replayTimer) clearTimeout(this.replayTimer);
    this.replayTimer = null;
    if (!this.listening) return;
    this.listening = false;
    this.shared.activeCalls = Math.max(0, this.shared.activeCalls - 1);
    this.paused = false;
    this.closeTranscribers();
    this.cancelAi('stopped');
    if (this.keepAliveHeld) {
      this.shared.claude?.releaseKeepAlive();
      this.keepAliveHeld = false;
    }
    this.writeSessionFiles();
    if (this.usageTimer) clearInterval(this.usageTimer);
    this.usageTimer = null;
    this.sendUsage();
    this.sendStatus();
    if (this.shared.activeCalls === 0) this.shared.onIdle?.();
  }

  private setPaused(paused: boolean): void {
    if (!this.listening || paused === this.paused) return;
    this.paused = paused;
    if (paused) {
      // Pause = plus d'audio envoyé, connexions de transcription fermées (rien n'est facturé).
      this.closeTranscribers();
      for (const sp of ['moi', 'eux'] as Speaker[]) this.current[sp] = null;
    } else {
      this.openTranscribers();
    }
    this.sendStatus();
  }

  // ---------------------------------------------------------------- audio

  private ingest(speaker: Speaker, pcm: Buffer): void {
    if (!this.listening || this.paused) return;
    if (this.captureStart[speaker] === undefined) this.captureStart[speaker] = now() - pcm.length / 32; // repli
    this.vads[speaker].push(pcm);
    const t = this.transcribers[speaker];
    if (t) {
      t.write(pcm);
      this.sttSeconds += pcm.length / 32_000; // PCM 16 bits, 16 kHz
    }
    if (speaker === 'eux') this.checkSilence();
  }

  /**
   * Silence local sur « Eux » (mesuré toutes les 80 ms, sans attendre le moteur de transcription) :
   *  - dès AI_EARLY_SILENCE_MS (250 ms) de silence, si la transcription couvre toute la parole,
   *    Claude est lancé en spéculatif sur ce texte ;
   *  - dès AI_SHOW_AFTER_SILENCE_MS (700 ms), la suggestion prête est affichée sans attendre la
   *    fin de tour confirmée (si l'interlocuteur reprend, elle est marquée « interrompue »).
   */
  private checkSilence(): void {
    const turn = this.current.eux;
    if (!turn?.text || !this.shared.claude || isTrivial(turn.text)) return;
    const vad = this.vads.eux;
    if (vad.speaking || vad.lastVoicedEnd <= 0) return;
    const silenceMs = (vad.position - vad.lastVoicedEnd) * 1000;
    const covered = turn.audioEnd !== undefined && turn.audioEnd >= vad.lastVoicedEnd - 0.1;
    const req = this.ai;
    const sameReq = !!req && req.turnId === turn.id && req.status !== 'cancelled' && sameUtterance(req.basis, turn.text);
    if (!sameReq && covered && config.ai.speculative && config.ai.earlySilenceMs > 0 && silenceMs >= config.ai.earlySilenceMs) {
      this.launchAi(turn, turn.text, true, 'silence');
      return;
    }
    if (sameReq && req && !req.visible && config.ai.showAfterSilenceMs > 0 && silenceMs >= config.ai.showAfterSilenceMs) {
      req.visible = true;
      this.lat(turn.id).aiShownOn = 'silence';
      if (req.finished) this.endVisible(req);
      else this.flushAi(req);
    }
  }

  /** Instant (horloge murale) où le locuteur a fini de parler : horodatage du dernier mot, sinon VAD. */
  private speechEnd(speaker: Speaker, lastWordEnd: number | undefined, at: number): number | undefined {
    const cs = this.captureStart[speaker];
    if (cs === undefined) return undefined;
    if (lastWordEnd !== undefined) {
      const wordEnd = cs + lastWordEnd * 1000;
      if (wordEnd <= at + 50 && wordEnd >= at - 6000) return wordEnd;
    }
    const vad = this.vads[speaker];
    const end = cs + (vad.speaking ? vad.lastSpeechEnd : vad.lastVoicedEnd) * 1000;
    return end > cs && end <= at ? end : undefined;
  }

  // ---------------------------------------------------------------- transcription

  private ensureTurn(speaker: Speaker): TurnState {
    let turn = this.current[speaker];
    if (!turn) {
      turn = {
        id: `${speaker}-${++this.turnSeq}`,
        speaker,
        startedAt: now(),
        text: '',
        cardsShown: new Set(),
        searching: false,
        pending: null,
      };
      this.current[speaker] = turn;
    }
    return turn;
  }

  private onStt(speaker: Speaker, ev: SttEvent): void {
    if (!this.listening) return;
    switch (ev.kind) {
      case 'partial': {
        const turn = this.ensureTurn(speaker);
        if (ev.audioEnd !== undefined) turn.audioEnd = ev.audioEnd;
        if (ev.text === turn.text) {
          if (speaker === 'eux') this.checkSilence();
          break;
        }
        turn.text = ev.text;
        this.send({ type: 'transcript', speaker, turnId: turn.id, text: ev.text, final: false, at: now() });
        if (speaker === 'eux') {
          // Eux reprend la parole : la suggestion en cours d'écriture pour l'intervention
          // précédente est annulée ; une nouvelle partira à la fin de cette phrase.
          if (this.ai && !this.ai.finished && this.ai.turnId !== turn.id && ev.text.split(/\s+/).length >= 2) {
            this.cancelAi('speaker resumed');
          }
          this.scheduleSearch(turn, ev.text);
          this.checkSilence();
        }
        break;
      }
      case 'eager': {
        if (speaker !== 'eux') break;
        const turn = this.ensureTurn(speaker);
        turn.text = ev.text;
        this.lat(turn.id).eagerAt = now();
        const req = this.ai;
        // Requête déjà partie sur le même texte (silence local) : on la garde.
        if (!(req && req.turnId === turn.id && req.status !== 'cancelled' && sameUtterance(req.basis, ev.text))) {
          this.launchAi(turn, ev.text, true, 'eager');
        }
        this.scheduleSearch(turn, ev.text);
        break;
      }
      case 'resumed': {
        const req = this.ai;
        if (speaker !== 'eux' || !req || req.turnId !== this.current.eux?.id) break;
        if (!req.visible) this.cancelAi('resumed', true);
        else if (!req.finished) this.cancelAi('speaker resumed');
        break;
      }
      case 'end':
        this.endTurn(speaker, ev.text, ev.lastWordEnd);
        break;
      case 'speech-start':
        break;
      case 'error':
        this.send({ type: 'error', message: ev.message });
        break;
      case 'info':
        console.log(`[stt] ${ev.message}`);
        break;
    }
  }

  private endTurn(speaker: Speaker, text: string, lastWordEnd?: number): void {
    const at = now();
    const turn = this.ensureTurn(speaker);
    turn.text = text;
    const speechEndAt = this.speechEnd(speaker, lastWordEnd, at);
    const seg = { speaker, text, startAt: turn.startedAt, endAt: speechEndAt ?? at };
    this.store.add(seg);
    this.current[speaker] = null;
    this.send({ type: 'transcript', speaker, turnId: turn.id, text, final: true, at });
    this.appendSession('transcription.md', `- **${speaker === 'eux' ? 'Eux' : 'Moi'}** ${text}\n`);

    if (speaker === 'eux') {
      const lat = this.lat(turn.id);
      lat.text = text;
      lat.speechEndAt = speechEndAt;
      lat.endOfTurnAt = at;
      this.confirmAi(turn, text);
      if (turn.cardsShown.size === 0) this.scheduleSearch(turn, text);
      this.pushLatency(turn.id);
    }
    this.store.maybeSummarize(this.shared.claude, at);
  }

  // ---------------------------------------------------------------- chemin rapide (fiches)

  private scheduleSearch(turn: TurnState, text: string): void {
    const matcher = this.shared.matcher;
    if (!matcher || !matcher.size) return;
    if (turn.searching) {
      turn.pending = text; // on ne garde que le texte le plus récent
      return;
    }
    turn.searching = true;
    matcher
      .search(text)
      .then((m) => {
        if (m) this.applyMatch(turn, m);
      })
      .catch((err) => console.warn('[fiches] recherche :', err))
      .finally(() => {
        turn.searching = false;
        const next = turn.pending;
        turn.pending = null;
        if (next && next !== text) this.scheduleSearch(turn, next);
      });
  }

  private applyMatch(turn: TurnState, m: Match): void {
    if (!this.listening || m.score < config.cards.threshold) return;
    if (turn.cardsShown.has(m.card.id) || turn.cardsShown.size >= config.cards.maxPerTurn) return;
    const at = now();
    const last = this.lastCardAt.get(m.card.id);
    const repeat = last !== undefined && at - last < config.cards.cooldownMs;
    turn.cardsShown.add(m.card.id);
    this.lastCardAt.set(m.card.id, at);
    const ref = `c${++this.refSeq}`;
    this.refs.set(ref, { turnId: turn.id, kind: 'card' });
    const lat = this.lat(turn.id);
    if (!lat.cardId) {
      lat.cardId = m.card.id;
      lat.cardSearchMs = Math.round(m.ms * 10) / 10;
    }
    const { id, reponse, faits, source } = m.card;
    this.send({
      type: 'card',
      ref,
      turnId: turn.id,
      card: { id, reponse, faits, source },
      score: Math.round(m.score * 100) / 100,
      via: m.via,
      repeat,
      at,
    });
    this.appendSession('suggestions.md', `\n### Fiche « ${id} » (score ${m.score.toFixed(2)})\n> ${turn.text}\n\n${reponse}\n`);
  }

  // ---------------------------------------------------------------- chemin IA

  private launchAi(turn: TurnState, text: string, speculative: boolean, trigger: 'silence' | 'eager' | 'fin'): void {
    const claude = this.shared.claude;
    if (!claude) return;
    const lat = this.lat(turn.id);
    if (isTrivial(text)) {
      if (this.ai?.turnId === turn.id) this.cancelAi('small talk', true);
      lat.aiStatus = 'skipped';
      return;
    }
    if (this.ai && !this.ai.finished) this.cancelAi('replaced', !this.ai.visible);

    const req: AiReq = {
      ref: `a${++this.refSeq}`,
      turnId: turn.id,
      basis: text,
      controller: new AbortController(),
      visible: !speculative,
      speculative,
      buffer: '',
      sent: 0,
      decision: 'unknown',
      announced: false,
      finished: false,
    };
    this.ai = req;
    this.aiRefOfTurn.set(turn.id, req.ref);
    Object.assign(lat, {
      aiRequestAt: now(),
      aiFirstTokenAt: undefined,
      aiShownAt: undefined,
      aiStatus: 'streaming',
      aiSpeculative: speculative,
      aiTrigger: trigger,
      aiShownOn: speculative ? undefined : 'fin',
    });

    let transcript = this.store.recentText(now());
    // Requête spéculative : l'intervention en cours n'est pas encore dans l'historique.
    if (speculative) transcript += `${transcript ? '\n' : ''}${this.store.line({ speaker: 'eux', text, startAt: turn.startedAt, endAt: now() })}`;

    claude
      .suggest(
        { summary: this.store.summary, transcript, lastUtterance: text, cardShown: lat.cardId, passages: this.passagesFor(text, transcript) },
        req.controller.signal,
        {
          onStartUsage: (u) => {
            if (this.ai !== req) return;
            lat.cacheReadTokens = u.cache_read_input_tokens ?? 0;
            lat.cacheWriteTokens = u.cache_creation_input_tokens ?? 0;
            lat.inputTokens = u.input_tokens;
          },
          onFirstToken: (at) => {
            if (this.ai === req) lat.aiFirstTokenAt = at;
          },
          onText: (delta) => this.onAiText(req, delta),
        },
      )
      .then((res) => {
        if (this.ai === req) {
          lat.outputTokens = res.usage.output_tokens;
          lat.aiTtfts = res.ttfts.map((t) => (t === null ? null : Math.round(t)));
        }
        this.sendUsage();
        if (res.stopReason === 'refusal') return this.finishAi(req, 'empty');
        this.finishAi(req, req.decision === 'content' ? 'done' : 'empty');
      })
      .catch((err) => {
        this.sendUsage();
        if (isAbort(err) || req.finished) return;
        this.finishAi(req, 'error', describeError(err));
      });
  }

  private onAiText(req: AiReq, delta: string): void {
    if (req.finished) return;
    req.buffer += delta;
    if (req.decision === 'unknown') {
      req.decision = classifyStart(req.buffer);
      if (req.decision === 'empty') {
        this.finishAi(req, 'empty');
        req.controller.abort(); // « RIEN » : inutile de laisser finir
        return;
      }
    }
    if (req.visible) this.flushAi(req);
  }

  private flushAi(req: AiReq): void {
    if (!req.visible || req.decision !== 'content') return;
    if (!req.announced) {
      req.announced = true;
      this.refs.set(req.ref, { turnId: req.turnId, kind: 'ai' });
      this.send({ type: 'ai-start', ref: req.ref, turnId: req.turnId, trigger: req.basis, speculative: req.speculative });
    }
    if (req.sent < req.buffer.length) {
      this.send({ type: 'ai-delta', ref: req.ref, text: req.buffer.slice(req.sent) });
      req.sent = req.buffer.length;
    }
  }

  private finishAi(req: AiReq, status: NonNullable<AiReq['status']>, error?: string): void {
    if (req.finished) return;
    req.finished = true;
    req.status = status;
    req.error = error;
    if (req.visible) this.endVisible(req);
  }

  /** Clôture côté navigateur d'une requête visible (terminée ou confirmée après coup). */
  private endVisible(req: AiReq): void {
    this.flushAi(req);
    const lat = this.lat(req.turnId);
    if (this.ai === req) lat.aiStatus = req.status === 'error' ? 'error' : req.status;
    if (req.announced) this.send({ type: 'ai-end', ref: req.ref, status: req.status ?? 'done', error: req.error });
    if (req.status === 'error') this.send({ type: 'error', message: `AI: ${req.error}` });
    if (req.status === 'done') this.appendSession('suggestions.md', `\n### IA\n> ${req.basis}\n\n${req.buffer.trim()}\n`);
    this.pushLatency(req.turnId);
  }

  /** Fin de tour confirmée : on montre la requête spéculative si elle portait sur le même texte, sinon on (re)lance. */
  private confirmAi(turn: TurnState, text: string): void {
    const req = this.ai;
    if (req && req.turnId === turn.id && req.status !== 'cancelled' && sameUtterance(req.basis, text)) {
      if (!req.visible) {
        req.visible = true;
        this.lat(turn.id).aiShownOn = 'fin';
        if (req.finished) this.endVisible(req);
        else this.flushAi(req);
      }
      return; // déjà visible (affichée sur silence prolongé) : rien à faire
    }
    this.launchAi(turn, text, false, 'fin');
  }

  private cancelAi(reason: string, silent = false): void {
    const req = this.ai;
    if (!req) return;
    this.ai = null;
    if (req.finished) return;
    req.finished = true;
    req.status = 'cancelled';
    req.controller.abort();
    if (req.visible && !silent) {
      this.lat(req.turnId).aiStatus = 'cancelled';
      if (req.announced) this.send({ type: 'ai-end', ref: req.ref, status: 'cancelled', error: reason });
      this.pushLatency(req.turnId);
    }
  }

  // ---------------------------------------------------------------- latences

  private lat(turnId: string): TurnLatency {
    let l = this.latencies.get(turnId);
    if (!l) {
      l = { turnId, text: '' };
      this.latencies.set(turnId, l);
    }
    return l;
  }

  private pushLatency(turnId: string): void {
    const entry = this.latencies.get(turnId);
    if (entry) this.send({ type: 'latency', entry });
  }

  private onRendered(ref: string, kind: 'card' | 'ai', at: number): void {
    const r = this.refs.get(ref);
    if (!r) return;
    const lat = this.lat(r.turnId);
    if (kind === 'card' && lat.cardShownAt === undefined) lat.cardShownAt = at;
    if (kind === 'ai' && lat.aiShownAt === undefined && this.aiRefOfTurn.get(r.turnId) === ref) lat.aiShownAt = at;
    this.pushLatency(r.turnId);
  }

  // ---------------------------------------------------------------- rejeu côté serveur (bench)

  private async serverReplay(name: string, saveSession?: boolean): Promise<void> {
    const euxFile = path.join(PATHS.samples, `${name}-eux.wav`);
    const moiFile = path.join(PATHS.samples, `${name}-moi.wav`);
    if (!fs.existsSync(euxFile)) throw new Error(`File not found: ${euxFile}`);
    const tracks: Partial<Record<Speaker, Buffer>> = { eux: readPcm16k(euxFile) };
    if (fs.existsSync(moiFile)) tracks.moi = readPcm16k(moiFile);
    await this.start({ type: 'start', mode: 'replay', channels: Object.keys(tracks) as Speaker[], replayName: name, saveSession });
    if (!this.listening) return;

    const chunk = FRAME_SAMPLES * 2;
    const tail = Buffer.alloc(2 * 16000 * 2); // 2 s de silence final pour laisser la fin de tour se déclencher
    for (const sp of Object.keys(tracks) as Speaker[]) tracks[sp] = Buffer.concat([tracks[sp]!, tail]);
    const total = Math.max(...Object.values(tracks).map((b) => b!.length));
    const t0 = now();
    for (const sp of Object.keys(tracks) as Speaker[]) this.captureStart[sp] = t0;
    let k = 0;
    const tick = () => {
      if (!this.listening) return;
      // Cadence temps réel : la trame k (80 ms) est livrée quand elle est « capturée ».
      while (now() >= t0 + (k + 1) * FRAME_MS && k * chunk < total) {
        for (const sp of Object.keys(tracks) as Speaker[]) {
          const buf = tracks[sp]!;
          const slice = k * chunk < buf.length ? buf.subarray(k * chunk, (k + 1) * chunk) : Buffer.alloc(chunk);
          this.ingest(sp, Buffer.from(slice));
        }
        k++;
      }
      if (k * chunk >= total) {
        this.replayTimer = setTimeout(() => {
          this.sendUsage();
          this.send({ type: 'replay-done' });
        }, 4000);
        return;
      }
      this.replayTimer = setTimeout(tick, Math.max(0, t0 + (k + 1) * FRAME_MS - now()));
    };
    tick();
  }

  // ---------------------------------------------------------------- sauvegarde (option)

  private openSessionDir(): string {
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const dir = path.join(PATHS.sessions, stamp);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private appendSession(file: string, text: string): void {
    if (!this.sessionDir) return;
    fs.appendFile(path.join(this.sessionDir, file), text, () => {});
  }

  private writeSessionFiles(): void {
    if (!this.sessionDir) return;
    const dir = this.sessionDir;
    this.sessionDir = null;
    fs.writeFileSync(path.join(dir, 'latences.json'), JSON.stringify([...this.latencies.values()], null, 2));
    if (this.store.summary) fs.writeFileSync(path.join(dir, 'resume.md'), this.store.summary + '\n');
    this.send({ type: 'saved', dir: path.resolve(dir), files: fs.readdirSync(dir).sort() });
  }
}
