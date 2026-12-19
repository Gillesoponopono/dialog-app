import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { config, PATHS } from '../config.ts';
import { estimateTokens, type DossierDoc } from '../dossier.ts';

// Synthèses des gros documents d'un sujet. Un document de plus de DIGEST_MIN_TOKENS jetons est lu
// une fois par Claude, qui en extrait les éléments clés (chiffres, dates, parties, engagements,
// clauses, risques). La synthèse est gardée dans prep/.cache/syntheses/, repérée par le texte du
// document : elle n'est refaite que si le document change. Le prompt des suggestions contient la
// synthèse à la place du texte complet ; les détails viennent des extraits (passages.ts).
//
// Les synthèses des documents ne dépendent pas des notes du sujet : modifier les notes ne les refait
// pas. Des notes très longues sont elles-mêmes un document à synthétiser (voir notes.ts).

const DIGEST_VERSION = 1;

export const DIGEST_SYSTEM = `Tu prépares la fiche des éléments clés d'un document pour un assistant d'appel en direct : pendant une conversation professionnelle (négociation, due diligence, rendez-vous commercial, entretien), l'assistant s'appuiera sur cette fiche pour répondre vite et juste.

Extrais uniquement les éléments clés :
- chiffres : montants, prix, chiffre d'affaires, résultats, effectifs, pourcentages, quantités, avec leur unité, leur devise et leur période ;
- dates et échéances ;
- parties, sociétés et personnes, avec leur rôle ;
- engagements, obligations, conditions, garanties ;
- clauses importantes : objet, durée, prix et paiement, résiliation, exclusivité, pénalités, propriété intellectuelle, confidentialité, droit applicable ;
- risques, réserves, litiges, points en suspens.

Règles :
- Recopie les chiffres, noms et références exactement, sans arrondir ni convertir.
- N'invente rien et n'interprète pas : seulement ce que dit le document.
- Une ligne par élément, qui commence par « - ». Regroupe sous de courts intertitres si le document a plusieurs parties (par exemple un intertitre par exercice comptable).
- Garde la langue du document.
- 60 lignes au maximum, moins si le document est court. Pas d'introduction ni de conclusion.`;

export interface Digest {
  text: string;
  usd: number;
}

/** Rédige la synthèse d'un document (Claude ; remplaçable dans les tests). */
export type Summarizer = (doc: DossierDoc) => Promise<Digest>;

export const digestModel = () => config.digests.model || config.ai.model;

export const needsDigest = (doc: DossierDoc, minTokens = config.digests.minTokens) => estimateTokens(doc.text) >= minTokens;

export const digestCacheDir = () => path.join(PATHS.cache, 'syntheses');

const keyOf = (doc: DossierDoc, model: string) =>
  crypto.createHash('sha1').update(`${DIGEST_VERSION}\0${model}\0${doc.text}`).digest('hex').slice(0, 24);

export interface DigestRun {
  /** Synthèse par nom de document. */
  digests: Record<string, string>;
  made: number;
  reused: number;
  usd: number;
  /** « nom : raison » des synthèses impossibles (le texte complet est gardé). */
  failed: string[];
}

export interface DigestOpts {
  summarize?: Summarizer;
  dir?: string;
  model?: string;
  minTokens?: number;
  concurrency?: number;
  /** Seulement les synthèses déjà faites (aucune requête). */
  cachedOnly?: boolean;
  onProgress?: (done: number, total: number) => void;
}

/** Documents à synthétiser qui n'ont pas encore de synthèse en cache. */
export function missingDigests(docs: DossierDoc[], opts: Pick<DigestOpts, 'dir' | 'model' | 'minTokens'> = {}): DossierDoc[] {
  const dir = opts.dir ?? digestCacheDir();
  const model = opts.model ?? digestModel();
  return docs.filter((d) => needsDigest(d, opts.minTokens) && !fs.existsSync(path.join(dir, `${keyOf(d, model)}.md`)));
}

