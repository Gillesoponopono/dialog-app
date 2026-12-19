import crypto from 'node:crypto';
import { config } from './config.ts';
import { estimateTokens } from './dossier.ts';
import { buildSystemPrompt } from './ai/prompt.ts';
import { ClaudeEngine, describeError } from './ai/claude.ts';
import { CardMatcher } from './cards/search.ts';
import { loadEmbedder, modelCached, type EmbedFn } from './cards/embedder.ts';
import type { Shared } from './session.ts';
import { collectTheme, getTheme, linksCached, markUsed, ThemeError, writeRole, type LoadedTheme, type Theme } from './themes.ts';
import { fetchWithChrome, forgetPrivate, type ChromeFetchOpts } from './docs/google-shortcuts.ts';
import { makeDigests, missingDigests, needsDigest, type DigestRun, type Summarizer } from './ai/digests.ts';
import { PassageIndex } from './ai/passages.ts';
import { NOTES_HEAD_CHARS, splitLongNotes } from './notes.ts';
import type { ServerMsg } from '../shared/protocol.ts';
import { roleLabel, rolePrompt, type RoleChoice } from '../shared/roles.ts';

// Thème actif : quand on choisit un thème, ses documents, son contexte, ses fiches et ses termes
// remplacent ceux du thème précédent (prompt système de Claude, recherche de fiches, transcription).
//
// Un thème déjà connecté s'ouvre tout de suite depuis la dernière copie de ses dossiers, puis ses
// liens sont rafraîchis en arrière-plan ; s'ils ont changé, le thème est rechargé (après l'appel en
// cours s'il y en a un). Le changement de thème est refusé pendant un appel.

export interface ThemeSummary {
  id: string;
  nom: string;
  docs: number;
  tokens: number;
  cards: number;
  report: string[];
  issues: string[];
  /** Google Docs privés à récupérer (« Get from Google »). */
  google: number;
  /** Documents remplacés par leur synthèse ; synthèses rédigées pendant ce chargement et leur coût. */
  summarized: number;
  summarizedNow: number;
  summaryUsd: number;
}

/** Résultat d'un chargement fait en arrière-plan, affiché dans la page. */
export function loadedMessage(r: ThemeSummary): string {
  const docs = `${r.docs} document${r.docs === 1 ? '' : 's'}`;
  const issues = r.issues.length ? ` · ${r.issues.length} issue${r.issues.length === 1 ? '' : 's'}, see the warnings` : '';
  const google = r.google ? ` · ${r.google} private Google file${r.google === 1 ? '' : 's'}: click “Get from Google”` : '';
  const fresh = r.summarizedNow ? `, ${r.summarizedNow} summarized now for ~$${r.summaryUsd.toFixed(2)}` : '';
  const sums = r.summarized ? ` · ${r.summarized} long document${r.summarized === 1 ? '' : 's'} replaced by key points${fresh}` : '';
  return `Loaded “${r.nom}”: ${docs}, ~${r.tokens.toLocaleString('en-US')} tokens${sums}${issues}${google}.`;
}

interface Built {
  loaded: LoadedTheme;
  system: string;
  tokens: number;
  signature: string;
  warnings: string[];
  /** Extraits du texte complet des documents synthétisés (null : aucune synthèse). */
  passages: PassageIndex | null;
  /** Synthèses rédigées pendant ce chargement. */
  digestRun: DigestRun | null;
}

/** En attendant sa synthèse, un long document n'est envoyé qu'en partie (son début). */
const PENDING_HEAD_CHARS = 6_000;

const isUrl = (l: string) => /^https?:\/\//i.test(l);

function build(loaded: LoadedTheme, digestRun: DigestRun | null = null): Built {
  const { theme, bank, issues } = loaded;
  const digests = loaded.digests ?? {};
  // Synthèses pas encore prêtes (démarrage) : seulement le début des longs documents, pour ne pas
  // mettre en cache chez Anthropic un prompt énorme qui sera remplacé une minute plus tard.
  const docs = loaded.digestsPending
    ? loaded.docs.map((d) =>
        !digests[d.name] && needsDigest(d) ? { name: d.name, text: `${d.text.slice(0, PENDING_HEAD_CHARS)}\n[… début seulement : synthèse en cours]` } : d,
      )
    : loaded.docs;
  const system = buildSystemPrompt({ role: rolePrompt(loaded.role), context: loaded.context, docs, bankYaml: bank.raw, digests });
  const tokens = estimateTokens(system);
  const warnings: string[] = [];
  if (tokens > 90_000) {
    warnings.push(`Large document set (~${Math.round(tokens / 1000)}k tokens): above 100k tokens, Haiku 5.5 is billed 5× more.`);
  }
  for (const d of docs) {
    const t = estimateTokens(d.text);
    if (t > 25_000 && !digests[d.name] && !loaded.digestsPending) {
      warnings.push(`${d.name}: ~${Math.round(t / 1000)}k tokens, a large document (a summary of the key points would work better).`);
    }
  }
  for (const f of digestRun?.failed ?? []) warnings.push(`Key points not extracted (full text used): ${f}`);
  warnings.push(...issues.slice(0, 8));
  if (issues.length > 8) warnings.push(`… and ${issues.length - 8} more file(s) skipped (details: npm run dossier -- --theme ${theme.id}).`);
  if (!docs.length) warnings.push(`Topic “${theme.nom}”: no documents read. Check its folders (Topic button).`);
  if (!bank.cards.length && theme.builtin) warnings.push('No cards in prep/arguments.yaml: instant cards are off (run “npm run prep”).');
  const signature = crypto.createHash('sha1').update(system).update('\0').update(loaded.keyterms.join('\n')).digest('hex');
  const summarized = loaded.docs.filter((d) => digests[d.name]);
  const passages = summarized.length ? new PassageIndex(summarized) : null;
  return { loaded, system, tokens, signature, warnings, passages, digestRun };
}

