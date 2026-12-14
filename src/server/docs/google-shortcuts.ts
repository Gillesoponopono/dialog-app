import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { PATHS } from '../config.ts';

// Raccourcis Google (.gdoc, .gsheet, .gslides) d'un dossier Google Drive synchronisé sur le Mac.
// Ces fichiers ne contiennent pas le document, seulement son identifiant : Dialog en garde une copie
// Word / Excel / PowerPoint dans prep/.cache/google/, qu'il lit comme les autres documents.
//  - Document partagé « Tous les utilisateurs disposant du lien » : copie téléchargée directement.
//  - Document privé : Google demande d'être connecté. Bouton « Get from Google » : Dialog ouvre
//    l'export dans Chrome (le compte Google de l'utilisateur y est déjà connecté), Chrome le
//    télécharge, et Dialog range le fichier reçu dans sa copie (il ne reste pas dans Téléchargements).

export type GoogleKind = 'document' | 'spreadsheets' | 'presentation';

const KINDS: Record<string, { kind: GoogleKind; ext: string; label: string }> = {
  gdoc: { kind: 'document', ext: 'docx', label: 'Google Doc' },
  gsheet: { kind: 'spreadsheets', ext: 'xlsx', label: 'Google Sheet' },
  gslides: { kind: 'presentation', ext: 'pptx', label: 'Google Slides' },
};

export interface GoogleShortcut {
  /** Chemin du raccourci (.gdoc…). */
  file: string;
  /** Nom affiché (dossier/raccourci). */
  name: string;
  kind: GoogleKind;
  /** Extension de la copie : docx, xlsx ou pptx. */
  ext: string;
  label: string;
  id: string;
  resourceKey?: string;
  /** Compte Google du Drive synchronisé : choisit ce compte dans Chrome (authuser). */
  email?: string;
}

const extOf = (file: string) => path.extname(file).slice(1).toLowerCase();

export const isGoogleShortcut = (file: string) => extOf(file) in KINDS;
export const GOOGLE_SHORTCUT_EXTS = Object.keys(KINDS);

/** Lit un raccourci : {"doc_id": "…", "resource_key": "…", "email": "…"} (ou une ancienne forme avec "url"). */
export function readShortcut(file: string, name: string): GoogleShortcut | null {
  const k = KINDS[extOf(file)];
  if (!k) return null;
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const id = str(j.doc_id) || str(j.url).match(/\/d\/([\w-]+)/)?.[1] || '';
  if (!/^[\w-]{10,200}$/.test(id)) return null;
  const resourceKey = str(j.resource_key);
  const email = str(j.email);
  return {
    file,
    name,
    ...k,
    id,
    resourceKey: /^[\w-]{1,200}$/.test(resourceKey) ? resourceKey : undefined,
    email: /^[^\s@"'<>&]+@[^\s@"'<>&]+$/.test(email) ? email : undefined,
  };
}

export const googleCacheDir = () => path.join(PATHS.cache, 'google');

export const copyPath = (sc: GoogleShortcut, dir = googleCacheDir()) => path.join(dir, `${sc.id}.${sc.ext}`);

/**
 * Copie à jour ? Google Drive date le raccourci de la dernière modification du document : une copie
 * plus ancienne que le raccourci est à retélécharger (elle reste lue en attendant).
 */
export function copyState(sc: GoogleShortcut, dir = googleCacheDir()): 'missing' | 'stale' | 'fresh' {
  try {
    const copy = fs.statSync(copyPath(sc, dir));
    return copy.mtimeMs + 1000 < fs.statSync(sc.file).mtimeMs ? 'stale' : 'fresh';
  } catch {
    return 'missing';
  }
}

export function exportUrl(sc: GoogleShortcut, withAccount: boolean): string {
  const id = encodeURIComponent(sc.id);
  const u = new URL(
    sc.kind === 'presentation'
      ? `https://docs.google.com/presentation/d/${id}/export/pptx`
      : `https://docs.google.com/${sc.kind}/d/${id}/export?format=${sc.ext}`,
  );
  if (sc.resourceKey) u.searchParams.set('resourcekey', sc.resourceKey);
  if (withAccount && sc.email) u.searchParams.set('authuser', sc.email);
  return u.toString();
}

/** Word, Excel et PowerPoint sont des archives zip : une page de connexion Google n'en est pas une. */
const isOfficeZip = (b: Buffer) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

function writeCopy(target: string, data: Buffer): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, target);
}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const MAX_EXPORT_BYTES = 100 * 1024 * 1024;

// Documents privés déjà essayés : pas de nouvel essai à chaque chargement du sujet pendant 30 min
// (un dossier peut contenir des dizaines de raccourcis). « Get from Google » remet à zéro.
const privateUntil = new Map<string, number>();
const PRIVATE_MEMO_MS = 30 * 60_000;

export function forgetPrivate(): void {
  privateUntil.clear();
}

