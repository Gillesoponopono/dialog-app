import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import YAML from 'yaml';
import { config } from './config.ts';
import { estimateTokens } from './dossier.ts';
import { themePaths, type LoadedTheme, type Theme } from './themes.ts';

// Brouillon de fiches (chemin rapide) rédigé par un modèle Claude puissant à partir des documents
// et du contexte d'un thème : objections ou questions probables, réponse, faits, sources.
// Utilisé par « npm run prep » et par le bouton « Générer les fiches » de l'interface.

export interface Fiche {
  id: string;
  declencheurs: string[];
  reponse: string;
  faits: { texte: string; source: string }[];
  source: string;
}

export interface GeneratedCards {
  fiches: Fiche[];
  yaml: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  usd: number;
  /** « fiche : source » pour chaque source qui n'est pas un document du thème. */
  unknownSources: string[];
  truncated: boolean;
}

const SCHEMA = {
  type: 'object',
  properties: {
    fiches: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'identifiant court en kebab-case, ex. prix-trop-eleve' },
          declencheurs: { type: 'array', items: { type: 'string' } },
          reponse: { type: 'string' },
          faits: {
            type: 'array',
            items: {
              type: 'object',
              properties: { texte: { type: 'string' }, source: { type: 'string' } },
              required: ['texte', 'source'],
              additionalProperties: false,
            },
          },
          source: { type: 'string' },
        },
        required: ['id', 'declencheurs', 'reponse', 'faits', 'source'],
        additionalProperties: false,
      },
    },
  },
  required: ['fiches'],
  additionalProperties: false,
} as const;

/** Sortie typique d'une génération (réflexion + fiches), pour l'estimation affichée avant de lancer. */
const TYPICAL_OUTPUT_TOKENS = 6_000; // mesuré : ~4 900 jetons de sortie pour 13 fiches (petit dossier)

export function dossierXml(loaded: Pick<LoadedTheme, 'docs'>): string {
  return loaded.docs.map((d) => `<document source="${d.name}">\n${d.text}\n</document>`).join('\n');
}

export function costUsd(inputTokens: number, outputTokens: number): number {
  const p = config.ai.prepPrices;
  return (inputTokens * p.input + outputTokens * p.output) / 1e6;
}

/** Coût probable d'une génération pour ce thème (le dossier est envoyé en entrée). */
export function estimateCost(loaded: Pick<LoadedTheme, 'docs' | 'context'>): number {
  return costUsd(estimateTokens(dossierXml(loaded) + loaded.context) + 1_000, TYPICAL_OUTPUT_TOKENS);
}

function buildPrompt(loaded: LoadedTheme): string {
  const context = loaded.context;
  return `Je prépare un appel important. Voici le contexte et le dossier.

${context ? `<contexte_appel>\n${context}\n</contexte_appel>\n\n` : ''}<dossier>
${dossierXml(loaded)}
</dossier>

Rédige un brouillon de banque d'arguments pour cet appel : les 10 à 15 objections, questions ou remarques que mon interlocuteur a le plus de chances de soulever, et pour chacune ce que je peux répondre.

Pour chaque fiche :
- id : identifiant court en kebab-case.
- declencheurs : 4 à 7 formulations que l'interlocuteur pourrait employer à l'oral : des phrases naturelles et parlées (« c'est trop cher pour nous ») et quelques mots-clés courts et distinctifs (« hors budget »). Varie le vocabulaire. Dans la langue de l'appel (ajoute l'anglais seulement si l'appel peut se tenir en anglais).
- reponse : 1 à 3 phrases à la première personne, que je peux dire telles quelles : naturelles, polies, fermes, chiffrées quand le dossier le permet. Ne dévoile pas mes marges de manœuvre internes.
- faits : 1 à 3 faits précis (chiffres, dates, références), chacun avec le nom exact du fichier source.
- source : le fichier principal.

Règle absolue : n'utilise que des informations présentes dans le dossier. N'invente aucun chiffre, aucune date, aucun nom. Si un sujet probable n'est pas couvert par le dossier, ne crée pas de fiche pour lui.`;
}

