import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describeLink, googleTarget, linksCached, localPlace, pruneLinkCache, syncLinks, toEntry } from '../src/server/docs/links.ts';
import { loadDossier } from '../src/server/dossier.ts';
import { makeZip } from './zip-helper.ts';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'liens-'));

test('liens Google reconnus', () => {
  const t = (u: string) => googleTarget(new URL(u));
  assert.deepEqual(t('https://drive.google.com/drive/folders/1AbC_d-9?usp=sharing'), { kind: 'folder', id: '1AbC_d-9' });
  assert.deepEqual(t('https://drive.google.com/drive/u/1/folders/XYZ'), { kind: 'folder', id: 'XYZ' });
  assert.deepEqual(t('https://drive.google.com/file/d/F1/view?usp=drive_link'), { kind: 'file', id: 'F1' });
  assert.deepEqual(t('https://drive.google.com/open?id=F2'), { kind: 'file', id: 'F2' });
  assert.deepEqual(t('https://docs.google.com/document/d/D1/edit#heading=h.1'), { kind: 'document', id: 'D1' });
  assert.deepEqual(t('https://docs.google.com/spreadsheets/u/0/d/S1/edit'), { kind: 'spreadsheets', id: 'S1' });
  assert.deepEqual(t('https://docs.google.com/presentation/d/P1/edit'), { kind: 'presentation', id: 'P1' });
  assert.equal(t('https://example.com/drive/folders/X'), null);
});