export async function makeDigests(docs: DossierDoc[], opts: DigestOpts = {}): Promise<DigestRun> {
  const dir = opts.dir ?? digestCacheDir();
  const model = opts.model ?? digestModel();
  const run: DigestRun = { digests: {}, made: 0, reused: 0, usd: 0, failed: [] };
  const todo: { doc: DossierDoc; file: string }[] = [];
  for (const doc of docs.filter((d) => needsDigest(d, opts.minTokens))) {
    const file = path.join(dir, `${keyOf(doc, model)}.md`);
    try {
      run.digests[doc.name] = fs.readFileSync(file, 'utf8');
      run.reused++;
    } catch {
      todo.push({ doc, file });
    }
  }
  if (opts.cachedOnly || !todo.length) return run;
  const summarize = opts.summarize ?? claudeSummarizer(model);
  let done = 0;
  opts.onProgress?.(0, todo.length);
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const { doc, file } = todo[next++];
      try {
        const d = await summarize(doc);
        const text = d.text.trim();
        if (!text) throw new Error('empty summary');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file, text);
        run.digests[doc.name] = text;
        run.made++;
        run.usd += d.usd;
      } catch (err) {
        run.failed.push(`${doc.name}: ${(err as Error).message}`);
      }
      opts.onProgress?.(++done, todo.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 3, todo.length) }, worker));
  return run;
}

/** Coût d'une requête de synthèse, avec les tarifs réglés dans Dialog. */
function costOf(model: string, u: Anthropic.Usage): number {
  const input = u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  if (model === config.ai.model) {
    const p = config.ai.prices;
    const mult = input > 100_000 ? 5 : 1; // même règle que le compteur de l'appel
    return (mult * (input * p.input + u.output_tokens * p.output)) / 1e6;
  }
  const p = config.ai.prepPrices;
  return (input * p.input + u.output_tokens * p.output) / 1e6;
}

/** Jetons estimés au plus par requête de synthèse : un très long document est lu en plusieurs parties. */
const PART_TOKENS = 90_000;

/** Découpe un texte trop long en parties d'au plus `maxTokens` jetons estimés, aux paragraphes. */
export function splitForDigest(text: string, maxTokens = PART_TOKENS): string[] {
  const total = estimateTokens(text);
  if (total <= maxTokens) return [text];
  const n = Math.ceil(total / maxTokens);
  const size = Math.ceil(text.length / n);
  const parts: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const para = text.lastIndexOf('\n', end);
      if (para > start + size / 2) end = para;
    }
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}

export function claudeSummarizer(model = digestModel()): Summarizer {
  const client = new Anthropic({ apiKey: config.ai.apiKey, authToken: null, baseURL: config.ai.baseURL, maxRetries: 2, timeout: 10 * 60_000 });
  const one = async (name: string, text: string, part: string): Promise<Digest> => {
    // En flux : un très gros document peut prendre plus d'une minute.
    const stream = client.messages.stream({
      model,
      max_tokens: config.digests.maxTokens,
      thinking: { type: 'disabled' },
      output_config: { effort: 'medium' },
      system: DIGEST_SYSTEM,
      messages: [
        {
          role: 'user',
          content: `<document source="${name}"${part}>\n${text}\n</document>\n\nDonne la fiche des éléments clés de ce document${part ? ' (de cette partie seulement, 40 lignes au maximum)' : ''}.`,
        },
      ],
    });
    const message = await stream.finalMessage();
    if (message.stop_reason === 'refusal') throw new Error('the model declined the request');
    let out = '';
    for (const block of message.content) if (block.type === 'text') out += block.text;
    if (message.stop_reason === 'max_tokens') out += '\n- […]';
    return { text: out, usd: costOf(model, message.usage) };
  };
  return async (doc) => {
    const parts = splitForDigest(doc.text);
    if (parts.length === 1) return one(doc.name, doc.text, '');
    const out = await Promise.all(parts.map((p, i) => one(doc.name, p, ` partie="${i + 1}/${parts.length}"`)));
    return {
      text: out.map((d, i) => `Partie ${i + 1}/${parts.length}\n${d.text.trim()}`).join('\n\n'),
      usd: out.reduce((s, d) => s + d.usd, 0),
    };
  };
}
