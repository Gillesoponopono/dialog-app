import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { PATHS, ROOT } from '../config.ts';
import type { DossierRoot } from '../dossier.ts';
import { isSupported, isJunk, unsupportedReason } from '../dossier.ts';
import { isZip, readZip } from './zip.ts';

// Documents rattachés à un thème (themes/<thème>/theme.json, ou prep/liens.txt pour la démo) :
//   - dossier ou fichier de ce Mac, choisi dans le Finder (+ Ajouter) : lu sur place à chaque
//     choix du thème. Les apps Dropbox et Google Drive synchronisent leurs dossiers sur le Mac
//     (~/Library/CloudStorage) : c'est le moyen le plus simple de relier un dossier Dropbox/Drive.
//   - lien Dropbox (dossier ou fichier) partagé en « Toute personne disposant du lien »
//   - lien Google Drive (dossier ou fichier), Google Docs / Sheets / Slides, partagé de même
// Les liens sont téléchargés dans prep/.cache/liens/ (partagé entre thèmes) et rafraîchis quand
// le thème est choisi ; sans réseau, la dernière copie téléchargée sert.

export interface LinkSync {
  roots: DossierRoot[];
  issues: string[];
  /** Une ligne par entrée, pour l'affichage. */
  report: string[];
}

interface Meta {
  url: string;
  label: string;
  syncedAt: string;
  files: number;
}

const TIMEOUT_MS = 60_000;
const MAX_BYTES = 300 * 1024 * 1024;
const MAX_FILES = 300;
const MAX_DEPTH = 4;
// Google sert la liste d'un dossier aux navigateurs ; Dropbox, lui, répond à un navigateur par une
// page web au lieu du fichier : chaque service reçoit l'identité qui lui convient.
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const TOOL_UA = 'dialog/1.0';

const LINKS_DIR = () => path.join(PATHS.cache, 'liens');

export function readLinkFile(file = PATHS.links): string[] {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- téléchargement

class LinkError extends Error {}

async function get(url: string, userAgent = BROWSER_UA): Promise<{ res: Response; body: Buffer }> {
  let res: Response;
  try {
    res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    const e = err as Error;
    throw new LinkError(e.name === 'TimeoutError' ? 'timed out' : `network unavailable (${e.message})`);
  }
  if (res.status === 404) throw new LinkError('not found (link deleted or incorrect)');
  if (res.status === 401 || res.status === 403) throw new LinkError('access denied: share it with “Anyone with the link”');
  if (!res.ok) throw new LinkError(`error ${res.status}`);
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_BYTES) throw new LinkError(`too large (${Math.round(declared / 1e6)} MB)`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new LinkError('too large (> 300 MB)');
    chunks.push(Buffer.from(chunk));
  }
  return { res, body: Buffer.concat(chunks) };
}

const isHtml = (res: Response, body: Buffer) =>
  /text\/html/i.test(res.headers.get('content-type') ?? '') && /^\s*(<!doctype|<html)/i.test(body.subarray(0, 200).toString('latin1'));

function fileNameOf(res: Response, fallback: string): string {
  const cd = res.headers.get('content-disposition') ?? '';
  let name = cd.match(/filename\*\s*=\s*UTF-8''([^;]+)/i)?.[1];
  if (name) name = decodeURIComponent(name.trim());
  else name = cd.match(/filename\s*=\s*"([^"]+)"/i)?.[1] ?? cd.match(/filename\s*=\s*([^;\s]+)/i)?.[1];
  if (!name || /^unspecified$/i.test(name)) name = fallback;
  return safeName(name);
}

function safeName(name: string): string {
  const clean = path.basename(name.replace(/\\/g, '/')).replace(/[\u0000-\u001f:]/g, '_').trim();
  return clean && clean !== '.' && clean !== '..' ? clean : 'document';
}

function writeUnique(dir: string, name: string, data: Buffer): void {
  fs.mkdirSync(dir, { recursive: true });
  let target = path.join(dir, name);
  for (let i = 2; fs.existsSync(target); i++) {
    const ext = path.extname(name);
    target = path.join(dir, `${path.basename(name, ext)} (${i})${ext}`);
  }
  fs.writeFileSync(target, data);
}