test('dossier Dropbox : archive décompressée, dossier racine retiré, chemins dangereux refusés, copie gardée hors ligne', async () => {
  const zip = makeZip({
    'Hexalis/offre.md': '# Offre\nPrix : 48 000 €',
    'Hexalis/annexes/notes.txt': 'Comité le 9 décembre',
    'Hexalis/photo.png': 'x',
    'Hexalis/.DS_Store': 'x',
    'Hexalis/../../evasion.txt': 'non',
    '__MACOSX/Hexalis/._offre.md': 'x',
  });
  const calls: string[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push(`${url} ${(init?.headers as Record<string, string>)['User-Agent']}`);
    return new Response(new Uint8Array(zip), { headers: { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="Hexalis.zip"' } });
  }) as typeof fetch;

  const cache = tmpDir();
  const link = 'https://www.dropbox.com/scl/fo/abc123/def456?rlkey=k&dl=0';
  const first = await syncLinks([link], cache);
  assert.match(calls[0], /dl=1/);
  assert.match(calls[0], /dialog\//);
  assert.deepEqual(first.issues, []);
  assert.equal(first.roots[0].label, 'Hexalis');
  const dir = first.roots[0].dir;
  const files = fs.readdirSync(dir, { recursive: true }).map(String).sort();
  assert.deepEqual(files, ['.lien.json', 'annexes', path.join('annexes', 'notes.txt'), 'offre.md']);
  assert.ok(!fs.existsSync(path.join(cache, '..', 'evasion.txt')));

  // Hors ligne : la copie précédente sert, avec un avertissement.
  globalThis.fetch = (async () => {
    throw new TypeError('fetch failed');
  }) as typeof fetch;
  const offline = await syncLinks([link], cache);
  assert.equal(offline.roots[0].dir, dir);
  assert.match(offline.issues[0], /network unavailable.*copy from/);
  assert.ok(fs.existsSync(path.join(dir, 'offre.md')));

  // Thème rouvert : la copie sert tout de suite, sans réseau ni avertissement.
  assert.ok(linksCached([link], cache));
  const fast = await syncLinks([link], cache, { refresh: false });
  assert.deepEqual(fast.issues, []);
  assert.equal(fast.roots[0].dir, dir);
  assert.match(fast.report[0], /Dropbox “Hexalis”: copy from/);

  // Deux demandes simultanées du même lien : un seul téléchargement.
  let downloads = 0;
  globalThis.fetch = (async () => {
    downloads++;
    await new Promise((r) => setTimeout(r, 30));
    return new Response(new Uint8Array(zip), { headers: { 'content-type': 'application/zip' } });
  }) as typeof fetch;
  const [a, b] = await Promise.all([syncLinks([link], cache), syncLinks([link], cache)]);
  assert.equal(downloads, 1);
  assert.deepEqual([a.issues, b.issues], [[], []]);
  assert.ok(fs.existsSync(path.join(dir, 'offre.md')));

  // Lien utilisé par aucun thème : sa copie est effacée.
  pruneLinkCache([link], cache);
  assert.equal(fs.readdirSync(cache).length, 1);
  pruneLinkCache([], cache);
  assert.deepEqual(fs.readdirSync(cache), []);
  assert.ok(!linksCached([link], cache));
});

test('lien Google non public : message explicite', async () => {
  globalThis.fetch = (async () =>
    new Response('<!DOCTYPE html><html><title>Connexion</title></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } })) as typeof fetch;
  const res = await syncLinks(['https://docs.google.com/document/d/D1/edit'], tmpDir());
  assert.equal(res.roots.length, 0);
  assert.match(res.issues[0], /not public/);
});

test('dossier local introuvable, fichier illisible refusé', async () => {
  const res = await syncLinks(['~/ce-dossier-nexiste-pas-123', 'package.json'], tmpDir());
  assert.match(res.issues[0], /not found/);
  assert.match(res.issues[1], /package\.json: unsupported format/);
});

test('fichiers ajoutés un par un : seul ce fichier est lu, une seule fois même s’il est aussi dans un dossier du thème', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'offre.md'), '# Offre\nPrix : 48 000 €');
  fs.writeFileSync(path.join(dir, 'autre.txt'), 'à ne pas lire');
  const file = path.join(dir, 'offre.md');
  const res = await syncLinks([file], tmpDir());
  assert.deepEqual(res.issues, []);
  assert.match(res.report[0], /^file offre\.md/);
  assert.equal(describeLink(file).fichier, true);
  const load = await loadDossier(res.roots);
  assert.deepEqual(load.docs.map((d) => d.name), ['offre.md']);

  const both = await syncLinks([dir, file], tmpDir());
  assert.deepEqual((await loadDossier(both.roots)).docs.map((d) => d.name).sort(), [`${path.basename(dir)}/autre.txt`, `${path.basename(dir)}/offre.md`]);

  fs.rmSync(file);
  const gone = await loadDossier(res.roots);
  assert.match(gone.issues[0], /offre\.md: file not found/);
});

test('dossiers synchronisés par Dropbox, Google Drive, iCloud : service reconnu, chemin lisible', () => {
  const home = '/Users/moi';
  assert.deepEqual(localPlace('/Users/moi/Library/CloudStorage/Dropbox/Clients/RGPD', home), { lieu: 'Dropbox', chemin: 'Dropbox › Clients › RGPD' });
  assert.deepEqual(localPlace('/Users/moi/Library/CloudStorage/GoogleDrive-moi@gmail.com/Mon Drive/CV', home), {
    lieu: 'Google Drive',
    chemin: 'Google Drive (moi@gmail.com) › Mon Drive › CV',
  });
  assert.deepEqual(localPlace('/Users/moi/Dropbox (Perso)/RGPD', home), { lieu: 'Dropbox', chemin: 'Dropbox › RGPD' });
  assert.equal(localPlace('/Users/moi/Library/Mobile Documents/com~apple~CloudDocs/Notes', home).lieu, 'iCloud Drive');
  assert.deepEqual(localPlace('/Users/moi/Documents/Entretiens', home), { lieu: null, chemin: '~/Documents/Entretiens' });
  assert.deepEqual(localPlace('/Volumes/Disque/Docs', home), { lieu: null, chemin: '/Volumes/Disque/Docs' });
  assert.equal(toEntry(path.join(os.homedir(), 'Dropbox', 'RGPD') + '/'), '~/Dropbox/RGPD');
  assert.equal(toEntry('/Volumes/Disque/Docs/'), '/Volumes/Disque/Docs');
});
