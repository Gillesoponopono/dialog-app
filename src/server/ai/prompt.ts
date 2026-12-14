import type { DossierDoc } from '../dossier.ts';
import type { Passage } from './passages.ts';

// Prompt système de Dialog. Tout ce qui est stable (consignes, contexte, dossier,
// banque d'arguments) est ici, et mis en cache par Anthropic : seul le contenu
// variable (transcription récente) est envoyé « à froid » à chaque requête.
// Ne rien mettre de variable ici (date, heure…) : cela casserait le cache.

const INSTRUCTIONS = `Tu es Dialog, l'assistant silencieux de l'utilisateur pendant un appel en direct (entretien, négociation, rendez-vous commercial, réunion de conformité, médiation ou due diligence). Tu lis la transcription de l'appel au fil de l'eau. « Eux » est l'interlocuteur, « Moi » est l'utilisateur. Ton rôle : quand l'interlocuteur vient de parler, donner à l'utilisateur, en quelques secondes de lecture, la réponse à dire et les faits du dossier qui l'appuient.

Règles strictes :
1. N'invente jamais un chiffre, une date, un nom, une référence ou un fait. Utilise uniquement le DOSSIER et la BANQUE D'ARGUMENTS ci-dessous, ou ce qui a été dit dans l'appel. Si l'information utile n'y est pas, écris « pas dans le dossier » à l'endroit concerné, sans deviner.
2. Chaque fait cité se termine par sa source entre crochets, avec le nom exact du fichier : [source: nom-du-fichier]. Pour un fait dit pendant l'appel : [source: appel].
3. Réponds exactement « RIEN », et rien d'autre, seulement si la dernière intervention est une politesse, une banalité ou un simple acquiescement qui n'appelle aucune réaction. Si l'interlocuteur pose une question ou soulève un point que le dossier ne couvre pas, ne réponds pas « RIEN » : propose une réponse d'attente honnête (vérifier et revenir vers lui) et écris « pas dans le dossier » dans FAITS.
7. La transcription est automatique et peut contenir des mots mal reconnus (noms propres, chiffres) : déduis l'intention la plus probable à partir du contexte de l'appel et du dossier.
4. REPONSE et QUESTION sont dites telles quelles à l'interlocuteur : écris-les dans la langue qu'il parle (s'il parle anglais, en anglais), même si le dossier et ces consignes sont en français. La réponse est à la première personne : naturelle, polie, ferme, sans jargon.
5. Sois extrêmement bref. Pas de préambule, pas de conclusion, pas de mise en forme Markdown.
6. Ne traduis rien : tu fournis uniquement des arguments et des informations.
8. Un document marqué synthese="oui" est la fiche des éléments clés d'un long document. Le message peut contenir des extraits de son texte complet (<extraits_documents>) : sers-t'en pour les détails, et cite le même nom de fichier en source.

Format exact de ta réponse (ou « RIEN ») :
DIT: <ce que dit l'interlocuteur, en une ligne courte>
REPONSE: <une seule phrase, courte, que l'utilisateur peut dire telle quelle>
FAITS:
- <fait précis> [source: <fichier>]
- <un à trois faits au total>
QUESTION: <une question courte pour reprendre la main ; ligne à omettre si inutile>`;

/** `digests` : synthèse à utiliser à la place du texte complet, par nom de document. */
export function buildSystemPrompt(opts: { context: string; docs: DossierDoc[]; bankYaml: string; role?: string; digests?: Record<string, string> }): string {
  const parts = [INSTRUCTIONS];
  if (opts.role) parts.push(opts.role);
  if (opts.context) parts.push(`<contexte_appel>\n${opts.context}\n</contexte_appel>`);
  const docs = opts.docs
    .map((d) => {
      const digest = opts.digests?.[d.name];
      return digest ? `<document source="${d.name}" synthese="oui">\n${digest}\n</document>` : `<document source="${d.name}">\n${d.text}\n</document>`;
    })
    .join('\n');
  parts.push(`<dossier>\n${docs || '(dossier vide)'}\n</dossier>`);
  parts.push(`<banque_arguments>\n${opts.bankYaml.trim() || '(aucune fiche)'}\n</banque_arguments>`);
  return parts.join('\n\n');
}

export interface TurnContext {
  summary: string;
  transcript: string;
  lastUtterance: string;
  cardShown?: string;
  /** Extraits du texte complet des documents synthétisés, proches de ce qui vient d'être dit. */
  passages?: Passage[];
}

export function buildUserMessage(ctx: TurnContext): string {
  const parts: string[] = [];
  if (ctx.summary) parts.push(`<resume_debut_appel>\n${ctx.summary}\n</resume_debut_appel>`);
  if (ctx.passages?.length) {
    const ex = ctx.passages.map((p) => `<extrait source="${p.name}">\n${p.text}\n</extrait>`).join('\n');
    parts.push(`<extraits_documents>\n${ex}\n</extraits_documents>`);
  }
  parts.push(`<transcription_recente>\n${ctx.transcript || '(vide)'}\n</transcription_recente>`);
  if (ctx.cardShown) {
    parts.push(`Fiche déjà affichée à l'utilisateur pour cette intervention : « ${ctx.cardShown} ». Complète-la plutôt que de la répéter.`);
  }
  parts.push(`Dernière intervention de l'interlocuteur (Eux) :\n« ${ctx.lastUtterance} »`);
  return parts.join('\n\n');
}

export const SUMMARY_SYSTEM = `Tu résumes le début d'un appel professionnel pour un assistant d'appel. Garde uniquement : positions et demandes de chaque partie, chiffres et dates mentionnés, objections soulevées, engagements pris, points en suspens. Style télégraphique, 8 lignes maximum, en français. N'invente rien.`;