/** Décompresse une archive (dossier Dropbox) en refusant les chemins qui sortiraient du dossier. */
export function extractZip(buf: Buffer, dir: string): number {
  const files = readZip(buf)
    .map((e) => ({ e, parts: e.name.replace(/\\/g, '/').split('/').filter(Boolean) }))
    .filter(({ e, parts }) => !e.dir && parts.length && parts[0] !== '__MACOSX' && !parts.some((p) => p === '..' || p.startsWith('.')))
    .filter(({ parts }) => !isJunk(parts[parts.length - 1]) && isSupported(parts[parts.length - 1]));
  if (files.length > MAX_FILES) throw new LinkError(`more than ${MAX_FILES} documents`);
  // Si tout est dans un seul dossier racine, on le retire (le libellé porte déjà le nom du dossier).
  const top = files[0]?.parts[0];
  const strip = files.length > 0 && files.every(({ parts }) => parts.length > 1 && parts[0] === top) ? 1 : 0;
  for (const { e, parts } of files) {
    const target = path.join(dir, ...parts.slice(strip).map(safeName));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, e.read());
  }
  return files.length;
}

// ---------------------------------------------------------------- Dropbox

function isDropbox(u: URL): boolean {
  return /(^|\.)dropbox\.com$/i.test(u.hostname) || /(^|\.)dropboxusercontent\.com$/i.test(u.hostname);
}

async function fetchDropbox(u: URL, dir: string): Promise<{ label: string; files: number }> {
  const d = new URL(u);
  d.searchParams.delete('raw');
  d.searchParams.set('dl', '1');
  const { res, body } = await get(d.toString(), TOOL_UA);
  if (isHtml(res, body)) throw new LinkError('Dropbox link unreachable (private, expired or deleted)');
  const folder = /^\/(scl\/fo|sh)\//.test(u.pathname);
  const urlName = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? 'document');
  if (isZip(body) && (folder || /\.zip$/i.test(urlName))) {
    const files = extractZip(body, dir);
    const label = fileNameOf(res, folder ? 'Dropbox' : urlName).replace(/\.zip$/i, '');
    return { label: folder && label !== 'document' ? label : 'Dropbox', files };
  }
  const name = fileNameOf(res, urlName);
  writeUnique(dir, name, body);
  return { label: '', files: 1 };
}

// ---------------------------------------------------------------- Google Drive

type GTarget = { kind: 'folder' | 'file' | 'document' | 'spreadsheets' | 'presentation'; id: string };

export function googleTarget(u: URL): GTarget | null {
  const host = u.hostname.toLowerCase();
  const p = u.pathname;
  if (host === 'docs.google.com') {
    const m = p.match(/^\/(document|spreadsheets|presentation)\/(?:u\/\d+\/)?d\/([\w-]+)/);
    if (m) return { kind: m[1] as GTarget['kind'], id: m[2] };
    const f = p.match(/\/file\/d\/([\w-]+)/);
    return f ? { kind: 'file', id: f[1] } : null;
  }
  if (host === 'drive.google.com' || host === 'drive.usercontent.google.com') {
    const folder = p.match(/\/folders\/([\w-]+)/);
    if (folder) return { kind: 'folder', id: folder[1] };
    const file = p.match(/\/file\/d\/([\w-]+)/);
    if (file) return { kind: 'file', id: file[1] };
    const id = u.searchParams.get('id');
    if (id) return { kind: /folder/.test(p) ? 'folder' : 'file', id };
  }
  return null;
}

const EXPORTS: Record<'document' | 'spreadsheets' | 'presentation', { url: (id: string) => string; ext: string }> = {
  document: { url: (id) => `https://docs.google.com/document/d/${id}/export?format=docx`, ext: '.docx' },
  spreadsheets: { url: (id) => `https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`, ext: '.xlsx' },
  presentation: { url: (id) => `https://docs.google.com/presentation/d/${id}/export/pptx`, ext: '.pptx' },
};

const NOT_PUBLIC = 'Google link not public: share it with “Anyone with the link”';

async function fetchGoogleItem(t: GTarget, dir: string, title?: string): Promise<void> {
  if (t.kind === 'folder') throw new Error('folder not expected here');
  const url = t.kind === 'file' ? `https://drive.usercontent.google.com/download?id=${t.id}&export=download&confirm=t` : EXPORTS[t.kind].url(t.id);
  const { res, body } = await get(url);
  if (isHtml(res, body)) throw new LinkError(NOT_PUBLIC);
  const fallback = title ? (t.kind === 'file' ? title : `${title}${EXPORTS[t.kind].ext}`) : `${t.id}${t.kind === 'file' ? '' : EXPORTS[t.kind].ext}`;
  writeUnique(dir, fileNameOf(res, fallback), body);
}

