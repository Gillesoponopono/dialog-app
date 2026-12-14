// Messages échangés entre le navigateur et le serveur local, sur un seul WebSocket.
//
// Audio : trames binaires = [1 octet canal][PCM 16 bits little-endian, 16 kHz, mono].
// Une trame = 80 ms (1280 échantillons), la taille recommandée par Deepgram pour Flux.
// Tout le reste : JSON.

import type { RoleChoice } from './roles.ts';

export type Speaker = 'moi' | 'eux';

export const SAMPLE_RATE = 16000;
export const FRAME_MS = 80;
export const FRAME_SAMPLES = (SAMPLE_RATE * FRAME_MS) / 1000; // 1280

export const CHANNEL_BYTE: Record<Speaker, number> = { moi: 0, eux: 1 };
export const SPEAKER_OF_BYTE: Speaker[] = ['moi', 'eux'];

export interface Fait {
  texte: string;
  source?: string;
}

export interface CardPayload {
  id: string;
  reponse: string;
  faits: Fait[];
  source?: string;
}

/** Latences mesurées pour une prise de parole de « Eux » (horloge murale, ms). */
export interface TurnLatency {
  turnId: string;
  text: string;
  /** Moment où l'interlocuteur a fini de parler (fin du dernier mot, mesurée sur l'audio). */
  speechEndAt?: number;
  /** Fin de tour reçue du moteur de transcription. */
  endOfTurnAt?: number;
  /** Fin de tour « probable » (EagerEndOfTurn), si le moteur la fournit. */
  eagerAt?: number;
  /** Fiche : moment où elle s'affiche dans le navigateur. */
  cardId?: string;
  cardShownAt?: number;
  cardSearchMs?: number;
  /** IA. */
  aiRequestAt?: number;
  aiFirstTokenAt?: number;
  aiShownAt?: number;
  aiStatus?: 'streaming' | 'done' | 'empty' | 'cancelled' | 'skipped' | 'error';
  aiSpeculative?: boolean;
  /** Ce qui a déclenché la requête affichée : silence local, fin probable (moteur), fin confirmée. */
  aiTrigger?: 'silence' | 'eager' | 'fin';
  /** Ce qui a rendu la suggestion visible : fin de tour confirmée, ou silence prolongé. */
  aiShownOn?: 'fin' | 'silence';
  /** Premier jeton de chaque requête parallèle (ms depuis l'envoi), null si abandonnée avant. */
  aiTtfts?: (number | null)[];
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface StatusPayload {
  listening: boolean;
  paused: boolean;
  stt: string;
  ai: string;
  aiReady: boolean;
  aiWarm: boolean;
  aiWarmInfo?: string;
  cards: number;
  semantic: boolean;
  dossierDocs: number;
  saveSession: boolean;
  warnings: string[];
  replays: string[];
  /** Thème de travail chargé (documents, contexte, fiches). */
  theme: ThemeStatus | null;
  /** Nom du thème en cours de chargement, sinon null. */
  themeLoading: string | null;
  /** Étape en cours du chargement (ex. « summarizing documents 3/15 »), sinon null. */
  themeStep: string | null;
  /** Génération de fiches en cours (une à la fois), sinon null. */
  cardJob: CardJobStatus | null;
  /** Nouvelle version publiée (copie installée depuis le dépôt public), sinon null. */
  update: UpdateInfo | null;
}

export interface UpdateInfo {
  /** Version installée et dernière version publiée (numéros croissants). */
  current: number;
  latest: number;
  /** Date de la dernière version (AAAA-MM-JJ). */
  date: string;
  /** Nouveautés des versions plus récentes que celle installée, la plus récente d'abord. */
  notes: string[];
  /** Page du dépôt public. */
  url: string;
}

export interface CardJobStatus {
  themeId: string;
  nom: string;
  /** Début (horloge murale, ms). */
  startedAt: number;
  /** Caractères déjà rédigés par le modèle (après sa réflexion). */
  chars: number;
}

export interface ThemeStatus {
  id: string;
  nom: string;
  builtin: boolean;
  docs: number;
  tokens: number;
  /** Une ligne par dossier connecté (Dropbox, Google Drive, dossier local). */
  report: string[];
  /** Notes du thème (contexte.md), affichées dans « Notes internes ». */
  contexte: string;
  /** Noms des documents lus. */
  documents: string[];
  /** Google Docs privés pas encore lus (ou modifiés depuis) : bouton « Get from Google ». */
  google: string[];
  /** Documents remplacés par leur synthèse dans le prompt (éléments clés). */
  summaries: string[];
  /** Rôle de l'utilisateur pour ce thème, avec son nom affiché. */
  role: RoleChoice & { label: string };
}

// ---------- Navigateur -> serveur ----------
export type ClientMsg =
  | { type: 'hello' }
  | {
      type: 'start';
      mode: 'live' | 'replay';
      channels: Speaker[];
      /** Nom de l'enregistrement rejoué (permet au moteur « mock » de charger son script). */
      replayName?: string;
      saveSession?: boolean;
    }
  | { type: 'stream-start'; speaker: Speaker; captureStartAt: number }
  | { type: 'stop' }
  | { type: 'pause'; paused: boolean }
  | { type: 'rendered'; ref: string; kind: 'card' | 'ai'; at: number }
  /** Rejeu côté serveur (utilisé par `npm run bench`, sans navigateur). */
  | { type: 'server-replay'; name: string; speed?: number; saveSession?: boolean };

// ---------- Serveur -> navigateur ----------
/** Consommation de l'appel en cours (depuis « Démarrer »), pour le panneau de latence. */
export interface UsagePayload {
  requests: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  claudeUsd: number;
  /** Secondes d'audio envoyées au service de transcription (tous flux confondus). */
  sttSeconds: number;
  sttUsd: number;
  /** Une partie des jetons générés est estimée (requêtes interrompues avant la fin). */
  estimated: boolean;
}

export type ServerMsg =
  | { type: 'status'; status: StatusPayload }
  | { type: 'transcript'; speaker: Speaker; turnId: string; text: string; final: boolean; at: number }
  | {
      type: 'card';
      ref: string;
      turnId: string;
      card: CardPayload;
      score: number;
      via: string;
      repeat: boolean;
      at: number;
    }
  | { type: 'ai-start'; ref: string; turnId: string; trigger: string; speculative: boolean }
  | { type: 'ai-delta'; ref: string; text: string }
  | { type: 'ai-end'; ref: string; status: 'done' | 'empty' | 'cancelled' | 'error'; error?: string }
  | { type: 'latency'; entry: TurnLatency }
  | { type: 'usage'; usage: UsagePayload }
  | { type: 'replay-done' }
  /** Appel enregistré (« Save » coché) : dossier et fichiers écrits. */
  | { type: 'saved'; dir: string; files: string[] }
  | { type: 'error'; message: string }
  | { type: 'info'; message: string };
