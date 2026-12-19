import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './config.ts';
import { countWords, MAX_NOTES_WORDS } from './notes.ts';
import { countDocs, loadDossier, loadContext, MAX_DOCS_PER_FOLDER, type DossierDoc } from './dossier.ts';
import type { GoogleShortcut } from './docs/google-shortcuts.ts';
import { syncLinks, readLinkFile, checkLink, describeLink, linksCached, localPath, type LinkInfo, type LinkKind } from './docs/links.ts';
import { loadBank, type Bank } from './cards/bank.ts';
import { loadKeyterms } from './stt/index.ts';
import { normalizeRole, type RoleChoice } from '../shared/roles.ts';

// Thèmes de travail : un thème = un sujet de conversation récurrent (« Entretien », « RGPD »…)
// avec ses dossiers Dropbox / Google Drive / locaux, son contexte, ses fiches et ses termes rares.
// On le connecte une fois, puis on le choisit avant chaque appel.
//
//   themes/<id>/theme.json      { nom, liens: [...], creeLe }
//   themes/<id>/contexte.md     qui je suis, qui est l'interlocuteur, l'objectif (facultatif)
//   themes/<id>/termes.txt      noms propres à bien reconnaître (facultatif)
//   themes/<id>/arguments.yaml  fiches du chemin rapide (facultatif : npm run prep -- --theme <id>)
//   themes/<id>/dossier/        documents déposés à la main (facultatif)
//   themes/.etat.json           thème actif et date de dernière utilisation de chaque thème
//   themes/.roles.json          rôle de l'utilisateur pour chaque thème (recruteur, candidat…)
//
// Le dossier prep/ est le thème de démonstration (id « demo », lecture seule dans l'interface).

export const DEMO_ID = 'demo';
const ID_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;
const MAX_LINKS = 50;

export interface Theme {
  id: string;
  nom: string;
  liens: string[];
  builtin: boolean;
  dir: string;
  creeLe?: string;
}

export interface ThemeInput {
  nom: string;
  liens: string[];
  contexte: string;
  termes: string[];
}

