import fs from 'node:fs';
import crypto from 'node:crypto';
import YAML from 'yaml';
import type { CardPayload, Fait } from '../../shared/protocol.ts';

// Banque de fiches préparées avant l'appel : prep/arguments.yaml
//
// - id: prix-trop-eleve
//   declencheurs:            # mots-clés et formulations types de l'objection
//     - "c'est trop cher"
//     - "hors budget"
//   reponse: "Ce que je dis, en 1 à 3 phrases."
//   faits:                   # chiffres, dates, références (texte, ou {texte, source})
//     - "Retour sur investissement en 14 mois"
//     - texte: "21 % d'économies d'énergie"
//       source: etude-roi.md
//   source: etude-roi.md     # document d'où viennent les faits

export interface Card extends CardPayload {
  declencheurs: string[];
}

export interface Bank {
  cards: Card[];
  hash: string;
  raw: string;
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

export function parseBank(raw: string): Bank {
  const data = YAML.parse(raw);
  const list: unknown[] = Array.isArray(data) ? data : Array.isArray(data?.fiches) ? data.fiches : [];
  const cards: Card[] = [];
  const seen = new Set<string>();
  list.forEach((item: any, i) => {
    if (!item || typeof item !== 'object') return;
    let id = asString(item.id) || `fiche-${i + 1}`;
    while (seen.has(id)) id += '-bis';
    seen.add(id);
    const declencheurs = (Array.isArray(item.declencheurs) ? item.declencheurs : [item.declencheurs])
      .map(asString)
      .filter(Boolean);
    const reponse = asString(item.reponse);
    if (!declencheurs.length || !reponse) {
      console.warn(`[fiches] « ${id} » ignorée : il faut au moins un déclencheur et une réponse.`);
      return;
    }
    const source = Array.isArray(item.source) ? item.source.map(asString).join(', ') : asString(item.source) || undefined;
    const faits: Fait[] = (Array.isArray(item.faits) ? item.faits : item.faits ? [item.faits] : [])
      .map((f: any): Fait | null => {
        if (typeof f === 'string') return { texte: f.trim() };
        if (f && typeof f === 'object') {
          const texte = asString(f.texte ?? f.fait ?? f.text);
          return texte ? { texte, source: asString(f.source) || undefined } : null;
        }
        return null;
      })
      .filter(Boolean) as Fait[];
    cards.push({ id, declencheurs, reponse, faits, source });
  });
  return { cards, raw, hash: crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16) };
}

export function loadBank(file: string): Bank {
  if (!fs.existsSync(file)) return { cards: [], hash: 'vide', raw: '' };
  return parseBank(fs.readFileSync(file, 'utf8'));
}
