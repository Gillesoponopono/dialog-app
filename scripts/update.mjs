#!/usr/bin/env node
// npm run update : installe la dernière version publiée de Dialog sans toucher à vos données
// (.env, themes/, sessions/, models/, prep/.cache/, node_modules/).
//
// - Copie téléchargée en ZIP depuis GitHub : télécharge la dernière version, remplace les fichiers
//   de Dialog, efface ceux qui n'existent plus. Les fichiers du thème de démo (prep/) que vous avez
//   modifiés sont gardés tels quels.
// - Copie clonée avec git : git pull.
// Puis npm install si les dépendances ont changé. Node seul, sans dépendance : marche même si
// node_modules est absent ou cassé.

import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION_FILE = 'version.json';
/** Jamais écrits ni effacés par la mise à jour. */
const KEEP = ['.env', '.git/', 'themes/', 'sessions/', 'models/', 'node_modules/', 'public/build/', 'prep/.cache/'];
/** Thème de démo : vos modifications sont gardées. */
const USER_EDITABLE = 'prep/';
const REPO = /^[\w.-]+\/[\w.-]+$/;

const say = (s = '') => console.log(s ? `  ${s}` : '');
function fail(msg) {
  console.error(`\n  ✗ ${msg}\n`);
  process.exit(1);
}

function readVersion(dir) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, VERSION_FILE), 'utf8'));
    return Number.isInteger(v.release) && typeof v.repo === 'string' && REPO.test(v.repo) ? v : null;
  } catch {
    return null;
  }
}

/** Empreinte git d'un fichier (comme `git hash-object`), null s'il n'existe pas. */
function blobHash(file) {
  let data;
  try {
    data = fs.readFileSync(file);
  } catch {
    return null;
  }
  return crypto.createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');
}

/** Chemin relatif sûr (ni absolu, ni « .. », ni dans les données de l'utilisateur). */
function safePath(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\\') || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) return false;
  if (rel.split('/').some((p) => p === '..' || p === '.' || p === '')) return false;
  if (rel === VERSION_FILE) return false;
  return !KEEP.some((k) => (k.endsWith('/') ? rel.startsWith(k) : rel === k));
}

function npmInstall() {
  say('Les dépendances ont changé : npm install…');
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund'], { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) fail('npm install a échoué. Relancez-le à la main dans ce dossier : npm install');
}

function done(release, notes) {
  say('');
  say(`✓ Dialog est à jour (version ${release}).`);
  for (const n of notes) say(`  · ${n}`);
  say('');
  say('Relancez Dialog : npm start');
  say('');
}

const newNotes = (v, after) => (v.history ?? []).filter((h) => h.release > after && h.notes).map((h) => h.notes);

// ------------------------------------------------------------------ copie clonée avec git

function updateWithGit(local) {
  const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  let origin = '';
  try {
    origin = git('remote', 'get-url', 'origin');
  } catch {}
  if (!local || !origin.toLowerCase().includes(local.repo.toLowerCase())) {
    fail('Ce dossier est la copie de développement de Dialog (pas une copie publiée) : utilisez git pull.');
  }
  const before = git('rev-parse', 'HEAD');
  say(`Recherche d'une nouvelle version sur https://github.com/${local.repo} (git)…`);
  const f = spawnSync('git', ['fetch', '--quiet', 'origin', 'main'], { cwd: ROOT, stdio: 'inherit' });
  if (f.status !== 0) fail(`Téléchargement impossible (voir ci-dessus). Vérifiez la connexion, ou téléchargez Dialog à nouveau : https://github.com/${local.repo}`);
  if (git('rev-parse', 'FETCH_HEAD') === before) {
    say(`Dialog est déjà à jour (version ${local.release}).`);
    say('');
    return;
  }

  // Mêmes règles que pour une copie ZIP : vos modifications du thème de démo (prep/) sont gardées,
  // celles des fichiers de Dialog sont mises de côté en .before-update. On les retire le temps du
  // temps de la mise à jour (pas de conflit possible), puis on les remet.
  const dirty = git('diff', '--name-only', '-z', 'HEAD').split('\0').filter(Boolean);
  const saved = new Map(dirty.map((rel) => [rel, fs.existsSync(path.join(ROOT, rel)) ? fs.readFileSync(path.join(ROOT, rel)) : null]));
  const putBack = (rel, data) => {
    const abs = path.join(ROOT, rel);
    if (data === null) fs.rmSync(abs, { force: true });
    else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, data);
    }
  };
  if (dirty.length) git('checkout', 'HEAD', '--', ...dirty);
  const r = spawnSync('git', ['merge', '--ff-only', '--quiet', 'FETCH_HEAD'], { cwd: ROOT, stdio: 'inherit' });
  if (r.status !== 0) {
    for (const [rel, data] of saved) putBack(rel, data);
    fail(`La mise à jour a échoué (voir ci-dessus) ; vos fichiers sont revenus tels quels. Sinon, téléchargez à nouveau Dialog : https://github.com/${local.repo}`);
  }
  const kept = [];
  const backups = [];
  for (const [rel, data] of saved) {
    if (rel.startsWith(USER_EDITABLE)) {
      putBack(rel, data);
      kept.push(rel);
    } else if (data !== null) {
      fs.writeFileSync(path.join(ROOT, `${rel}.before-update`), data);
      backups.push(rel);
    }
  }
  const after = git('rev-parse', 'HEAD');
  const now = readVersion(ROOT) ?? local;
  if (kept.length) say(`Gardés tels quels car modifiés par vous : ${kept.join(', ')}`);
  if (backups.length) say(`Remplacés (votre version est gardée en .before-update) : ${backups.join(', ')}`);
  const changed = git('diff', '--name-only', before, after).split('\n');
  if (changed.includes('package-lock.json') || changed.includes('package.json')) npmInstall();
  done(now.release, newNotes(now, local.release));
}

