import { tokens } from '../../shared/text.ts';
import type { DossierDoc } from '../dossier.ts';

// Extraits du texte complet des documents synthétisés. Le prompt système ne contient que leur
// synthèse ; à chaque requête, les quelques passages les plus proches de ce qui vient d'être dit
// sont ajoutés au message (hors cache, ~1 000 jetons), pour les détails absents de la synthèse.
// Recherche par mots-clés, locale et instantanée (quelques millisecondes pour un gros dossier).

export interface Passage {
  name: string;
  text: string;
}

interface Chunk extends Passage {
  toks: Set<string>;
}

const TARGET = 1000; // caractères par passage
const MAX = 1500;

/** Découpe en passages d'environ 1 000 caractères, en suivant les paragraphes. */
export function chunkText(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  const push = () => {
    if (cur.trim()) out.push(cur.trim());
    cur = '';
  };
  for (const para of text.split(/\n\s*\n|\n(?=[-•*] )/)) {
    let p = para.trim();
    while (p.length > MAX) {
      // Paragraphe très long : coupé à une fin de phrase, ou à un espace.
      let cut = p.lastIndexOf('. ', MAX);
      if (cut < TARGET / 2) cut = p.lastIndexOf(' ', MAX);
      if (cut < TARGET / 2) cut = MAX;
      if (cur) push();
      cur = p.slice(0, cut + 1);
      push();
      p = p.slice(cut + 1).trim();
    }
    if (cur && cur.length + p.length > TARGET) push();
    cur += (cur ? '\n' : '') + p;
  }
  push();
  return out;
}

export class PassageIndex {
  private chunks: Chunk[] = [];
  private idf = new Map<string, number>();

  constructor(docs: DossierDoc[]) {
    for (const d of docs) for (const text of chunkText(d.text)) this.chunks.push({ name: d.name, text, toks: new Set(tokens(text)) });
    const df = new Map<string, number>();
    for (const c of this.chunks) for (const t of c.toks) df.set(t, (df.get(t) ?? 0) + 1);
    const n = this.chunks.length || 1;
    for (const [t, d] of df) this.idf.set(t, Math.log(1 + n / d));
  }

  get size(): number {
    return this.chunks.length;
  }

  /**
   * Passages qui partagent le plus de mots rares avec la requête (au moins deux mots distincts).
   * `maxChars` : longueur totale maximale.
   */
  search(query: string, k = 3, maxChars = 4000): Passage[] {
    if (!this.chunks.length || k <= 0) return [];
    const q = [...new Set(tokens(query))].filter((t) => this.idf.has(t));
    if (q.length < 2) return [];
    const total = q.reduce((s, t) => s + this.idf.get(t)!, 0);
    const scored: { c: Chunk; score: number }[] = [];
    for (const c of this.chunks) {
      let hits = 0;
      let w = 0;
      for (const t of q) {
        if (c.toks.has(t)) {
          hits++;
          w += this.idf.get(t)!;
        }
      }
      if (hits >= 2) scored.push({ c, score: w / total });
    }
    scored.sort((a, b) => b.score - a.score);
    const out: Passage[] = [];
    let chars = 0;
    for (const { c, score } of scored) {
      if (out.length >= k || score < 0.2) break;
      if (chars + c.text.length > maxChars) continue;
      out.push({ name: c.name, text: c.text });
      chars += c.text.length;
    }
    return out;
  }
}
