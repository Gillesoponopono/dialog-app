// npm run release -- "Ce qui change"   (copie de développement seulement)
//
// Publie l'état de `main` dans le dépôt public, en un seul commit par version : l'historique de
// développement (branches, anciens commits) n'y est jamais envoyé. Ajoute un version.json
// (numéro, date, nouveautés, empreinte de chaque fichier) que lisent la vérification au démarrage
// de Dialog et `npm run update`.
//
//   --dry-run   prépare la version et l'affiche, sans rien envoyer.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PUBLIC_REPO = process.env.RELEASE_REPO || 'Gillesoponopono/dialog-app';
/** RELEASE_URL : autre destination (un dépôt local pour les tests). */
const PUBLIC_URL = process.env.RELEASE_URL || `https://github.com/${PUBLIC_REPO}.git`;
/** Fichiers de développement qui ne sont pas publiés. */
const EXCLUDE = ['.claude'];
const VERSION_FILE = 'version.json';
const HISTORY = 30;

interface Version {
  release: number;
  date: string;
  repo: string;
  history: { release: number; date: string; notes: string }[];
  files: Record<string, string>;
  executables: string[];
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const notes = args.filter((a) => a !== '--dry-run').join(' ').trim();

function fail(msg: string): never {
  console.error(`\n  ✗ ${msg}\n`);
  process.exit(1);
}

const git = (gitArgs: string[], opts: { env?: NodeJS.ProcessEnv; input?: string } = {}) =>
  execFileSync('git', gitArgs, { encoding: 'utf8', env: opts.env ?? process.env, input: opts.input, stdio: ['pipe', 'pipe', 'pipe'] }).trim();

if (fs.existsSync(VERSION_FILE)) fail('Ce dossier est une copie publiée : publiez depuis la copie de développement.');
if (!notes) fail('Indiquez ce qui change, par exemple : npm run release -- "Les longs documents deviennent des éléments clés"');

// main doit être celui de GitHub (fusionné, poussé).
git(['fetch', '--quiet', 'origin', 'main']);
if (git(['rev-parse', 'main']) !== git(['rev-parse', 'origin/main'])) fail('main local et origin/main diffèrent : poussez ou mettez à jour main avant de publier.');

// Version précédente (aucune si le dépôt public est vide).
let parent: string | null = null;
let previous: Version | null = null;
try {
  git(['fetch', '--quiet', PUBLIC_URL, 'main']);
  parent = git(['rev-parse', 'FETCH_HEAD']);
  previous = JSON.parse(git(['show', `${parent}:${VERSION_FILE}`])) as Version;
} catch (err) {
  const msg = (err as { stderr?: string }).stderr ?? String(err);
  if (!/couldn't find remote ref|does not exist|not a valid object/i.test(msg)) fail(`Lecture du dépôt public impossible : ${msg.trim()}`);
}

// Arbre publié : celui de main, sans les fichiers de développement, plus version.json.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dialog-release-'));
try {
  publish({ ...process.env, GIT_INDEX_FILE: path.join(tmp, 'index') });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

function publish(env: NodeJS.ProcessEnv): void {
  git(['read-tree', 'main'], { env });
  for (const p of EXCLUDE) git(['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', p], { env });
  const files: Record<string, string> = {};
  const executables: string[] = [];
  for (const line of git(['ls-files', '-s', '-z'], { env }).split('\0').filter(Boolean)) {
    const [meta, file] = line.split('\t');
    const [mode, hash] = meta.split(' ');
    if (mode === '120000') fail(`Lien symbolique non pris en charge : ${file}`);
    files[file] = hash;
    if (mode === '100755') executables.push(file);
  }
  if (VERSION_FILE in files) fail(`${VERSION_FILE} ne doit pas être suivi par git dans la copie de développement.`);

  const same =
    previous &&
    JSON.stringify(Object.entries(previous.files).sort()) === JSON.stringify(Object.entries(files).sort()) &&
    JSON.stringify([...(previous.executables ?? [])].sort()) === JSON.stringify([...executables].sort());
  if (same) {
    console.log(`\n  Rien de nouveau depuis la version ${previous!.release} : rien à publier.\n`);
    return;
  }

  const release = (previous?.release ?? 0) + 1;
  const d = new Date();
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const version: Version = {
    release,
    date,
    repo: PUBLIC_REPO,
    history: [{ release, date, notes }, ...(previous?.history ?? [])].slice(0, HISTORY),
    files,
    executables,
  };
  const blob = git(['hash-object', '-w', '--stdin'], { input: JSON.stringify(version, null, 2) + '\n' });
  git(['update-index', '--add', '--cacheinfo', `100644,${blob},${VERSION_FILE}`], { env });
  const tree = git(['write-tree'], { env });
  const commit = git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', `Version ${release} : ${notes}`]);

  const changed = previous ? Object.keys(files).filter((f) => previous!.files[f] !== files[f]).length : Object.keys(files).length;
  const gone = previous ? Object.keys(previous.files).filter((f) => !(f in files)).length : 0;
  console.log(`\n  Version ${release} (${date}) : ${Object.keys(files).length} fichiers, ${changed} nouveau(x) ou modifié(s), ${gone} supprimé(s).`);
  console.log(`  « ${notes} »`);
  if (dryRun) {
    console.log(`  --dry-run : rien n'est envoyé (commit préparé ${commit.slice(0, 7)}).\n`);
    return;
  }
  git(['push', '--quiet', PUBLIC_URL, `${commit}:refs/heads/main`]);
  console.log(`  ✓ Publiée : https://github.com/${PUBLIC_REPO}\n`);
}