function summary(b: Built): ThemeSummary {
  const { theme, docs, bank, report, issues } = b.loaded;
  return {
    id: theme.id,
    nom: theme.nom,
    docs: docs.length,
    tokens: b.tokens,
    cards: bank.cards.length,
    report,
    issues,
    google: b.loaded.google.length,
    summarized: Object.keys(b.loaded.digests ?? {}).length,
    summarizedNow: b.digestRun?.made ?? 0,
    summaryUsd: b.digestRun?.usd ?? 0,
  };
}

export class ThemeRuntime {
  /** Incrémenté à chaque activation : un chargement dépassé par un autre est ignoré. */
  private gen = 0;
  private current: Built | null = null;
  private pending: { built: Built; gen: number } | null = null;
  /** Thème dont les fichiers ont changé pendant un appel : à relire dès la fin de l'appel. */
  private reloadAfterCall: string | null = null;
  private embedPromise: Promise<EmbedFn | null> | null = null;
  /** Se résout quand la recherche par le sens du thème actif est prête (ou impossible). */
  semanticSettled: Promise<void> = Promise.resolve();

  constructor(
    private shared: Shared,
    private log: (s: string) => void,
    /** Rédacteur des synthèses (tests) ; par défaut Claude, si la clé est présente. */
    private summarizer?: Summarizer,
  ) {
    shared.onIdle = () => this.applyPending();
  }

  get activeId(): string | null {
    return this.current?.loaded.theme.id ?? null;
  }

  /**
   * Charge un thème et le rend actif. `refresh` : retélécharger ses liens maintenant (par défaut :
   * seulement s'ils n'ont jamais été téléchargés). `remember: false` : ne pas le retenir comme
   * dernier thème utilisé (banc de mesure).
   */
  async activate(id: string, opts: { refresh?: boolean; remember?: boolean; background?: boolean; digests?: 'wait' | 'later' } = {}): Promise<ThemeSummary> {
    if (this.shared.activeCalls > 0) throw new ThemeError('Stop the current call before switching topics.', 409);
    const theme = getTheme(id);
    if (!theme) throw new ThemeError('Topic not found.', 404);
    const gen = ++this.gen;
    const refresh = opts.refresh ?? !linksCached(theme.liens);
    this.pending = null;
    this.shared.themeLoading = theme.nom;
    this.shared.themeStep = null; // l'avancement d'un chargement précédent ne compte plus
    this.notify();
    try {
      const collected = this.prepare(await collectTheme(theme, { refresh, log: this.log }));
      // Synthèses des longs documents : rédigées maintenant (« Loading… summarizing 3/15 »), ou,
      // au démarrage du serveur, en arrière-plan (le sujet est utilisable tout de suite).
      const later = opts.digests === 'later' && this.digestsOn() && missingDigests(collected.docs).length > 0;
      const { loaded, run } = await this.addDigests(collected, gen, later);
      const built = build(later ? { ...loaded, digestsPending: true } : loaded, run);
      if (gen === this.gen) {
        if (this.shared.activeCalls > 0) this.pending = { built, gen };
        else this.apply(built);
        if (later) this.finishDigests(collected, gen);
        if (opts.remember !== false) markUsed(theme.id);
        if (!refresh && opts.background !== false && theme.liens.some(isUrl)) this.refreshInBackground(theme, gen);
      }
      return summary(built);
    } finally {
      if (gen === this.gen) {
        this.shared.themeLoading = null;
        if (this.finishingGen !== gen) this.shared.themeStep = null;
        this.notify();
      }
    }
  }

  private digestsOn(): boolean {
    return !!this.summarizer || (config.digests.enabled && config.ai.enabled && !!config.ai.apiKey);
  }