export class ThemeError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export function themePaths(t: Pick<Theme, 'dir'>) {
  return {
    meta: path.join(t.dir, 'theme.json'),
    dossier: path.join(t.dir, 'dossier'),
    cards: path.join(t.dir, 'arguments.yaml'),
    context: path.join(t.dir, 'contexte.md'),
    keyterms: path.join(t.dir, 'termes.txt'),
  };
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function readJson(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------- état (thème actif, usages)

interface Etat {
  actif?: string;
  usages: Record<string, string>;
}

const etatFile = () => path.join(PATHS.themes, '.etat.json');

export function readEtat(): Etat {
  const e = readJson(etatFile());
  return {
    actif: typeof e?.actif === 'string' ? e.actif : undefined,
    usages: e?.usages && typeof e.usages === 'object' ? e.usages : {},
  };
}

function writeEtat(e: Etat): void {
  fs.mkdirSync(PATHS.themes, { recursive: true });
  writeAtomic(etatFile(), JSON.stringify(e, null, 2) + '\n');
}

export function markUsed(id: string): void {
  const e = readEtat();
  e.actif = id;
  e.usages[id] = new Date().toISOString();
  writeEtat(e);
}

// ---------------------------------------------------------------- rôle de l'utilisateur, par thème

const rolesFile = () => path.join(PATHS.themes, '.roles.json');

export function readRole(id: string): RoleChoice {
  return normalizeRole(readJson(rolesFile())?.[id]);
}

export function writeRole(id: string, role: RoleChoice): void {
  if (!getTheme(id)) throw new ThemeError('Topic not found.', 404);
  const all = readJson(rolesFile());
  const next: Record<string, RoleChoice> = all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  next[id] = normalizeRole(role);
  fs.mkdirSync(PATHS.themes, { recursive: true });
  writeAtomic(rolesFile(), JSON.stringify(next, null, 2) + '\n');
}

// ---------------------------------------------------------------- lecture

function demoTheme(): Theme {
  const meta = readJson(path.join(PATHS.prep, 'theme.json'));
  return { id: DEMO_ID, nom: str(meta?.nom) || 'Demo', liens: readLinkFile(PATHS.links), builtin: true, dir: PATHS.prep };
}

export function listThemes(): Theme[] {
  const out = [demoTheme()];
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(PATHS.themes).sort();
  } catch {
    /* pas encore de thème */
  }
  for (const id of dirs) {
    if (!ID_RE.test(id)) continue; // .etat.json, .corbeille…
    const dir = path.join(PATHS.themes, id);
    const meta = readJson(path.join(dir, 'theme.json'));
    if (!meta) continue;
    const liens = Array.isArray(meta.liens) ? meta.liens.map(str).filter(Boolean) : [];
    out.push({ id, nom: str(meta.nom) || id, liens, builtin: false, dir, creeLe: str(meta.creeLe) || undefined });
  }
  return out;
}

export function getTheme(id: string): Theme | null {
  return listThemes().find((t) => t.id === id) ?? null;
}

/** Retrouve un thème par identifiant ou par nom (sans tenir compte des majuscules ni des accents). */
export function findTheme(query: string): Theme | null {
  const q = slugify(query);
  return listThemes().find((t) => t.id === query || slugify(t.nom) === q || t.id === q) ?? null;
}

export function slugify(nom: string): string {
  return (
    nom
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'theme'
  );
}

/** Texte modifiable d'un thème : contexte et termes rares. */
export function themeTexts(t: Theme): { contexte: string; termes: string[] } {
  const p = themePaths(t);
  return { contexte: loadContext(p.context), termes: loadKeyterms(p.keyterms) };
}

// ---------------------------------------------------------------- écriture

export function validateInput(raw: unknown): ThemeInput {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const nom = str(r.nom).replace(/\s+/g, ' ');
  if (!nom) throw new ThemeError('Give the topic a name (for example “Interview”).');
  if (nom.length > 60) throw new ThemeError('Name is too long (60 characters at most).');

  const rawLinks = Array.isArray(r.liens) ? r.liens : typeof r.liens === 'string' ? r.liens.split(/\r?\n/) : [];
  const liens = [...new Set(rawLinks.map(str).filter(Boolean))];
  if (liens.length > MAX_LINKS) throw new ThemeError(`${MAX_LINKS} folders or files at most per topic: add the folder that contains them instead.`);
  const errors = liens.flatMap((l) => {
    const c = checkLink(l);
    if ('error' in c) return [c.error];
    if (c.kind === 'local' && fs.statSync(localPath(l)).isDirectory() && countDocs(localPath(l)) > MAX_DOCS_PER_FOLDER) {
      return [`${path.basename(localPath(l))} contains more than ${MAX_DOCS_PER_FOLDER} documents: pick a more specific subfolder`];
    }
    return [];
  });
  if (errors.length) throw new ThemeError(errors.join(' · '));

  const contexte = typeof r.contexte === 'string' ? r.contexte.replace(/\r\n/g, '\n').trim() : '';
  const words = countWords(contexte);
  if (words > MAX_NOTES_WORDS) {
    const n = (x: number) => x.toLocaleString('en-US');
    throw new ThemeError(`Internal notes are too long: ${n(words)} words, ${n(MAX_NOTES_WORDS)} at most. Put the rest in a file and add it to the documents.`);
  }

  const rawTerms = Array.isArray(r.termes) ? r.termes : typeof r.termes === 'string' ? r.termes.split(/[,;\n]/) : [];
  const termes = [...new Set(rawTerms.map(str).filter(Boolean))].map((t) => t.slice(0, 60)).slice(0, 100);
  return { nom, liens, contexte, termes };
}

function writeThemeFiles(dir: string, input: ThemeInput, creeLe: string): void {
  const p = themePaths({ dir });
  writeAtomic(p.meta, JSON.stringify({ nom: input.nom, liens: input.liens, creeLe }, null, 2) + '\n');
  if (input.contexte) writeAtomic(p.context, input.contexte + '\n');
  else fs.rmSync(p.context, { force: true });
  if (input.termes.length) writeAtomic(p.keyterms, input.termes.join('\n') + '\n');
  else fs.rmSync(p.keyterms, { force: true });
}

function assertUniqueName(nom: string, exceptId?: string): void {
  const clash = listThemes().find((t) => t.id !== exceptId && t.nom.toLowerCase() === nom.toLowerCase());
  if (clash) throw new ThemeError(`A topic “${clash.nom}” already exists: select it, or edit it.`, 409);
}

export function createTheme(raw: unknown): Theme {
  const input = validateInput(raw);
  assertUniqueName(input.nom);
  fs.mkdirSync(PATHS.themes, { recursive: true });
  const base = slugify(input.nom);
  let id = base === DEMO_ID ? `${base}-2` : base;
  for (let i = 2; fs.existsSync(path.join(PATHS.themes, id)); i++) id = `${base}-${i}`;
  const dir = path.join(PATHS.themes, id);
  fs.mkdirSync(dir);
  writeThemeFiles(dir, input, new Date().toISOString());
  return getTheme(id)!;
}

export function updateTheme(id: string, raw: unknown): Theme {
  const t = getTheme(id);
  if (!t) throw new ThemeError('Topic not found.', 404);
  if (t.builtin) throw new ThemeError('The demo topic is edited in the prep/ folder.', 403);
  const input = validateInput(raw);
  assertUniqueName(input.nom, id);
  writeThemeFiles(t.dir, input, t.creeLe ?? new Date().toISOString());
  return getTheme(id)!;
}

/** Retire un thème : son dossier part dans themes/.corbeille/ (récupérable), les liens ne sont pas touchés. */
export function removeTheme(id: string): void {
  const t = getTheme(id);
  if (!t) throw new ThemeError('Topic not found.', 404);
  if (t.builtin) throw new ThemeError('The demo topic can’t be deleted.', 403);
  const bin = path.join(PATHS.themes, '.corbeille');
  fs.mkdirSync(bin, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  fs.renameSync(t.dir, path.join(bin, `${id}-${stamp}`));
  const e = readEtat();
  delete e.usages[id];
  if (e.actif === id) e.actif = undefined;
  writeEtat(e);
}

export function allThemeLinks(): string[] {
  return listThemes().flatMap((t) => t.liens);
}

// ---------------------------------------------------------------- chargement

export interface LoadedTheme {
  theme: Theme;
  docs: DossierDoc[];
  context: string;
  bank: Bank;
  keyterms: string[];
  issues: string[];
  /** Google Docs privés à récupérer avec Chrome (bouton « Get from Google »). */
  google: GoogleShortcut[];
  /** Synthèses des gros documents, par nom (ajoutées par le thème actif, voir ai/digests.ts). */
  digests?: Record<string, string>;
  /** Synthèses encore à rédiger : ces documents sont tronqués en attendant. */
  digestsPending?: boolean;
  /** Une ligne par dossier connecté, pour l'affichage. */
  report: string[];
  /** Rôle de l'utilisateur pour ce thème. */
  role: RoleChoice;
}

/** Récupère les dossiers du thème (réseau seulement si `refresh`), puis lit tout. */
export async function collectTheme(theme: Theme, opts: { refresh?: boolean; log?: (s: string) => void } = {}): Promise<LoadedTheme> {
  const p = themePaths(theme);
  const remote = theme.liens.filter((l) => /^https?:\/\//i.test(l)).length;
  if (remote && opts.refresh !== false) opts.log?.(`[thème] « ${theme.nom} » : récupération de ${remote} dossier(s) en ligne…`);
  const sync = await syncLinks(theme.liens, undefined, { refresh: opts.refresh });
  const load = await loadDossier([{ dir: p.dossier }, ...sync.roots]);
  return {
    theme,
    docs: load.docs,
    context: loadContext(p.context),
    bank: loadBank(p.cards),
    keyterms: loadKeyterms(p.keyterms),
    issues: [...sync.issues, ...load.issues],
    google: load.google,
    report: sync.report,
    role: readRole(theme.id),
  };
}

export { linksCached };

// ---------------------------------------------------------------- vue pour l'interface

export type ThemeSource = LinkInfo & { lien: string };

export interface ThemeView {
  id: string;
  nom: string;
  builtin: boolean;
  liens: string[];
  sources: ThemeSource[];
  contexte: string;
  termes: string[];
  /** Nombre de fiches (chemin rapide) du thème. */
  fiches: number;
  dernierUsage?: string;
}

export function themeViews(): ThemeView[] {
  const { usages } = readEtat();
  return listThemes()
    .map((t) => ({
      id: t.id,
      nom: t.nom,
      builtin: t.builtin,
      liens: t.liens,
      sources: t.liens.map((l) => ({ lien: l, ...describeLink(l) })),
      ...themeTexts(t),
      fiches: loadBank(themePaths(t).cards).cards.length,
      dernierUsage: usages[t.id],
    }))
    .sort((a, b) => (b.dernierUsage ?? '').localeCompare(a.dernierUsage ?? '') || Number(a.builtin) - Number(b.builtin) || a.nom.localeCompare(b.nom, 'fr'));
}

/** Thème désigné par `--theme <id ou nom>` sur la ligne de commande (par défaut : la démo, prep/). */
export function themeFromArgs(argv = process.argv.slice(2)): Theme {
  const i = argv.indexOf('--theme');
  if (i < 0) return getTheme(DEMO_ID)!;
  const q = argv[i + 1] ?? '';
  const t = q && findTheme(q);
  if (!t) {
    console.error(`Thème « ${q} » introuvable. Thèmes : ${listThemes().map((x) => `${x.id} (« ${x.nom} »)`).join(', ')}`);
    process.exit(1);
  }
  return t;
}