interface GEntry {
  title: string;
  target: GTarget;
}

/** Liste un dossier public via la page d'intégration de Google Drive (pas de clé d'API nécessaire). */
async function listGoogleFolder(id: string): Promise<{ title: string; entries: GEntry[] }> {
  const { res, body } = await get(`https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(id)}`);
  const html = body.toString('utf8');
  if (!/flip-entries|flip-list/.test(html)) throw new LinkError(res.status === 200 ? NOT_PUBLIC : `error ${res.status}`);
  const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
  const entries: GEntry[] = [];
  for (const chunk of html.split('class="flip-entry"').slice(1)) {
    const href = chunk.match(/<a href="([^"]+)"/)?.[1];
    const title = chunk.match(/class="flip-entry-title">([^<]*)</)?.[1];
    if (!href || title === undefined) continue;
    let target: GTarget | null = null;
    try {
      target = googleTarget(new URL(decode(href)));
    } catch {
      /* lien inattendu */
    }
    if (target) entries.push({ title: decode(title), target });
  }
  return { title: decode(html.match(/<title>([^<]*)<\/title>/)?.[1] ?? 'Google Drive'), entries };
}

async function fetchGoogleFolder(id: string, dir: string, issues: string[], state = { files: 0 }, depth = 0, where = ''): Promise<string> {
  const { title, entries } = await listGoogleFolder(id);
  const queue: (() => Promise<void>)[] = [];
  for (const e of entries) {
    const shown = where ? `${where}/${e.title}` : e.title;
    if (e.target.kind === 'folder') {
      if (depth + 1 > MAX_DEPTH) issues.push(`${shown}: subfolder too deep, skipped`);
      else await fetchGoogleFolder(e.target.id, path.join(dir, safeName(e.title)), issues, state, depth + 1, shown);
      continue;
    }
    if (e.target.kind === 'file' && !isSupported(e.title)) {
      if (!/\.(png|jpe?g|gif|heic|webp|svg|mp4|mov|mp3|m4a|wav|zip)$/i.test(e.title)) issues.push(`${shown} skipped: unsupported format`);
      continue;
    }
    if (++state.files > MAX_FILES) throw new LinkError(`more than ${MAX_FILES} documents`);
    queue.push(() => fetchGoogleItem(e.target, dir, e.title).catch((err) => void issues.push(`${shown}: ${(err as Error).message}`)));
  }
  // 4 téléchargements en parallèle
  for (let i = 0; i < queue.length; i += 4) await Promise.all(queue.slice(i, i + 4).map((f) => f()));
  fs.mkdirSync(dir, { recursive: true });
  return title;
}

async function fetchGoogle(t: GTarget, dir: string, issues: string[]): Promise<{ label: string; files: number }> {
  if (t.kind === 'folder') {
    const state = { files: 0 };
    const label = await fetchGoogleFolder(t.id, dir, issues, state);
    return { label: safeName(label), files: state.files };
  }
  await fetchGoogleItem(t, dir);
  return { label: '', files: 1 };
}

// ---------------------------------------------------------------- synchronisation

function slugOf(url: string, provider: string): string {
  return `${provider}-${crypto.createHash('sha1').update(url).digest('hex').slice(0, 10)}`;
}

function readMeta(dir: string): Meta | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, '.lien.json'), 'utf8')) as Meta;
  } catch {
    return null;
  }
}

const fmtDate = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export type LinkKind = 'dropbox' | 'google' | 'local';

const isUrl = (entry: string) => /^https?:\/\//i.test(entry);
/** Chemin absolu d'une entrée locale (« ~/… » ou relatif au projet). */
export const localPath = (entry: string) => path.resolve(ROOT, entry.replace(/^~(?=$|\/)/, os.homedir()));

/** Chemin à enregistrer pour un dossier ou fichier choisi dans le Finder (« ~/… » dans le dossier personnel). */
export function toEntry(abs: string): string {
  const clean = abs.length > 1 ? abs.replace(/\/+$/, '') : abs;
  const home = os.homedir();
  return clean === home ? '~' : clean.startsWith(home + '/') ? `~${clean.slice(home.length)}` : clean;
}

/**
 * Service qui synchronise ce chemin sur le Mac (app Dropbox, Google Drive, OneDrive, iCloud Drive)
 * et chemin lisible depuis la racine de ce service, ex. « Google Drive (moi@gmail.com) › Mon Drive › RGPD ».
 */
