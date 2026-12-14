import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from '../config.ts';
import type { Bank, Card } from './bank.ts';
import { cosine, type EmbedFn } from './embedder.ts';
import { normalize, tokens, tail } from './text.ts';

// Recherche instantanée dans la banque de fiches : 100 % locale, en mémoire.
//
// Score hybride :
//   - mots-clés : part des mots (pondérés par rareté) d'un déclencheur présents dans la
//     fin de la phrase en cours ; une formulation retrouvée telle quelle vaut 0,9 minimum ;
//   - sens : similarité cosinus entre la phrase et chaque déclencheur (plongements
//     pré-calculés pour les fiches ; seule la phrase est encodée en direct, 10-20 ms),
//     ramenée sur 0-1 (cosinus 0,40 → 0 ; 0,875 → 1).
//   score = max(mots-clés, sens) + 0,15 × min(mots-clés, sens)
//   Des mots-clés partiels que le sens contredit (sens < 0,15) sont minorés de 20 %.
// Calibrage sur le dossier d'exemple : les vraies reformulations ont un cosinus ≥ 0,70,
// les phrases hors sujet du même domaine ≤ 0,60. Seuil d'affichage par défaut : 0,55.

export interface Match {
  card: Card;
  score: number;
  keyword: number;
  semantic: number;
  via: string;
  trigger: string;
  ms: number;
}

interface IndexedTrigger {
  card: Card;
  text: string;
  norm: string;
  toks: string[];
  weight: number;
  vec?: number[];
}

const SEM_LOW = 0.4; // cosinus en dessous : aucun lien
const SEM_HIGH = 0.875; // cosinus au-dessus : même idée

export class CardMatcher {
  private triggers: IndexedTrigger[] = [];
  private idf = new Map<string, number>();
  semanticReady = false;

  constructor(
    private bank: Bank,
    private embed: EmbedFn | null,
    private modelName: string,
  ) {
    for (const card of bank.cards) {
      for (const text of card.declencheurs) {
        const toks = [...new Set(tokens(text))];
        this.triggers.push({ card, text, norm: normalize(text), toks, weight: 0 });
      }
    }
    const df = new Map<string, number>();
    for (const t of this.triggers) for (const tok of t.toks) df.set(tok, (df.get(tok) ?? 0) + 1);
    const n = this.triggers.length || 1;
    for (const [tok, d] of df) this.idf.set(tok, Math.log(1 + n / d));
    for (const t of this.triggers) t.weight = t.toks.reduce((s, tok) => s + (this.idf.get(tok) ?? 0), 0);
  }

  get size(): number {
    return this.bank.cards.length;
  }

  /** Charge ou calcule les plongements des déclencheurs (cache disque par empreinte de la banque). */
  async init(): Promise<void> {
    if (!this.embed || !this.triggers.length) return;
    const key = `${this.modelName}:${this.bank.hash}`;
    // Un fichier par banque : passer d'un thème à l'autre ne recalcule rien.
    const cacheFile = path.join(PATHS.cache, `embeddings-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 12)}.json`);
    let vectors: number[][] | null = null;
    try {
      const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (cached.key === key && cached.vectors?.length === this.triggers.length) vectors = cached.vectors;
    } catch {
      /* pas de cache */
    }
    if (!vectors) {
      vectors = await this.embed(this.triggers.map((t) => t.text));
      fs.mkdirSync(PATHS.cache, { recursive: true });
      const rounded = vectors.map((v) => v.map((x) => Math.round(x * 1e5) / 1e5));
      fs.writeFileSync(cacheFile, JSON.stringify({ key, model: this.modelName, vectors: rounded }));
    }
    this.triggers.forEach((t, i) => (t.vec = vectors![i]));
    // Premier encodage « à blanc » : le premier vrai appel est déjà rapide.
    await this.embed(['échauffement']);
    this.semanticReady = true;
  }

  keywordScores(text: string): Map<Card, { score: number; trigger: string }> {
    const q = tail(text, 30);
    const qNorm = ' ' + normalize(q) + ' ';
    const qToks = new Set(tokens(q));
    const best = new Map<Card, { score: number; trigger: string }>();
    for (const t of this.triggers) {
      let score = 0;
      if (t.norm && qNorm.includes(' ' + t.norm + ' ')) {
        score = 0.9 + 0.1 * Math.min(1, t.toks.length / 3);
      } else if (t.weight > 0) {
        let hit = 0;
        for (const tok of t.toks) if (qToks.has(tok)) hit += this.idf.get(tok) ?? 0;
        const coverage = hit / t.weight;
        score = coverage * (0.75 + 0.25 * Math.min(1, t.toks.length / 2));
      }
      const prev = best.get(t.card);
      if (!prev || score > prev.score) best.set(t.card, { score, trigger: t.text });
    }
    return best;
  }

  async search(text: string): Promise<Match | null> {
    const t0 = performance.now();
    if (!this.triggers.length || !text.trim()) return null;
    const kw = this.keywordScores(text);
    const sem = new Map<Card, { score: number; trigger: string }>();
    // Un début de phrase de 1-2 mots porteurs de sens donne un plongement peu fiable
    // (« Et il vous faudrait… ») : le sens ne compte qu'à partir de 3 mots significatifs.
    const content = new Set(tokens(tail(text, 30))).size;
    const semWeight = content < 3 ? 0 : content === 3 ? 0.8 : 1;
    const useSemantic = !!this.embed && this.semanticReady && semWeight > 0;
    if (useSemantic) {
      const [qv] = await this.embed!([tail(text, 30)]);
      for (const t of this.triggers) {
        if (!t.vec) continue;
        const c = cosine(qv, t.vec);
        const s = semWeight * Math.min(1, Math.max(0, (c - SEM_LOW) / (SEM_HIGH - SEM_LOW)));
        const prev = sem.get(t.card);
        if (!prev || s > prev.score) sem.set(t.card, { score: s, trigger: t.text });
      }
    }
    let best: Match | null = null;
    for (const card of this.bank.cards) {
      const k = kw.get(card) ?? { score: 0, trigger: '' };
      const s = sem.get(card) ?? { score: 0, trigger: '' };
      let score: number;
      if (useSemantic) {
        const kwScore = k.score < 0.9 && s.score < 0.15 ? k.score * 0.8 : k.score;
        score = Math.min(1, Math.max(kwScore, s.score) + 0.15 * Math.min(kwScore, s.score));
      } else {
        score = k.score >= 0.9 ? k.score : k.score * 0.85;
      }
      if (!best || score > best.score) {
        const via = k.score >= s.score ? (s.score > 0.3 ? 'keywords + meaning' : 'keywords') : k.score > 0.3 ? 'meaning + keywords' : 'meaning';
        best = { card, score, keyword: k.score, semantic: s.score, via, trigger: k.score >= s.score ? k.trigger : s.trigger, ms: 0 };
      }
    }
    if (best) best.ms = performance.now() - t0;
    return best;
  }
}