/** Télécharge la copie d'un document partagé par lien. Faux si Google demande de se connecter (document privé). */
export async function fetchPublicCopy(sc: GoogleShortcut, dir = googleCacheDir()): Promise<boolean> {
  if ((privateUntil.get(sc.id) ?? 0) > Date.now()) return false;
  try {
    const res = await fetch(exportUrl(sc, false), { redirect: 'follow', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20_000) });
    if (res.ok && Number(res.headers.get('content-length') ?? 0) <= MAX_EXPORT_BYTES) {
      const body = Buffer.from(await res.arrayBuffer());
      if (body.length <= MAX_EXPORT_BYTES && isOfficeZip(body)) {
        writeCopy(copyPath(sc, dir), body);
        privateUntil.delete(sc.id);
        return true;
      }
    } else {
      await res.body?.cancel();
    }
  } catch {
    // réseau indisponible : comme un document privé, réessayé plus tard
  }
  privateUntil.set(sc.id, Date.now() + PRIVATE_MEMO_MS);
  return false;
}

// ---------------------------------------------------------------- téléchargement par Chrome

/** Dossiers où Chrome enregistre les téléchargements : Téléchargements, et celui choisi dans ses réglages. */
export function chromeDownloadDirs(home = os.homedir()): string[] {
  const dirs = new Set([path.join(home, 'Downloads')]);
  const base = path.join(home, 'Library', 'Application Support', 'Google', 'Chrome');
  let profiles: string[] = [];
  try {
    profiles = fs.readdirSync(base).filter((p) => p === 'Default' || /^Profile \d+$/.test(p));
  } catch {
    // Chrome absent
  }
  for (const p of profiles) {
    try {
      const prefs = JSON.parse(fs.readFileSync(path.join(base, p, 'Preferences'), 'utf8')) as { download?: { default_directory?: unknown } };
      const d = prefs.download?.default_directory;
      if (typeof d === 'string' && d) dirs.add(d);
    } catch {
      // profil illisible
    }
  }
  return [...dirs];
}

const openInChrome = (url: string) => {
  if (process.platform !== 'darwin') return;
  execFile('open', ['-a', 'Google Chrome', url], (err) => {
    if (err) execFile('open', [url], () => {});
  });
};

/** Nom sans extension, sans « (2) » ajouté par Chrome ou Drive, sans ponctuation ni accents. */
export function sameTitle(a: string, b: string): boolean {
  const norm = (s: string) =>
    s
      .replace(/\.(gdoc|gsheet|gslides|docx|xlsx|pptx)$/i, '')
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/\(\d+\)/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, '');
  return norm(a) === norm(b);
}

const listDir = (dir: string): string[] => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};

function moveFile(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch {
    fs.copyFileSync(from, to); // autre disque
    fs.unlinkSync(from);
  }
  const now = new Date();
  fs.utimesSync(to, now, now);
}

export interface ChromeFetchOpts {
  open?: (url: string) => void;
  dirs?: string[];
  cacheDir?: string;
  timeoutMs?: number;
  pollMs?: number;
}

/**
 * Ouvre l'export de chaque document dans Chrome, puis attend les fichiers téléchargés et les range
 * dans la copie de Dialog. Chrome ferme seul l'onglet d'un téléchargement ; si Google demande de se
 * connecter, l'onglet reste ouvert sur la page de connexion, et le téléchargement suit.
 */
export async function fetchWithChrome(items: GoogleShortcut[], opts: ChromeFetchOpts = {}): Promise<{ got: GoogleShortcut[]; missing: GoogleShortcut[] }> {
  const open = opts.open ?? openInChrome;
  const dirs = opts.dirs ?? chromeDownloadDirs();
  const cacheDir = opts.cacheDir ?? googleCacheDir();
  const timeoutMs = opts.timeoutMs ?? 3 * 60_000;
  const pollMs = opts.pollMs ?? 700;
  const seen = new Map(dirs.map((d) => [d, new Set(listDir(d))]));
  const pending = [...items];
  const got: GoogleShortcut[] = [];
  for (const sc of items) {
    open(exportUrl(sc, true));
    await new Promise((r) => setTimeout(r, 150)); // un onglet après l'autre
  }
  const deadline = Date.now() + timeoutMs;
  while (pending.length && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollMs));
    for (const dir of dirs) {
      const known = seen.get(dir)!;
      for (const f of listDir(dir)) {
        if (known.has(f)) continue;
        const ext = extOf(f);
        // Fichier en cours (Chrome écrit dans « x.docx.crdownload », puis le renomme une fois fini).
        if (!['docx', 'xlsx', 'pptx'].includes(ext)) continue;
        known.add(f);
        const sameExt = pending.filter((sc) => sc.ext === ext);
        const sc = sameExt.find((s) => sameTitle(path.basename(s.file), f)) ?? (sameExt.length === 1 ? sameExt[0] : undefined);
        if (!sc) continue;
        const full = path.join(dir, f);
        try {
          const head = Buffer.alloc(4);
          const fd = fs.openSync(full, 'r');
          fs.readSync(fd, head, 0, 4, 0);
          fs.closeSync(fd);
          if (!isOfficeZip(head)) continue;
          moveFile(full, copyPath(sc, cacheDir));
        } catch {
          continue;
        }
        pending.splice(pending.indexOf(sc), 1);
        got.push(sc);
      }
    }
  }
  return { got, missing: pending };
}