export function localPlace(abs: string, home = os.homedir()): { lieu: string | null; chemin: string } {
  const rel = abs === home ? '' : abs.startsWith(home + '/') ? abs.slice(home.length + 1) : null;
  if (rel === null) return { lieu: null, chemin: abs };
  const parts = rel.split('/').filter(Boolean);
  const show = (name: string, rest: string[]) => ({ lieu: name.replace(/ \(.*\)$/, ''), chemin: [name, ...rest].join(' › ') });
  if (parts[0] === 'Library' && parts[1] === 'CloudStorage' && parts[2]) {
    const m = parts[2].match(/^(Dropbox|GoogleDrive|OneDrive|Box)(?:-(.+))?$/);
    if (m) {
      const name = { Dropbox: 'Dropbox', GoogleDrive: 'Google Drive', OneDrive: 'OneDrive', Box: 'Box' }[m[1]]!;
      return show(m[2] ? `${name} (${m[2]})` : name, parts.slice(3));
    }
  }
  if (parts[0] === 'Library' && parts[1] === 'Mobile Documents' && parts[2] === 'com~apple~CloudDocs') return show('iCloud Drive', parts.slice(3));
  if (parts[0] && /^Dropbox( \(.+\))?$/.test(parts[0])) return show('Dropbox', parts.slice(1));
  return { lieu: null, chemin: `~/${rel}` };
}

/** Type d'une entrée (lien Dropbox, lien Google, dossier ou fichier local), ou un message d'erreur. */
export function checkLink(entry: string): { kind: LinkKind } | { error: string } {
  if (!isUrl(entry)) {
    const p = localPath(entry);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(p);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES') {
        return { error: `${path.basename(p)}: macOS denied access. Allow the app that runs Dialog (Terminal, Claude…) in System Settings › Privacy & Security › Files and Folders` };
      }
      return { error: `${entry}: not found on this Mac (moved or renamed?)` };
    }
    if (!stat.isDirectory() && !isSupported(p)) return { error: `${path.basename(p)}: ${unsupportedReason(p)}` };
    return { kind: 'local' };
  }
  let u: URL;
  try {
    u = new URL(entry);
  } catch {
    return { error: `${entry}: invalid link` };
  }
  if (isDropbox(u)) return { kind: 'dropbox' };
  if (googleTarget(u)) return { kind: 'google' };
  return { error: `${entry.slice(0, 80)}: only Dropbox and Google Drive links (or a folder on this Mac) are supported` };
}

export interface LinkInfo {
  kind: LinkKind | null;
  label: string;
  /** Dossier ou fichier local : un seul fichier (ajouté avec « Ajouter des fichiers »). */
  fichier?: boolean;
  /** Dossier ou fichier local : service qui le synchronise (Dropbox, Google Drive…), sinon null. */
  lieu?: string | null;
  /** Dossier ou fichier local : chemin lisible. */
  chemin?: string;
  syncedAt?: string;
  files?: number;
}

/** Ce que l'on sait d'une entrée sans réseau : type, nom, emplacement, date de la dernière copie. */
export function describeLink(entry: string, cacheDir = LINKS_DIR()): LinkInfo {
  const c = checkLink(entry);
  if ('error' in c) return { kind: null, label: entry };
  if (c.kind === 'local') {
    const p = localPath(entry);
    return { kind: 'local', label: path.basename(p) || p, fichier: !fs.statSync(p).isDirectory(), ...localPlace(p) };
  }
  const meta = readMeta(path.join(cacheDir, slugOf(entry, c.kind)));
  return { kind: c.kind, label: meta?.label || (c.kind === 'dropbox' ? 'Dropbox' : 'Google Drive'), syncedAt: meta?.syncedAt, files: meta?.files };
}

/** Vrai si toutes les entrées sont lisibles sans réseau (dossiers locaux, ou liens déjà téléchargés). */
export function linksCached(entries: string[], cacheDir = LINKS_DIR()): boolean {
  return entries.every((e) => !isUrl(e) || !!describeLink(e, cacheDir).syncedAt);
}

// Un même lien peut être demandé deux fois en même temps (thème actualisé pendant son
// rafraîchissement en arrière-plan, deux thèmes qui partagent un dossier) : un seul téléchargement.
const inflight = new Map<string, Promise<SyncResult>>();

