import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PATHS } from './config.ts';
import { officeKind, officeToText } from './docs/office.ts';
import {
  copyPath,
  copyState,
  fetchPublicCopy,
  GOOGLE_SHORTCUT_EXTS,
  googleCacheDir,
  isGoogleShortcut,
  readShortcut,
  type GoogleShortcut,
} from './docs/google-shortcuts.ts';

// Lecture du dossier de l'appel : prep/dossier/ (sous-dossiers compris), plus les dossiers
// récupérés depuis les liens de prep/liens.txt. Formats : PDF, Word, Excel, PowerPoint, texte.
// L'ordre est trié par nom de fichier : le prompt système doit être identique d'un
// démarrage à l'autre pour que le cache Anthropic serve.

export interface DossierDoc {
  name: string;
  text: string;
}

/**
 * Un dossier à lire ; `label` préfixe le nom des documents (ex. le nom du dossier Dropbox).
 * `files` : seulement ces fichiers du dossier (fichiers ajoutés un par un à un thème).
 */
export interface DossierRoot {
  dir: string;
  label?: string;
  files?: string[];
}

/** Au-delà, un dossier est refusé (choisir un sous-dossier) : le prompt deviendrait énorme. */
export const MAX_DOCS_PER_FOLDER = 300;

export interface DossierLoad {
  docs: DossierDoc[];
  /** Fichiers ignorés ou illisibles, à signaler au démarrage. */
  issues: string[];
  /** Google Docs privés à récupérer avec Chrome (bouton « Get from Google ») : sans copie, ou copie ancienne. */
  google: GoogleShortcut[];
}

export const FORMATS_LABEL = 'PDF, Word, Excel, PowerPoint, text (.md, .txt, .csv)';

const TEXT_EXT = new Set(['md', 'markdown', 'txt', 'csv', 'tsv']);
// Anciens formats Word / RTF / OpenDocument : convertis par l'outil textutil de macOS.
const TEXTUTIL_EXT = new Set(['doc', 'rtf', 'odt']);
const HINTS: Record<string, string> = {
  xls: 'old Excel format, re-save it as .xlsx',
  ppt: 'old PowerPoint format, re-save it as .pptx',
  pages: 'export it to Word or PDF (File > Export To)',
  numbers: 'export it to Excel or PDF (File > Export To)',
  key: 'export it to PowerPoint or PDF (File > Export To)',
};
// Incrémenter quand l'extraction change : invalide le cache des textes extraits.
const EXTRACTOR_VERSION = 2;

const extOf = (file: string) => path.extname(file).slice(1).toLowerCase();

export function isSupported(file: string): boolean {
  const ext = extOf(file);
  return (
    TEXT_EXT.has(ext) || ext === 'pdf' || officeKind(file) !== null || isGoogleShortcut(file) || (TEXTUTIL_EXT.has(ext) && process.platform === 'darwin')
  );
}

/** Extensions lisibles, pour le sélecteur de fichiers du Finder. */
export function supportedExtensions(): string[] {
  const office = ['docx', 'docm', 'dotx', 'xlsx', 'xlsm', 'pptx', 'pptm', 'ppsx'];
  return [...TEXT_EXT, 'pdf', ...office, ...GOOGLE_SHORTCUT_EXTS, ...(process.platform === 'darwin' ? TEXTUTIL_EXT : [])];
}

/** Pourquoi un fichier n'est pas lu (avec la marche à suivre quand il y en a une). */
export function unsupportedReason(file: string): string {
  return HINTS[extOf(file)] ?? `unsupported format (${FORMATS_LABEL})`;
}

/**
 * Nombre de documents lisibles d'un dossier, en s'arrêtant à `limit + 1` (un dossier immense,
 * comme la racine d'un Dropbox, n'est pas parcouru en entier).
 */
export function countDocs(dir: string, limit = MAX_DOCS_PER_FOLDER): number {
  let n = 0;
  const stack = [dir];
  while (stack.length && n <= limit) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(stack.pop()!, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of entries) {
      if (isJunk(d.name)) continue;
      if (d.isDirectory()) stack.push(path.join(d.parentPath, d.name));
      else if (d.isFile() && isSupported(d.name) && ++n > limit) break;
    }
  }
  return n;
}

/** Fichiers techniques à ignorer sans le signaler (cachés, verrous Office, icônes Finder). */
export function isJunk(name: string): boolean {
  return name.startsWith('.') || name.startsWith('~$') || name === 'Icon\r' || /^(desktop\.ini|thumbs\.db)$/i.test(name);
}

async function pdfToText(data: Buffer): Promise<string> {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(data), { verbosity: 0 }); // sans les avertissements de polices
  const { text } = await extractText(pdf, { mergePages: true });
  return text;
}

