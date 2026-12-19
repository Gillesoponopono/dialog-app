import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// Tout se passe dans un dossier temporaire : les vrais thèmes (themes/) ne sont pas touchés.
// (Le lanceur de tests exécute chaque fichier dans son propre processus.)
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dialog-themes-'));
const docs = path.join(root, 'cv');
fs.mkdirSync(docs);
fs.writeFileSync(path.join(docs, 'cv-martin.md'), '# CV\nClaire Martin, 8 ans de data engineering chez Hexalis.');
process.chdir(root);
process.env.STT_ENGINE = 'mock';
process.env.AI_ENABLED = '0';
process.env.CARD_SEMANTIC = '0';

const T = await import('../src/server/themes.ts');
const { createApp } = await import('../src/server/app.ts');

after(() => fs.rmSync(root, { recursive: true, force: true }));

test('identifiant lisible tiré du nom', () => {
  assert.equal(T.slugify('RGPD — Conformité'), 'rgpd-conformite');
  assert.equal(T.slugify('  Entretien  '), 'entretien');
  assert.equal(T.slugify('???'), 'theme');
});

test('saisie vérifiée : nom obligatoire, liens Dropbox / Google / dossier local seulement', () => {
  assert.throws(() => T.createTheme({ nom: ' ', liens: [] }), /name/);
  assert.throws(() => T.createTheme({ nom: 'X', liens: ['https://example.com/docs'] }), /Dropbox and Google Drive/);
  assert.throws(() => T.createTheme({ nom: 'X', liens: ['~/dossier-qui-nexiste-pas-42'] }), /not found/);
  // Notes internes : 100 000 mots au plus (des mots, pas des caractères).
  assert.equal(T.validateInput({ nom: 'X', contexte: 'négociation '.repeat(100_000) }).contexte.length, 12 * 100_000 - 1);
  assert.throws(() => T.validateInput({ nom: 'X', contexte: 'mot '.repeat(100_001) }), /100,001 words, 100,000 at most/);
});