interface SyncResult {
  root?: DossierRoot;
  line?: string;
  issue?: string;
  issues?: string[];
}

async function download(entry: string, u: URL, provider: 'dropbox' | 'google', dest: string): Promise<SyncResult> {
  const tmp = `${dest}.tmp-${process.pid}`;
  const issues: string[] = [];
  const name = provider === 'dropbox' ? 'Dropbox' : 'Google Drive';
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    const { label, files } = provider === 'dropbox' ? await fetchDropbox(u, tmp) : await fetchGoogle(googleTarget(u)!, tmp, issues);
    const meta: Meta = { url: entry, label, syncedAt: new Date().toISOString(), files };
    fs.writeFileSync(path.join(tmp, '.lien.json'), JSON.stringify(meta, null, 2));
    fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(tmp, dest);
    return { root: { dir: dest, label: label || undefined }, line: `${name}${label ? ` “${label}”` : ''}: ${files} document(s) downloaded`, issues };
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    const msg = err instanceof LinkError ? err.message : `unexpected error (${(err as Error).message})`;
    const old = readMeta(dest);
    if (old) {
      return {
        root: { dir: dest, label: old.label || undefined },
        line: `${name}${old.label ? ` “${old.label}”` : ''}: using the copy from ${fmtDate(old.syncedAt)}`,
        issue: `${name}: ${msg} (using the copy from ${fmtDate(old.syncedAt)})`,
        issues,
      };
    }
    return { issue: `${name} (${entry.slice(0, 60)}…): ${msg}`, issues };
  }
}

/**
 * Télécharge (ou relit) chaque entrée. Ne lève jamais : les problèmes vont dans `issues`.
 * `refresh: false` : un lien déjà téléchargé est relu depuis le cache, sans réseau.
 */
export async function syncLinks(entries = readLinkFile(), cacheDir = LINKS_DIR(), opts: { refresh?: boolean } = {}): Promise<LinkSync> {
  const refresh = opts.refresh ?? true;
  const out: LinkSync = { roots: [], issues: [], report: [] };
  fs.mkdirSync(cacheDir, { recursive: true });

  const results = await Promise.all(
    entries.map(async (entry): Promise<SyncResult> => {
      const c = checkLink(entry);
      if ('error' in c) return { issue: c.error };
      if (c.kind === 'local') {
        const p = localPath(entry);
        const { lieu } = localPlace(p);
        const where = lieu ? `${lieu}, read in place` : 'read in place';
        if (fs.statSync(p).isDirectory()) return { root: { dir: p, label: path.basename(p) }, line: `folder ${path.basename(p)} (${where})` };
        return { root: { dir: path.dirname(p), files: [p] }, line: `file ${path.basename(p)} (${where})` };
      }
      const u = new URL(entry);
      const dest = path.join(cacheDir, slugOf(entry, c.kind));
      const old = readMeta(dest);
      if (!refresh && old) {
        const name = c.kind === 'dropbox' ? 'Dropbox' : 'Google Drive';
        return { root: { dir: dest, label: old.label || undefined }, line: `${name}${old.label ? ` “${old.label}”` : ''}: copy from ${fmtDate(old.syncedAt)}` };
      }
      let job = inflight.get(dest);
      if (!job) {
        job = download(entry, u, c.kind, dest).finally(() => inflight.delete(dest));
        inflight.set(dest, job);
      }
      return job;
    }),
  );

  for (const r of results) {
    if (r.root) out.roots.push(r.root);
    if (r.line) out.report.push(r.line);
    if (r.issue) out.issues.push(r.issue);
    if (r.issues) out.issues.push(...r.issues);
  }
  return out;
}

/**
 * Efface du cache les liens qui ne sont plus utilisés par aucun thème (les téléchargements
 * en cours d'un autre processus, dossiers « .tmp-<pid> », ne sont pas touchés).
 */
export function pruneLinkCache(used: string[], cacheDir = LINKS_DIR()): void {
  if (!fs.existsSync(cacheDir)) return;
  const keep = new Set<string>();
  for (const entry of used) {
    const c = checkLink(entry);
    if ('kind' in c && c.kind !== 'local') keep.add(slugOf(entry, c.kind));
  }
  for (const d of fs.readdirSync(cacheDir)) {
    if (!/\.tmp-\d+$/.test(d) && !keep.has(d)) fs.rmSync(path.join(cacheDir, d), { recursive: true, force: true });
  }
}