  /** Notes internes longues : traitées comme un long document (sans synthèses, elles restent entières). */
  private prepare(loaded: LoadedTheme): LoadedTheme {
    return this.digestsOn() ? splitLongNotes(loaded) : loaded;
  }

  /** Synthèses des longs documents (celles déjà faites, plus les manquantes sauf si `cachedOnly`). */
  private async addDigests(loaded: LoadedTheme, gen: number, cachedOnly = false): Promise<{ loaded: LoadedTheme; run: DigestRun | null }> {
    if (!this.digestsOn()) return { loaded, run: null };
    const run = await makeDigests(loaded.docs, {
      summarize: this.summarizer,
      cachedOnly,
      onProgress: (done, total) => {
        if (gen !== this.gen) return;
        this.shared.themeStep = done < total ? `summarizing ${done}/${total}` : null;
        this.notify();
      },
    });
    if (run.made) this.log(`[synthèses] « ${loaded.theme.nom} » : ${run.made} document(s) synthétisé(s), ~${run.usd.toFixed(3)} $.`);
    for (const f of run.failed) this.log(`[synthèses] échec : ${f}`);
    return { loaded: { ...loaded, digests: run.digests }, run };
  }

  /** Chargement dont les synthèses sont encore rédigées en arrière-plan (-1 : aucun). */
  private finishingGen = -1;
  /** Synthèses en cours d'écriture en arrière-plan : le rafraîchissement des liens les attend. */
  private digesting: Promise<void> = Promise.resolve();

  /** Démarrage : synthèses manquantes rédigées en arrière-plan, puis sujet reconstruit avec elles. */
  private finishDigests(collected: LoadedTheme, gen: number): void {
    this.finishingGen = gen;
    this.digesting = this.addDigests(collected, gen)
      .then(({ loaded, run }) => {
        if (gen !== this.gen) return;
        const built = build({ ...loaded, role: this.current?.loaded.role ?? loaded.role }, run);
        if (this.shared.activeCalls > 0) this.pending = { built, gen };
        else this.apply(built);
        this.broadcast({ type: 'info', message: loadedMessage(summary(built)) });
      })
      .catch((err) => this.log(`[synthèses] impossible : ${(err as Error).message}`))
      .finally(() => {
        if (this.finishingGen === gen) this.finishingGen = -1;
        if (gen === this.gen) {
          this.shared.themeStep = null;
          this.notify();
        }
      });
  }

  private broadcast(msg: ServerMsg): void {
    for (const l of this.shared.listeners) l(msg);
  }

  private refreshInBackground(theme: Theme, gen: number): void {
    collectTheme(theme, { refresh: true })
      // Après les synthèses du démarrage : sinon les mêmes documents seraient résumés deux fois.
      .then(async (collected) => {
        await this.digesting;
        return this.addDigests(this.prepare(collected), gen);
      })
      .then(({ loaded, run }) => {
        if (gen !== this.gen) return;
        const built = build(loaded, run);
        if (built.signature === this.current?.signature) {
          // Mêmes documents : seules les dates de copie changent.
          this.current = built;
          this.publish(built);
          return;
        }
        this.log(`[thème] « ${theme.nom} » : dossiers modifiés, ${loaded.docs.length} document(s) rechargé(s).`);
        if (this.shared.activeCalls > 0) this.pending = { built, gen };
        else this.apply(built);
      })
      .catch((err) => this.log(`[thème] rafraîchissement de « ${theme.nom} » impossible : ${(err as Error).message}`));
  }

  /**
   * Enregistre le rôle de l'utilisateur pour un thème. Si c'est le thème actif, son prompt est
   * reconstruit tout de suite, sans relire ses dossiers. Refusé pendant un appel (comme le thème).
   */
  /** Texte lu d'un document du thème actif (n : rang dans la liste affichée), pour l'afficher dans la page. */
  document(id: string, n: number): { name: string; text: string; digest?: string } | null {
    const cur = this.current;
    if (!cur || cur.loaded.theme.id !== id || !Number.isInteger(n) || n < 0) return null;
    const doc = cur.loaded.docs[n];
    return doc ? { name: doc.name, text: doc.text, digest: cur.loaded.digests?.[doc.name] } : null;
  }

  setRole(id: string, role: RoleChoice): void {
    if (this.shared.activeCalls > 0) throw new ThemeError('Stop the current call before changing your role.', 409);
    writeRole(id, role);
    const cur = this.current;
    if (cur && cur.loaded.theme.id === id) this.apply(build({ ...cur.loaded, role }));
  }

  private googleBusy = false;