/** Demande les fiches au modèle de préparation. Lève une erreur au message lisible en cas d'échec. */
export async function generateCards(loaded: LoadedTheme, opts: { onProgress?: (chars: number) => void } = {}): Promise<GeneratedCards> {
  if (!config.ai.apiKey) throw new Error('ANTHROPIC_API_KEY missing from .env.');
  if (!loaded.docs.length) throw new Error('no documents read for this topic: check its folders.');
  const client = new Anthropic({ apiKey: config.ai.apiKey, authToken: null, baseURL: config.ai.baseURL });
  // Repli côté serveur si le modèle décline la requête (bêta « server-side fallback »).
  const stream = client.beta.messages.stream({
    model: config.ai.prepModel,
    max_tokens: 32000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    thinking: { type: 'adaptive' },
    output_config: { effort: 'high', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content: buildPrompt(loaded) }],
  });
  let chars = 0;
  stream.on('text', (delta) => {
    chars += delta.length;
    opts.onProgress?.(chars);
  });
  const message = await stream.finalMessage();
  if (message.stop_reason === 'refusal') throw new Error('the model declined the request.');
  const text = message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  let fiches: Fiche[];
  try {
    fiches = JSON.parse(text).fiches;
    if (!Array.isArray(fiches)) throw new Error();
  } catch {
    throw new Error(message.stop_reason === 'max_tokens' ? 'response truncated (too long), cards unusable.' : 'unreadable response from the model.');
  }

  const known = new Set(loaded.docs.map((d) => d.name));
  const unknownSources = fiches.flatMap((f) =>
    [f.source, ...f.faits.map((x) => x.source)].filter((s) => s && !known.has(s)).map((s) => `${f.id} : ${s}`),
  );
  const header = `# Brouillon généré par ${message.model} le ${new Date().toLocaleString('fr-FR')} pour le thème « ${loaded.theme.nom} ».
# RELISEZ ET CORRIGEZ CHAQUE FICHE avant l'appel : réponses, chiffres, sources.
`;
  const yaml = header + '\n' + YAML.stringify(fiches, { lineWidth: 0 }).replace(/^- id:/gm, '\n- id:');
  const u = message.usage;
  return {
    fiches,
    yaml,
    model: message.model,
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    usd: costUsd(u.input_tokens, u.output_tokens),
    unknownSources: [...new Set(unknownSources)],
    truncated: message.stop_reason === 'max_tokens',
  };
}

/**
 * Écrit les fiches du thème. `replace` : remplace arguments.yaml (l'ancien est gardé en
 * arguments.<date>.bak.yaml) ; sinon, si des fiches existent déjà, écrit arguments.draft.yaml.
 */
export function writeCards(theme: Theme, yaml: string, opts: { replace: boolean }): string {
  const p = themePaths(theme);
  if (fs.existsSync(p.cards) && !opts.replace) {
    const draft = path.join(theme.dir, 'arguments.draft.yaml');
    fs.writeFileSync(draft, yaml);
    return draft;
  }
  if (fs.existsSync(p.cards)) {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    fs.copyFileSync(p.cards, path.join(theme.dir, `arguments.${stamp}.bak.yaml`));
  }
  const tmp = `${p.cards}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, yaml);
  fs.renameSync(tmp, p.cards);
  return p.cards;
}

/** Retire une fiche du fichier du thème (les commentaires et les autres fiches sont conservés). */
export function removeCard(theme: Theme, cardId: string): boolean {
  const file = themePaths(theme).cards;
  if (!fs.existsSync(file)) return false;
  const doc = YAML.parseDocument(fs.readFileSync(file, 'utf8'));
  const root = doc.contents;
  const seq = YAML.isSeq(root) ? root : YAML.isMap(root) && YAML.isSeq(root.get('fiches')) ? (root.get('fiches') as YAML.YAMLSeq) : null;
  if (!seq) return false;
  const i = seq.items.findIndex((it) => YAML.isMap(it) && String(it.get('id') ?? '') === cardId);
  if (i < 0) return false;
  seq.items.splice(i, 1);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, doc.toString({ lineWidth: 0 }));
  fs.renameSync(tmp, file);
  return true;
}