test('créer, lire, modifier et supprimer un thème', async () => {
  const t = T.createTheme({ nom: 'Entretien', liens: `${docs}\n${docs}\n`, contexte: 'Moi : recruteur. Eux : candidat.', termes: 'Hexalis, Claire Martin' });
  assert.equal(t.id, 'entretien');
  assert.deepEqual(t.liens, [docs]); // doublons et lignes vides retirés
  assert.throws(() => T.createTheme({ nom: 'entretien', liens: [] }), /already exists/);

  const loaded = await T.collectTheme(t, { refresh: false });
  assert.deepEqual(loaded.docs.map((d) => d.name), ['cv/cv-martin.md']); // préfixé par le nom du dossier connecté
  assert.equal(loaded.context, 'Moi : recruteur. Eux : candidat.');
  assert.deepEqual(loaded.keyterms, ['Hexalis', 'Claire Martin']);
  assert.match(loaded.report[0], /^folder cv \(read in place\)/);

  const rgpd = T.createTheme({ nom: 'RGPD', liens: [] });
  T.markUsed(rgpd.id);
  T.markUsed(t.id);
  assert.deepEqual(T.themeViews().slice(0, 2).map((v) => v.id), ['entretien', 'rgpd']); // le plus récent d'abord

  const edited = T.updateTheme(t.id, { nom: 'Entretiens', liens: [docs], contexte: '' });
  assert.equal(edited.nom, 'Entretiens');
  assert.ok(!fs.existsSync(path.join(edited.dir, 'contexte.md')));
  assert.throws(() => T.updateTheme(T.DEMO_ID, { nom: 'Autre', liens: [] }), /prep\//);

  T.removeTheme(rgpd.id);
  assert.equal(T.getTheme(rgpd.id), null);
  assert.equal(fs.readdirSync(path.join(root, 'themes', '.corbeille')).length, 1); // récupérable
  assert.equal(T.readEtat().usages.rgpd, undefined);
  assert.throws(() => T.removeTheme(T.DEMO_ID), /demo topic/);
});

async function request(port: number, method: string, url: string, opts: { body?: unknown; headers?: Record<string, string> } = {}): Promise<{ status: number; json: any }> {
  const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  const res = await fetch(`http://127.0.0.1:${port}${url}`, {
    method,
    body,
    headers: { Host: `localhost:${port}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...opts.headers },
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

/** Requête avec un en-tête Host choisi (fetch ne permet pas de le changer). */
function getWithHost(port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: '/api/themes', agent: false, headers: { Host: host } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode!));
      })
      .on('error', reject);
  });
}

test('API des thèmes : réservée à la page locale, refusée pendant un appel', async () => {
  const app = await createApp({ port: 0, quiet: true });
  try {
    const p = app.port;
    const list = await request(p, 'GET', '/api/themes');
    assert.equal(list.status, 200);
    assert.ok(list.json.themes.some((t: { id: string }) => t.id === 'demo'));

    // Un autre site ne peut ni lire (DNS rebinding) ni écrire (requête envoyée depuis sa page).
    assert.equal(await getWithHost(p, `evil.example:${p}`), 403);
    assert.equal((await request(p, 'POST', '/api/themes', { body: { nom: 'X' }, headers: { Origin: 'https://evil.example' } })).status, 403);
    assert.equal((await request(p, 'POST', '/api/themes', { headers: { 'Content-Type': 'text/plain' } })).status, 415);

    const created = await request(p, 'POST', '/api/themes', { body: { nom: 'Due diligence', liens: [docs] } });
    assert.equal(created.status, 201);
    assert.equal(created.json.actif, 'due-diligence');
    assert.equal(created.json.resume.docs, 1);
    assert.equal(app.shared.theme?.nom, 'Due diligence');
    assert.equal(T.readEtat().actif, 'due-diligence'); // rouvert au prochain démarrage

    const demo = await request(p, 'POST', '/api/themes/demo/activer', { body: {} });
    assert.equal(demo.status, 200);
    assert.equal(app.shared.theme?.id, 'demo');

    app.shared.activeCalls = 1; // un appel est en cours
    const refused = await request(p, 'POST', '/api/themes/due-diligence/activer', { body: {} });
    assert.equal(refused.status, 409);
    assert.match(refused.json.erreur, /current call/);
    assert.equal(app.shared.theme?.id, 'demo');
    app.shared.activeCalls = 0;

    assert.equal((await request(p, 'DELETE', '/api/themes/due-diligence', { body: {} })).status, 200);
    assert.equal((await request(p, 'POST', '/api/themes/inconnu/activer', { body: {} })).status, 404);
  } finally {
    await app.close();
  }
});

test('rôle de l’utilisateur : retenu par thème, appliqué tout de suite au thème actif, refusé pendant un appel', async () => {
  const app = await createApp({ port: 0, quiet: true });
  try {
    const p = app.port;
    await request(p, 'POST', '/api/themes/demo/activer', { body: {} });
    assert.equal(app.shared.theme?.role.id, 'libre');
    assert.equal(app.shared.theme?.role.label, 'Not specified');
    assert.ok(Array.isArray(app.shared.theme?.documents));

    const ok = await request(p, 'PUT', '/api/themes/demo/role', { body: { id: 'investisseur', precision: 'Fonds seed, ticket 1 M€' } });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json.role, { id: 'investisseur', precision: 'Fonds seed, ticket 1 M€' });
    assert.equal(app.shared.theme?.role.label, 'Investor (VC)'); // statut à jour sans relire les dossiers
    assert.deepEqual(T.readRole('demo'), { id: 'investisseur', precision: 'Fonds seed, ticket 1 M€' });
    assert.equal(T.readRole('autre-theme').id, 'libre');

    assert.equal((await request(p, 'PUT', '/api/themes/demo/role', { body: { id: 'pirate' } })).status, 400);
    assert.equal((await request(p, 'PUT', '/api/themes/demo/role', { body: { id: 'autre', precision: '' } })).status, 400);
    assert.equal((await request(p, 'PUT', '/api/themes/inconnu/role', { body: { id: 'candidat' } })).status, 404);
    assert.equal((await request(p, 'PUT', '/api/themes/demo/role', { body: { id: 'candidat' }, headers: { Origin: 'https://evil.example' } })).status, 403);

    app.shared.activeCalls = 1;
    const refused = await request(p, 'PUT', '/api/themes/demo/role', { body: { id: 'candidat' } });
    assert.equal(refused.status, 409);
    assert.equal(T.readRole('demo').id, 'investisseur');
    app.shared.activeCalls = 0;

    // Rouvert plus tard : le rôle revient avec le thème.
    await request(p, 'POST', '/api/themes/demo/activer', { body: {} });
    assert.equal(app.shared.theme?.role.id, 'investisseur');
  } finally {
    await app.close();
  }
});

test('fiches d\'un thème : écrire, retirer (commentaires gardés), API de relecture', async () => {
  const P = await import('../src/server/prep-cards.ts');
  const t = T.createTheme({ nom: 'Fiches test', liens: [docs] });
  const yaml = `# Brouillon à relire\n\n- id: salaire\n  declencheurs: ["quel salaire"]\n  reponse: "La fourchette est de 58 à 66 k€."\n  faits: []\n  source: cv/fiche.md\n\n- id: teletravail\n  declencheurs: ["télétravail"]\n  reponse: "Deux jours par semaine."\n  faits: []\n  source: cv/fiche.md\n`;
  P.writeCards(t, yaml, { replace: true });
  P.writeCards(t, yaml, { replace: true }); // la seconde écriture garde une copie de la première
  assert.equal(fs.readdirSync(t.dir).filter((f) => f.endsWith('.bak.yaml')).length, 1);
  assert.ok(P.removeCard(t, 'salaire'));
  assert.ok(!P.removeCard(t, 'inconnue'));
  const left = fs.readFileSync(path.join(t.dir, 'arguments.yaml'), 'utf8');
  assert.match(left, /# Brouillon à relire/);
  assert.doesNotMatch(left, /salaire/);
  assert.match(left, /teletravail/);
  assert.ok(P.estimateCost({ docs: [{ name: 'a', text: 'x'.repeat(22_000) }] as never, context: '' }) > 0.1);

  const app = await createApp({ port: 0, quiet: true });
  try {
    const p = app.port;
    const view = await request(p, 'GET', `/api/themes/${t.id}/fiches`);
    assert.equal(view.status, 200, JSON.stringify(view.json));
    assert.deepEqual(view.json.fiches.map((f: { id: string }) => f.id), ['teletravail']);
    assert.equal(view.json.docs, 1);
    const removed = await request(p, 'DELETE', `/api/themes/${t.id}/fiches/teletravail`, { body: {} });
    assert.equal(removed.status, 200, JSON.stringify(removed.json));
    assert.deepEqual(removed.json.fiches, []);
    // Sans clé Anthropic : refus clair ; le thème de démo se gère en ligne de commande.
    const noKey = await request(p, 'POST', `/api/themes/${t.id}/fiches`, { body: {} });
    assert.equal(noKey.status, 400);
    assert.match(noKey.json.erreur, /ANTHROPIC_API_KEY/);
    assert.equal((await request(p, 'POST', '/api/themes/demo/fiches', { body: {} })).status, 403);
    assert.equal(app.shared.cardJob, null);
  } finally {
    await app.close();
  }
});

test('+ Ajouter : fenêtre du Finder (simulée), annulation, une seule fenêtre à la fois, lien collé vérifié', async () => {
  const big = path.join(root, 'immense');
  fs.mkdirSync(big);
  for (let i = 0; i < 301; i++) fs.writeFileSync(path.join(big, `note-${i}.txt`), 'x');
  const cvFile = path.join(docs, 'cv-martin.md');
  let answer: string[] = [];
  let release: () => void = () => {};
  const asked: string[] = [];
  const picker = async (kind: string, prompt: string) => {
    asked.push(`${kind} : ${prompt}`);
    if (kind === 'fichiers' && answer.length === 0) await new Promise<void>((r) => (release = r)); // fenêtre laissée ouverte
    return answer;
  };
  const app = await createApp({ port: 0, quiet: true, picker });
  try {
    const p = app.port;
    answer = [docs + '/', cvFile];
    const picked = await request(p, 'POST', '/api/sources/choisir', { body: { type: 'dossier', theme: 'Entretien' } });
    assert.equal(picked.status, 200);
    assert.match(asked[0], /^dossier : Folder for the topic “Entretien”/);
    const [folder, file] = picked.json.sources;
    assert.equal(folder.lien, docs); // barre finale retirée
    assert.equal(folder.kind, 'local');
    assert.equal(folder.fichier, false);
    assert.equal(folder.files, 1);
    assert.equal(file.fichier, true);
    assert.equal(file.label, 'cv-martin.md');

    answer = [big];
    const tooBig = await request(p, 'POST', '/api/sources/choisir', { body: { type: 'dossier' } });
    assert.match(tooBig.json.sources[0].erreur, /more than 300 documents/);
    assert.throws(() => T.createTheme({ nom: 'Immense', liens: [big] }), /subfolder/);

    // Annuler dans le Finder : aucune entrée. Pendant qu'une fenêtre est ouverte, un second clic est refusé.
    answer = [];
    const waiting = request(p, 'POST', '/api/sources/choisir', { body: { type: 'fichiers' } });
    await new Promise((r) => setTimeout(r, 50));
    const second = await request(p, 'POST', '/api/sources/choisir', { body: { type: 'dossier' } });
    assert.equal(second.status, 409);
    assert.match(second.json.erreur, /already open/);
    release();
    assert.deepEqual((await waiting).json.sources, []);

    assert.equal((await request(p, 'POST', '/api/sources/choisir', { body: { type: 'autre' } })).status, 400);
    assert.equal((await request(p, 'POST', '/api/sources/choisir', { body: { type: 'dossier' }, headers: { Origin: 'https://evil.example' } })).status, 403);

    const checked = await request(p, 'POST', '/api/sources/verifier', { body: { liens: ['https://example.com/x', 'https://drive.google.com/drive/folders/ABC'] } });
    assert.match(checked.json.sources[0].erreur, /Dropbox and Google Drive/);
    assert.equal(checked.json.sources[1].kind, 'google');
    assert.equal(checked.json.sources[1].erreur, undefined);

    // Le thème enregistre dossiers et fichiers ; la liste des thèmes les décrit.
    const created = await request(p, 'POST', '/api/themes', { body: { nom: 'Recrutement', liens: [folder.lien, file.lien] } });
    assert.equal(created.status, 201);
    assert.equal(created.json.resume.docs, 1); // le CV n'est lu qu'une fois
    const view = created.json.themes.find((t: { id: string }) => t.id === 'recrutement');
    assert.deepEqual(view.sources.map((s: { lien: string; fichier: boolean }) => [s.lien, s.fichier]), [[docs, false], [cvFile, true]]);
  } finally {
    await app.close();
  }
});

test('lire un document du sujet actif ; ouvrir le dossier d’un appel enregistré (seulement dans sessions/)', async () => {
  const opened: string[] = [];
  const app = await createApp({ port: 0, quiet: true, reveal: (dir) => opened.push(dir) });
  try {
    const p = app.port;
    const created = await request(p, 'POST', '/api/themes', { body: { nom: 'Lecture', liens: [docs] } });
    assert.equal(created.status, 201);
    const doc = await request(p, 'GET', '/api/themes/lecture/documents/0');
    assert.equal(doc.status, 200);
    assert.match(doc.json.name, /cv-martin\.md$/);
    assert.match(doc.json.text, /Claire Martin/);
    assert.equal((await request(p, 'GET', '/api/themes/lecture/documents/7')).status, 404);
    assert.equal((await request(p, 'GET', '/api/themes/lecture/documents/-1')).status, 404);
    assert.equal((await request(p, 'GET', '/api/themes/demo/documents/0')).status, 404); // pas le sujet actif

    const saved = path.join(root, 'sessions', '2026-12-10T09-41-12');
    fs.mkdirSync(saved, { recursive: true });
    assert.equal((await request(p, 'POST', '/api/sessions/ouvrir', { body: { dossier: saved } })).status, 200);
    assert.deepEqual(opened, [fs.realpathSync(saved)]);
    for (const dossier of [docs, path.join(root, 'sessions', '..', 'cv'), path.join(root, 'sessions', 'absent'), 42]) {
      assert.equal((await request(p, 'POST', '/api/sessions/ouvrir', { body: { dossier } })).status, 404);
    }
    assert.equal((await request(p, 'POST', '/api/sessions/ouvrir', { body: { dossier: saved }, headers: { Origin: 'https://evil.example' } })).status, 403);
    assert.equal(opened.length, 1);
  } finally {
    await app.close();
  }
});

test('enregistrer sans attendre : réponse tout de suite, documents lus ensuite, résultat annoncé', async () => {
  const app = await createApp({ port: 0, quiet: true });
  const messages: string[] = [];
  app.shared.listeners.add((msg) => {
    if (msg?.type === 'info' || msg?.type === 'error') messages.push(msg.message);
  });
  try {
    const p = app.port;
    const created = await request(p, 'POST', '/api/themes?background=1', { body: { nom: 'Arrière-plan', liens: [docs] } });
    assert.equal(created.status, 201);
    assert.equal(created.json.loading, true);
    assert.equal(created.json.resume, null);
    assert.equal(app.shared.themeLoading, 'Arrière-plan'); // l'en-tête affiche « Loading… »
    for (let i = 0; i < 100 && app.shared.theme?.id !== 'arriere-plan'; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(app.shared.theme?.id, 'arriere-plan');
    assert.equal(app.shared.themeLoading, null);
    assert.match(messages.at(-1) ?? '', /^Loaded “Arrière-plan”: 1 document, ~[\d,]+ tokens\.$/);
    assert.deepEqual(app.shared.theme?.google, []);

    const missing = await request(p, 'POST', '/api/themes/nope/activer?background=1', { body: {} });
    assert.equal(missing.status, 404);
    const google = await request(p, 'POST', '/api/themes/arriere-plan/google', { body: {} });
    assert.deepEqual(google.json, { got: [], missing: [] }); // aucun Google Doc privé : rien à ouvrir
  } finally {
    await app.close();
  }
});