  /**
   * « Get from Google » : télécharge avec Chrome (compte Google de l'utilisateur) les Google Docs privés
   * du sujet actif, puis relit le sujet. Attend les fichiers au plus 3 minutes.
   */
  async fetchGoogle(id: string, opts?: ChromeFetchOpts): Promise<{ got: string[]; missing: string[] }> {
    const cur = this.current;
    if (!cur || cur.loaded.theme.id !== id) throw new ThemeError('Select this topic first.', 409);
    if (this.shared.activeCalls > 0) throw new ThemeError('Stop the current call first: Chrome would open tabs during the call.', 409);
    const items = cur.loaded.google;
    if (!items.length) return { got: [], missing: [] };
    if (this.googleBusy) throw new ThemeError('Already waiting for the Google files: finish in Chrome first.', 409);
    this.googleBusy = true;
    try {
      forgetPrivate();
      const r = await fetchWithChrome(items, opts);
      if (r.got.length) await this.reload(id);
      return { got: r.got.map((g) => g.name), missing: r.missing.map((g) => g.name) };
    } finally {
      this.googleBusy = false;
    }
  }

  /** Relit un thème dont les fichiers ont changé (fiches générées ou retirées), s'il est actif. */
  async reload(id: string): Promise<void> {
    if (this.activeId !== id) return;
    if (this.shared.activeCalls > 0) {
      this.reloadAfterCall = id;
      return;
    }
    await this.activate(id, { refresh: false, remember: false, background: false });
  }

  private applyPending(): void {
    const p = this.pending;
    this.pending = null;
    if (p && p.gen === this.gen) this.apply(p.built);
    const r = this.reloadAfterCall;
    this.reloadAfterCall = null;
    if (r) this.reload(r).catch((err) => this.log(`[thème] rechargement impossible : ${(err as Error).message}`));
  }

  private apply(built: Built): void {
    const prev = this.current;
    this.current = built;
    const { loaded } = built;

    // Claude : même prompt système → on garde le moteur et son cache déjà chaud.
    if (config.ai.enabled && config.ai.apiKey && (!this.shared.claude || prev?.system !== built.system)) {
      const engine = new ClaudeEngine(built.system);
      this.shared.claude = engine;
      engine
        .prewarm()
        .then(() => this.notify())
        .catch((err) => this.log(`[ia] réchauffage du cache impossible : ${describeError(err)}`));
    }

    // Fiches : mots-clés tout de suite, recherche par le sens dès que les plongements sont prêts.
    if (!prev || prev.loaded.bank.hash !== loaded.bank.hash || !this.shared.matcher) {
      this.shared.matcher = new CardMatcher(loaded.bank, null, config.cards.embeddingModel);
      this.semanticSettled = this.initSemantic(built);
    }
    this.publish(built);
  }

  /** Met à jour ce que voient les sessions (bandeau, avertissements, termes de transcription). */
  private publish(built: Built): void {
    const { theme, docs, keyterms, report, context, role } = built.loaded;
    this.shared.keyterms = keyterms;
    this.shared.dossierDocs = docs.length;
    this.shared.themeWarnings = built.warnings;
    this.shared.passages = built.passages;
    this.shared.theme = {
      id: theme.id,
      nom: theme.nom,
      builtin: theme.builtin,
      docs: docs.length,
      tokens: built.tokens,
      report,
      contexte: context.slice(0, NOTES_HEAD_CHARS + 200), // avec le renvoi vers le document des notes
      documents: docs.slice(0, 300).map((d) => d.name),
      google: built.loaded.google.map((g) => g.name),
      summaries: Object.keys(built.loaded.digests ?? {}),
      role: { ...role, label: roleLabel(role) },
    };
    this.notify();
  }

  private loadEmbed(): Promise<EmbedFn | null> {
    this.embedPromise ??= (async () => {
      try {
        if (!modelCached(config.cards.embeddingModel)) this.log(`[fiches] Téléchargement unique du modèle d'embeddings ${config.cards.embeddingModel}…`);
        return await loadEmbedder(config.cards.embeddingModel, true);
      } catch (err) {
        const msg = `Semantic search unavailable (${(err as Error).message}): keywords only.`;
        this.shared.warnings.push(msg);
        this.log(`[fiches] ${msg}`);
        return null;
      }
    })();
    return this.embedPromise;
  }

  private async initSemantic(built: Built): Promise<void> {
    const bank = built.loaded.bank;
    if (!config.cards.semantic || !bank.cards.length) return;
    const embed = await this.loadEmbed();
    if (!embed) return;
    try {
      const m = new CardMatcher(bank, embed, config.cards.embeddingModel);
      await m.init();
      if (this.current?.loaded.bank.hash !== bank.hash) return; // thème changé entre-temps
      this.shared.matcher = m;
      this.log(`[fiches] Recherche par le sens prête (${m.size} fiches).`);
      this.notify();
    } catch (err) {
      this.log(`[fiches] Recherche par le sens indisponible pour ce thème : ${(err as Error).message}`);
    }
  }

  private notify(): void {
    for (const l of this.shared.listeners) l();
  }
}
