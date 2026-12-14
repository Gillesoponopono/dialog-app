import fs from 'node:fs';
import path from 'node:path';

/**
 * Charge `.env`. Les identifiants (ANTHROPIC_*, DEEPGRAM_*) du `.env` écrasent ceux du shell :
 * si le serveur est lancé depuis un terminal où traînent d'autres ANTHROPIC_* (par exemple ceux
 * d'un outil de développement), ce sont les clés du projet qui doivent gagner. Pour les autres
 * réglages, une variable déjà définie (ex. `STT_ENGINE=mock npm run dev`) garde la priorité.
 */
function loadDotEnv(file = '.env'): void {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let value = m[2];
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '');
    const credential = /^(ANTHROPIC_|DEEPGRAM_)/.test(m[1]);
    if (credential || process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

loadDotEnv();
const env = process.env;

function num(name: string, fallback: number): number {
  const v = env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function bool(name: string, fallback: boolean): boolean {
  const v = env[name];
  if (v === undefined || v === '') return fallback;
  return /^(1|true|yes|oui|on)$/i.test(v);
}
function list(name: string, fallback: string[]): string[] {
  const v = env[name];
  if (v === undefined) return fallback;
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

export type SttEngine = 'flux' | 'nova' | 'whisper' | 'mock';

export const ROOT = process.cwd();
export const PATHS = {
  public: path.join(ROOT, 'public'),
  build: path.join(ROOT, 'public', 'build'),
  samples: path.join(ROOT, 'samples'),
  prep: path.join(ROOT, 'prep'),
  dossier: path.join(ROOT, 'prep', 'dossier'),
  cards: path.join(ROOT, 'prep', 'arguments.yaml'),
  context: path.join(ROOT, 'prep', 'contexte.md'),
  keyterms: path.join(ROOT, 'prep', 'termes.txt'),
  links: path.join(ROOT, 'prep', 'liens.txt'),
  themes: path.join(ROOT, 'themes'),
  cache: path.join(ROOT, 'prep', '.cache'),
  sessions: path.join(ROOT, 'sessions'),
  models: path.join(ROOT, 'models'),
};

export const config = {
  port: num('PORT', 3000),
  host: env.HOST || '127.0.0.1',
  openBrowser: bool('OPEN_BROWSER', true),
  saveSessions: bool('SAVE_SESSIONS', false),
  /** Copie publiée : vérifier au démarrage (puis toutes les 6 h) si une nouvelle version existe. */
  updateCheck: bool('UPDATE_CHECK', true),

  stt: {
    engine: (env.STT_ENGINE || 'flux') as SttEngine,
    transcribeMoi: bool('TRANSCRIBE_MOI', true),
    deepgramKey: env.DEEPGRAM_API_KEY || '',
    deepgramHost: env.DEEPGRAM_HOST || 'api.deepgram.com',
    // Flux : modèle conversationnel avec détection de fin de tour intégrée.
    fluxModel: env.DEEPGRAM_FLUX_MODEL || 'flux-general-multi',
    languageHints: list('LANGUAGE_HINTS', ['fr', 'en']),
    eotThreshold: num('FLUX_EOT_THRESHOLD', 0.7),
    // Seuil « fin de tour probable » : permet de lancer Claude en avance (spéculation).
    // 0,3 = minimum autorisé : mesuré ~200 ms plus tôt que 0,5 sur la démo.
    eagerEotThreshold: num('FLUX_EAGER_EOT_THRESHOLD', 0.3),
    eotTimeoutMs: num('FLUX_EOT_TIMEOUT_MS', 3000),
    // Nova-3 (alternative) : fin de phrase par silence.
    novaModel: env.DEEPGRAM_NOVA_MODEL || 'nova-3',
    novaLanguage: env.DEEPGRAM_NOVA_LANGUAGE || 'multi',
    endpointingMs: num('NOVA_ENDPOINTING_MS', 300),
    utteranceEndMs: num('NOVA_UTTERANCE_END_MS', 1000),
    // Tarif de transcription en $ par minute d'audio et par flux (Deepgram, 13/11/2026).
    pricePerMinute: {
      flux: num('DEEPGRAM_PRICE_FLUX', 0.0078),
      nova: num('DEEPGRAM_PRICE_NOVA', 0.0058),
      whisper: 0,
      mock: 0,
    } as Record<SttEngine, number>,
    whisper: {
      serverUrl: env.WHISPER_SERVER_URL || '',
      bin: env.WHISPER_SERVER_BIN || 'whisper-server',
      model: env.WHISPER_MODEL || path.join(PATHS.models, 'ggml-large-v3-turbo-q5_0.bin'),
      port: num('WHISPER_PORT', 8178),
      language: env.WHISPER_LANGUAGE || 'auto',
      threads: num('WHISPER_THREADS', 6),
      eagerMs: num('WHISPER_EAGER_MS', 250),
      eotMs: num('WHISPER_EOT_MS', 550),
      partialEveryMs: num('WHISPER_PARTIAL_MS', 900),
    },
    mock: {
      // Le moteur simulé rejoue le script d'un enregistrement de démo.
      // 260 ms = délai de fin de tour annoncé par Deepgram pour Flux.
      eotDelayMs: num('MOCK_EOT_MS', 260),
      eagerDelayMs: num('MOCK_EAGER_MS', 150),
      updateEveryMs: num('MOCK_UPDATE_MS', 240),
    },
  },

  ai: {
    apiKey: env.ANTHROPIC_API_KEY || '',
    // Pas de lecture implicite d'ANTHROPIC_BASE_URL : voir loadDotEnv.
    baseURL: env.DIALOG_ANTHROPIC_BASE_URL || env.COPILOTE_ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
    enabled: bool('AI_ENABLED', true),
    model: env.AI_MODEL || 'claude-haiku-5-5',
    // Latence d'abord : pas de réflexion, effort bas, sortie courte.
    thinking: (env.AI_THINKING || 'off') as 'off' | 'adaptive',
    effort: (env.AI_EFFORT || 'low') as 'low' | 'medium' | 'high',
    maxTokens: num('AI_MAX_TOKENS', 400),
    windowSeconds: num('AI_WINDOW_SECONDS', 150),
    speculative: bool('AI_SPECULATIVE', true),
    // Lancer Claude dès N ms de silence local, si la transcription couvre toute la parole
    // (sans attendre la « fin de tour probable » du moteur). 0 = désactivé.
    earlySilenceMs: num('AI_EARLY_SILENCE_MS', 250),
    // Afficher la suggestion dès N ms de silence, sans attendre la fin de tour confirmée. 0 = attendre.
    showAfterSilenceMs: num('AI_SHOW_AFTER_SILENCE_MS', 700),
    // Requêtes identiques envoyées en parallèle ; la plus rapide gagne (réduit la traîne de latence).
    // Mesuré : les deux requêtes ont presque le même temps de réponse, aucun gain → 1 par défaut.
    hedge: num('AI_HEDGE', 1),
    keepAliveMs: num('AI_KEEPALIVE_MS', 240_000),
    // Tarifs Claude Haiku 5.5 en $ par million de jetons (consultés le 13/11/2026), pour le
    // compteur du panneau de latence. Au-delà de 100 000 jetons de prompt, tout est facturé ×5.
    prices: {
      input: num('AI_PRICE_INPUT', 0.1),
      cacheRead: num('AI_PRICE_CACHE_READ', 0.01),
      cacheWrite: num('AI_PRICE_CACHE_WRITE', 0.125),
      output: num('AI_PRICE_OUTPUT', 0.5),
    },
    summaryEveryChars: num('AI_SUMMARY_EVERY_CHARS', 600),
    prepModel: env.PREP_MODEL || 'claude-opus-5-5',
    // Tarif du modèle de préparation (Claude Opus 5.5 : 4 $ en entrée, 20 $ en sortie par million de jetons),
    // pour l'estimation affichée avant de générer des fiches.
    prepPrices: { input: num('PREP_PRICE_INPUT', 4), output: num('PREP_PRICE_OUTPUT', 20) },
  },

  // Synthèses des gros documents : rédigées une fois par Claude, gardées dans prep/.cache/syntheses/,
  // et envoyées à la place du texte complet (le prompt passe de centaines de milliers de jetons à
  // quelques dizaines de milliers). Des extraits du texte complet sont ajoutés à chaque requête.
  digests: {
    enabled: bool('DIGESTS', true),
    /** Taille (jetons estimés) à partir de laquelle un document est remplacé par sa synthèse. */
    minTokens: num('DIGEST_MIN_TOKENS', 8000),
    /** Modèle des synthèses ; vide = celui des suggestions (Haiku). */
    model: env.DIGEST_MODEL || '',
    maxTokens: num('DIGEST_MAX_TOKENS', 3000),
    /** Extraits du texte complet ajoutés à chaque requête (0 = aucun). */
    passages: num('DIGEST_PASSAGES', 3),
  },

  cards: {
    threshold: num('CARD_THRESHOLD', 0.55),
    cooldownMs: num('CARD_COOLDOWN_MS', 45_000),
    maxPerTurn: num('CARD_MAX_PER_TURN', 2),
    semantic: bool('CARD_SEMANTIC', true),
    embeddingModel: env.EMBEDDING_MODEL || 'Xenova/paraphrase-multilingual-MiniLM-L12-v2',
  },
};

export type Config = typeof config;