// ------------------------------------------------------------------ copie téléchargée (ZIP)

async function download(url, file) {
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}

async function updateFromArchive(local) {
  const base = `https://github.com/${local.repo}`;
  say(`Recherche d'une nouvelle version sur ${base}…`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dialog-update-'));
  try {
    const archive = path.join(tmp, 'dialog.tar.gz');
    try {
      // DIALOG_UPDATE_ARCHIVE : archive locale à la place du téléchargement (tests).
      if (process.env.DIALOG_UPDATE_ARCHIVE) fs.copyFileSync(process.env.DIALOG_UPDATE_ARCHIVE, archive);
      else await download(`https://codeload.github.com/${local.repo}/tar.gz/refs/heads/main`, archive);
    } catch (err) {
      fail(`Téléchargement impossible (${err.message}). Vérifiez la connexion, ou téléchargez Dialog à nouveau : ${base}`);
    }
    const out = path.join(tmp, 'x');
    fs.mkdirSync(out);
    execFileSync('tar', ['-xzf', archive, '-C', out]);
    const tops = fs.readdirSync(out);
    if (tops.length !== 1) fail('Archive inattendue.');
    const src = path.join(out, tops[0]);
    const next = readVersion(src);
    if (!next || next.repo !== local.repo || !next.files) fail('Archive inattendue (version.json manquant).');
    if (next.release <= local.release) {
      say(`Dialog est déjà à jour (version ${local.release}).`);
      say('');
      return;
    }
    apply(local, next, src);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function apply(local, next, src) {
  const oldFiles = local.files ?? {};
  const newFiles = next.files;
  const exec = new Set(next.executables ?? []);
  const kept = [];
  const backups = [];
  let written = 0;
  let removed = 0;

  // Vérifier toute l'archive avant d'écrire quoi que ce soit.
  for (const [rel, hash] of Object.entries(newFiles)) {
    if (safePath(rel) && blobHash(path.join(src, rel)) !== hash) fail(`Archive incomplète (${rel}). Réessayez dans quelques minutes.`);
  }

  for (const [rel, hash] of Object.entries(newFiles)) {
    if (!safePath(rel)) continue;
    const from = path.join(src, rel);
    const to = path.join(ROOT, rel);
    const current = blobHash(to);
    if (current === hash) continue;
    const editedByYou = current !== null && current !== oldFiles[rel];
    if (editedByYou && rel.startsWith(USER_EDITABLE)) {
      kept.push(rel);
      continue;
    }
    if (editedByYou) {
      fs.copyFileSync(to, `${to}.before-update`);
      backups.push(rel);
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    fs.chmodSync(to, exec.has(rel) ? 0o755 : 0o644);
    written++;
  }

  for (const [rel, hash] of Object.entries(oldFiles)) {
    if (rel in newFiles || !safePath(rel)) continue;
    const to = path.join(ROOT, rel);
    const current = blobHash(to);
    if (current === null) continue;
    if (current !== hash) {
      kept.push(rel);
      continue;
    }
    fs.rmSync(to);
    removed++;
    // Dossiers devenus vides.
    for (let d = path.dirname(to); d.startsWith(ROOT + path.sep); d = path.dirname(d)) {
      try {
        fs.rmdirSync(d);
      } catch {
        break;
      }
    }
  }

  const depsChanged = oldFiles['package-lock.json'] !== newFiles['package-lock.json'] || oldFiles['package.json'] !== newFiles['package.json'];
  if (depsChanged) npmInstall();
  // En dernier : une mise à jour interrompue sera reprise au prochain npm run update.
  fs.copyFileSync(path.join(src, VERSION_FILE), path.join(ROOT, VERSION_FILE));

  say(`${written} fichier(s) mis à jour, ${removed} supprimé(s).`);
  if (kept.length) say(`Gardés tels quels car modifiés par vous : ${kept.join(', ')}`);
  if (backups.length) say(`Remplacés (votre version est gardée en .before-update) : ${backups.join(', ')}`);
  done(next.release, newNotes(next, local.release));
}

// ------------------------------------------------------------------

process.chdir(ROOT);
say('');
const local = readVersion(ROOT);
if (fs.existsSync(path.join(ROOT, '.git'))) {
  updateWithGit(local);
} else if (!local) {
  fail('version.json manquant : impossible de savoir quelle version est installée. Téléchargez Dialog à nouveau depuis sa page GitHub.');
} else {
  await updateFromArchive(local);
}
