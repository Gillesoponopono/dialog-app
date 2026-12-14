import { normalize, stem, tokens } from './text.ts';

// « Questions à poser » cochées automatiquement : quand l'utilisateur (« Moi ») dit une phrase qui
// reprend l'essentiel d'une question proposée, elle est marquée posée. Comparaison par mots
// significatifs (mots vides et mots interrogatifs retirés, racines légères), en français et en
// anglais : l'utilisateur reformule rarement mot pour mot, il suffit d'en reprendre la majorité.

const INTERROGATIVES = new Set(
  [
    'quel', 'quels', 'quelle', 'quelles', 'comment', 'combien', 'pourquoi', 'quand', 'est-ce', 'lequel', 'laquelle',
    'what', 'how', 'which', 'why', 'when', 'where', 'who', 'whom', 'whose', 'much', 'many', 'any',
  ].map((w) => stem(normalize(w))),
);

/** Mots significatifs d'une phrase (sans doublon, sans mots interrogatifs). */
export function keyWords(text: string): string[] {
  return [...new Set(tokens(text).filter((t) => !INTERROGATIVES.has(t)))];
}

/** Deux racines se valent si elles sont égales ou partagent leurs 5 premières lettres (« regardez » / « regarder »). */
function same(a: string, b: string): boolean {
  return a === b || (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5));
}

/**
 * La phrase dite reprend-elle la question ? Il faut retrouver tous les mots significatifs d'une
 * question courte (1 ou 2 mots), sinon au moins 60 % d'entre eux (et au moins 2).
 */
export function questionAsked(question: string, said: string): boolean {
  const q = keyWords(question);
  if (!q.length) return false;
  const s = keyWords(said);
  if (!s.length) return false;
  const hits = q.filter((w) => s.some((x) => same(w, x))).length;
  const need = q.length <= 2 ? q.length : Math.max(2, Math.ceil(q.length * 0.6));
  return hits >= need;
}
