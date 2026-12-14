// Format de sortie imposé à Claude, lisible pendant le streaming :
//
//   DIT: <ce que dit l'interlocuteur, 1 ligne>
//   REPONSE: <1 à 2 phrases à dire telles quelles>
//   FAITS:
//   - <fait> [source: <fichier>]
//   QUESTION: <question pour reprendre la main>
//
// ou exactement « RIEN » quand il n'y a rien d'utile à dire.
// Un format ligne à ligne (plutôt que du JSON) s'affiche dès le premier mot :
// pas besoin d'attendre la fermeture d'un objet pour le parser.

export interface ParsedSuggestion {
  dit: string;
  reponse: string;
  faits: { texte: string; source?: string }[];
  question: string;
}

const LABELS: [RegExp, keyof ParsedSuggestion][] = [
  [/^\s*\**\s*DIT\s*\**\s*:\s*/i, 'dit'],
  [/^\s*\**\s*R[ÉE]PONSE\s*\**\s*:\s*/i, 'reponse'],
  [/^\s*\**\s*FAITS?\s*\**\s*:\s*/i, 'faits'],
  [/^\s*\**\s*QUESTION\s*\**\s*:\s*/i, 'question'],
];

export function parseSuggestion(raw: string): ParsedSuggestion {
  const out: ParsedSuggestion = { dit: '', reponse: '', faits: [], question: '' };
  let current: keyof ParsedSuggestion | null = null;
  for (const line of raw.split('\n')) {
    let matched = false;
    for (const [re, key] of LABELS) {
      if (re.test(line)) {
        current = key;
        const rest = line.replace(re, '').trim();
        if (key === 'faits') {
          if (rest && !/^[-–•*]?\s*$/.test(rest)) out.faits.push(splitSource(rest.replace(/^[-–•*]\s*/, '')));
        } else if (rest) {
          out[key] = rest;
        }
        matched = true;
        break;
      }
    }
    if (matched) continue;
    const text = line.trim();
    if (!text) continue;
    if (current === 'faits') {
      out.faits.push(splitSource(text.replace(/^[-–•*]\s*/, '')));
    } else if (current === 'dit' || current === 'reponse' || current === 'question') {
      out[current] = (out[current] + ' ' + text).trim();
    }
  }
  return out;
}

function splitSource(text: string): { texte: string; source?: string } {
  // Une ou plusieurs balises [source: …] (la dernière peut être incomplète pendant le streaming).
  const sources: string[] = [];
  const texte = text
    .replace(/\[\s*(?:source|src)\s*:\s*([^\]]*)(?:\]|$)/gi, (_m, s: string) => {
      if (s.trim()) sources.push(s.trim());
      return '';
    })
    .replace(/\s+/g, ' ')
    .trim();
  return sources.length ? { texte, source: sources.join(', ') } : { texte: text };
}

/**
 * Décide le plus tôt possible si la réponse est « RIEN » (ne rien afficher).
 * Renvoie 'empty', 'content', ou 'unknown' tant que les premiers caractères ne suffisent pas.
 */
export function classifyStart(raw: string): 'empty' | 'content' | 'unknown' {
  const t = raw.trimStart().replace(/^[*_`"«\s]+/, '');
  if (!t) return 'unknown';
  const upper = t.toUpperCase();
  if (upper.startsWith('RIEN')) return 'empty';
  if ('RIEN'.startsWith(upper)) return 'unknown';
  return 'content';
}
