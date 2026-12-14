// Rôle de l'utilisateur dans l'appel (« Moi ») : recruteur, candidat, fondateur face à un
// investisseur… Choisi en haut de l'écran et retenu pour chaque thème. Il oriente ce que Claude
// propose : le ton des réponses à dire et le type de questions à poser.

export type RoleId = 'libre' | 'recruteur' | 'candidat' | 'fondateur' | 'investisseur' | 'commercial' | 'acheteur' | 'autre';

export interface RoleChoice {
  id: RoleId;
  /** Précisions libres (poste recruté, société, objectif de l'appel…). */
  precision: string;
}

interface RoleDef {
  label: string;
  /** Une ligne, affichée sous le nom du rôle dans le sélecteur. */
  resume: string;
  moi?: string;
  eux?: string;
  but?: string;
  reponse?: string;
  question?: string;
}

export const ROLES: Record<RoleId, RoleDef> = {
  libre: { label: 'Not specified', resume: 'Dialog infers it from the topic notes' },
  recruteur: {
    label: 'Recruiter',
    resume: 'I run the interview',
    moi: "le recruteur ou le manager qui mène l'entretien",
    eux: 'le candidat',
    but: "évaluer le candidat (compétences, réalisations, motivation, adéquation au poste) et présenter le poste et l'entreprise de façon juste",
    reponse: "quand le candidat pose une question (poste, équipe, rémunération, étapes du recrutement), la réponse appuyée sur le dossier ; sinon, une courte phrase de transition",
    question: "toujours une question : une relance qui creuse sa dernière réponse (exemple concret, chiffre, son rôle exact, résultat obtenu) ou le point suivant à évaluer",
  },
  candidat: {
    label: 'Candidate',
    resume: 'I am being interviewed',
    moi: 'le candidat',
    eux: 'le recruteur ou le manager',
    but: 'convaincre avec des exemples concrets tirés de mon parcours',
    reponse: 'une réponse structurée (situation, action, résultat) appuyée sur mon CV et mes réalisations',
    question: "une question pertinente sur le poste, l'équipe ou les attentes, quand le moment s'y prête",
  },
  fondateur: {
    label: 'Founder (fundraising)',
    resume: 'I pitch my company to a VC',
    moi: 'le fondateur qui présente sa société',
    eux: "l'investisseur (fonds de capital-risque, business angel)",
    but: "obtenir l'investissement ou la prochaine étape du processus",
    reponse: 'une réponse précise à la question ou à l’objection (marché, traction, chiffres, équipe, concurrence, valorisation), avec les chiffres du dossier',
    question: "une question qui qualifie l'investisseur (thèse, ticket, processus de décision, délais) ou obtient la prochaine étape",
  },
  investisseur: {
    label: 'Investor (VC)',
    resume: 'I assess a company',
    moi: "l'investisseur qui évalue la société",
    eux: "le fondateur ou l'équipe dirigeante",
    but: "évaluer l'opportunité d'investissement (marché, traction, économie unitaire, équipe, risques)",
    reponse: 'quand le fondateur pose une question sur notre fonds (thèse, processus, ticket, délais), la réponse ; sinon, une courte phrase de transition',
    question: 'toujours une question de due diligence qui creuse la dernière affirmation (chiffre précis, preuve, hypothèse, risque)',
  },
  commercial: {
    label: 'Sales',
    resume: 'I sell',
    moi: 'le commercial',
    eux: 'le prospect ou le client',
    but: 'comprendre son besoin, lever ses objections et faire avancer la vente',
    reponse: 'une réponse à la question ou à l’objection (prix, délais, concurrence, garanties), appuyée sur le dossier',
    question: 'une question de découverte ou de qualification (besoin, budget, décideur, calendrier)',
  },
  acheteur: {
    label: 'Buyer',
    resume: 'I buy and negotiate',
    moi: "l'acheteur qui négocie",
    eux: 'le fournisseur ou le vendeur',
    but: 'obtenir les meilleures conditions et vérifier les engagements',
    reponse: 'une réponse ferme qui défend nos intérêts (prix, conditions, garanties)',
    question: 'une question qui vérifie un engagement ou fait préciser une condition',
  },
  autre: { label: 'Other', resume: 'I describe my role' },
};

export const ROLE_IDS = Object.keys(ROLES) as RoleId[];
export const DEFAULT_ROLE: RoleChoice = { id: 'libre', precision: '' };
export const MAX_PRECISION = 1000;

/** Lecture tolérante (fichier, statut) : toute valeur inconnue donne le rôle par défaut. */
export function normalizeRole(v: unknown): RoleChoice {
  const r = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const id = typeof r.id === 'string' && (ROLE_IDS as string[]).includes(r.id) ? (r.id as RoleId) : 'libre';
  const precision = typeof r.precision === 'string' ? r.precision.replace(/\r\n/g, '\n').trim().slice(0, MAX_PRECISION) : '';
  return { id, precision };
}

/** Validation stricte (API) : message d'erreur en français, ou null si la valeur est correcte. */
export function roleProblem(v: unknown): string | null {
  const r = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  if (!r || typeof r.id !== 'string' || !(ROLE_IDS as string[]).includes(r.id)) return 'Unknown role.';
  if (r.precision !== undefined && typeof r.precision !== 'string') return 'Details must be text.';
  if (typeof r.precision === 'string' && r.precision.trim().length > MAX_PRECISION) return `Details are too long (${MAX_PRECISION} characters at most).`;
  if (r.id === 'autre' && !(typeof r.precision === 'string' && r.precision.trim())) return 'Describe your role in the details.';
  return null;
}

/** Nom court affiché en haut de l'écran. */
export function roleLabel(r: RoleChoice): string {
  if (r.id === 'autre') return r.precision.split('\n')[0].slice(0, 40) || 'Autre';
  return ROLES[r.id].label;
}

/** Bloc ajouté au prompt système de Claude ('' quand le rôle n'est pas précisé). */
export function rolePrompt(r: RoleChoice): string {
  const def = ROLES[r.id];
  const lines: string[] = [];
  if (r.id === 'autre') {
    if (r.precision) lines.push(`Rôle de l'utilisateur (Moi), décrit par lui-même : ${r.precision}`);
  } else if (r.id !== 'libre') {
    lines.push(`Moi (l'utilisateur) : ${def.moi}.`, `Eux (l'interlocuteur) : ${def.eux}.`, `Objectif de l'utilisateur : ${def.but}.`);
    lines.push(`REPONSE : ${def.reponse}.`, `QUESTION : ${def.question}.`);
    if (r.precision) lines.push(`Précisions de l'utilisateur : ${r.precision}`);
  } else if (r.precision) {
    lines.push(`Précisions de l'utilisateur sur son rôle : ${r.precision}`);
  }
  if (!lines.length) return '';
  return `<role_utilisateur>\n${lines.join('\n')}\nAdapte REPONSE et QUESTION à ce rôle.\n</role_utilisateur>`;
}
