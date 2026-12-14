import fs from 'node:fs';
import path from 'node:path';
import type { UpdateInfo } from '../shared/protocol.ts';

/**
 * Version installée. `version.json` n'existe que dans les copies publiées (dépôt public, écrit par
 * `npm run release`) : la copie de développement n'en a pas, et ne vérifie donc rien.
 * Le même fichier sert à `npm run update` (`scripts/update.mjs`), qui en lit la liste des fichiers.
 */
export const VERSION_FILE = 'version.json';

export interface ReleaseNote {
  release: number;
  date: string;
  notes: string;
}

export interface ReleaseInfo {
  release: number;
  date: string;
  /** Dépôt public, « propriétaire/nom ». */
  repo: string;
  /** Les dernières versions, la plus récente d'abord. */
  history?: ReleaseNote[];
  /** Fichiers de la version (chemin → empreinte git), pour `npm run update`. */
  files?: Record<string, string>;
}

const REPO = /^[\w.-]+\/[\w.-]+$/;

function valid(v: unknown): v is ReleaseInfo {
  const r = v as ReleaseInfo;
  return !!r && Number.isInteger(r.release) && typeof r.repo === 'string' && REPO.test(r.repo);
}

export function readLocalRelease(root = process.cwd()): ReleaseInfo | null {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(path.join(root, VERSION_FILE), 'utf8'));
    return valid(v) ? v : null;
  } catch {
    return null;
  }
}

/** Dernière version publiée (le `version.json` du dépôt public), sinon null. */
export async function fetchLatestRelease(repo: string, fetchImpl: typeof fetch = fetch, timeoutMs = 8_000): Promise<ReleaseInfo | null> {
  const res = await fetchImpl(`https://raw.githubusercontent.com/${repo}/main/${VERSION_FILE}`, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'Cache-Control': 'no-cache' },
  });
  if (!res.ok) return null;
  const v: unknown = await res.json();
  return valid(v) ? v : null;
}

/** Compare la version installée à la dernière publiée ; null si à jour, hors ligne ou copie de développement. */
export async function checkForUpdate(opts: { root?: string; fetchImpl?: typeof fetch } = {}): Promise<UpdateInfo | null> {
  const local = readLocalRelease(opts.root);
  if (!local) return null;
  const latest = await fetchLatestRelease(local.repo, opts.fetchImpl).catch(() => null);
  if (!latest || latest.repo !== local.repo || latest.release <= local.release) return null;
  const notes = (latest.history ?? [])
    .filter((h) => h.release > local.release && typeof h.notes === 'string' && h.notes.trim())
    .map((h) => h.notes.trim());
  return { current: local.release, latest: latest.release, date: latest.date, notes, url: `https://github.com/${local.repo}` };
}