const execFileP = promisify(execFile);
async function textutil(file: string): Promise<string> {
  const { stdout } = await execFileP('textutil', ['-convert', 'txt', '-stdout', '-encoding', 'UTF-8', file], { maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

/**
 * Texte d'un fichier ; les conversions (PDF, Office) sont mises en cache dans prep/.cache/textes.
 * Lectures asynchrones : un fichier « en ligne seulement » de Google Drive ou Dropbox est téléchargé
 * à la lecture, sans bloquer le serveur, et plusieurs à la fois (voir loadDossier).
 */
export async function fileToText(file: string): Promise<string> {
  const ext = extOf(file);
  if (TEXT_EXT.has(ext)) return fsp.readFile(file, 'utf8');
  const stat = await fsp.stat(file);
  const key = crypto.createHash('sha1').update(`${EXTRACTOR_VERSION}\0${path.resolve(file)}\0${stat.size}\0${stat.mtimeMs}`).digest('hex').slice(0, 24);
  const cacheFile = path.join(PATHS.cache, 'textes', `${key}.txt`);
  try {
    return await fsp.readFile(cacheFile, 'utf8');
  } catch {
    // pas encore converti
  }

  const kind = officeKind(file);
  let text: string;
  if (ext === 'pdf') text = await pdfToText(await fsp.readFile(file));
  else if (kind) text = officeToText(await fsp.readFile(file), kind);
  else if (TEXTUTIL_EXT.has(ext)) text = await textutil(file);
  else throw new Error('unsupported format');

  const clean = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  await fsp.mkdir(path.dirname(cacheFile), { recursive: true });
  await fsp.writeFile(cacheFile, clean);
  return clean;
}

/** Nombre de fichiers lus en même temps (téléchargements de Google Drive / Dropbox en parallèle). */
const READ_CONCURRENCY = 6;

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function listFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && !isJunk(d.name))
    .map((d) => path.join(d.parentPath, d.name))
    .filter((f) => !path.relative(dir, f).split(path.sep).some((seg) => seg.startsWith('.')))
    .sort();
}

interface ReadJob {
  file: string;
  name: string;
}

type ReadResult = { doc?: DossierDoc; issue?: string; google?: GoogleShortcut };

const noText = (name: string, file: string) =>
  `${name}: no text found${extOf(file) === 'pdf' ? ' (scanned PDF? it needs selectable text)' : ' (empty document)'}`;

async function readOne(job: ReadJob, opts: LoadOpts): Promise<ReadResult> {
  const { file, name } = job;
  try {
    if (isGoogleShortcut(file)) return await readGoogle(job, opts);
    const text = (await fileToText(file)).trim();
    return text ? { doc: { name, text } } : { issue: noText(name, file) };
  } catch (err) {
    return { issue: `${name} unreadable: ${(err as Error).message}` };
  }
}

/** Raccourci Google : lit la copie de Dialog ; la télécharge d'abord si le document est partagé par lien. */
async function readGoogle({ file, name }: ReadJob, opts: LoadOpts): Promise<ReadResult> {
  const sc = readShortcut(file, name);
  if (!sc) return { issue: `${name}: unreadable Google shortcut` };
  const dir = opts.googleDir ?? googleCacheDir();
  let state = copyState(sc, dir);
  if (state !== 'fresh' && opts.probe !== false && (await fetchPublicCopy(sc, dir))) state = 'fresh';
  if (state === 'missing') return { google: sc };
  const text = (await fileToText(copyPath(sc, dir))).trim();
  const result: ReadResult = text ? { doc: { name, text } } : { issue: noText(name, file) };
  if (state === 'stale') result.google = sc; // lu tel quel, à retélécharger
  return result;
}

export interface LoadOpts {
  /** Copies des Google Docs (tests). */
  googleDir?: string;
  /** Faux : ne pas essayer de télécharger les Google Docs partagés par lien (tests, hors ligne). */
  probe?: boolean;
}

export async function loadDossier(roots: DossierRoot[] = [{ dir: PATHS.dossier }], opts: LoadOpts = {}): Promise<DossierLoad> {
  // 1. Liste des fichiers à lire, dans l'ordre (le prompt système doit rester identique d'un chargement à l'autre).
  const slots: (ReadJob | { issue: string })[] = [];
  const seen = new Set<string>(); // un fichier ajouté seul et aussi présent dans un dossier du thème : lu une fois
  for (const root of roots) {
    let files: string[];
    if (root.files) {
      files = root.files.filter((f) => fs.existsSync(f) || void slots.push({ issue: `${path.basename(f)}: file not found (moved or renamed?)` }));
    } else {
      if (!fs.existsSync(root.dir)) {
        if (root.label) slots.push({ issue: `${root.label}: folder not found (${root.dir})` });
        continue;
      }
      files = listFiles(root.dir);
    }
    let read = 0;
    for (const file of files) {
      const abs = path.resolve(file);
      if (seen.has(abs)) continue;
      seen.add(abs);
      const rel = path.relative(root.dir, file);
      const name = root.label ? `${root.label}/${rel}` : rel;
      if (!isSupported(file)) {
        slots.push({ issue: `${name} skipped: ${HINTS[extOf(file)] ?? 'unsupported format'}` });
        continue;
      }
      if (++read > MAX_DOCS_PER_FOLDER) {
        slots.push({ issue: `${root.label ?? root.dir}: more than ${MAX_DOCS_PER_FOLDER} documents, the rest are skipped (pick a subfolder)` });
        break;
      }
      slots.push({ file, name });
    }
  }

  // 2. Lecture, plusieurs fichiers à la fois ; résultats remis dans l'ordre de la liste.
  const results = await mapLimit(slots, READ_CONCURRENCY, async (slot): Promise<ReadResult> => ('issue' in slot ? slot : readOne(slot, opts)));
  const docs: DossierDoc[] = [];
  const issues: string[] = [];
  const google: GoogleShortcut[] = [];
  for (const r of results) {
    if (r.doc) docs.push(r.doc);
    if (r.issue) issues.push(r.issue);
    if (r.google) google.push(r.google);
  }
  return { docs, issues, google };
}

export function loadContext(file = PATHS.context): string {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

/** Estimation (~2,2 caractères par jeton : mesuré sur le dossier d'exemple, 8 656 jetons réels avec Haiku 5.5). */
export function estimateTokens(text: string): number {
  return Math.round(text.length / 2.2);
}
