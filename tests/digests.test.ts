import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Synthèses des longs documents et extraits du texte complet. Aucune requête à Claude :
// un faux rédacteur remplace le modèle. Tout se passe dans un dossier temporaire.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dialog-digests-'));
process.chdir(root);
process.env.STT_ENGINE = 'mock';
process.env.AI_ENABLED = '0';
process.env.CARD_SEMANTIC = '0';
process.env.DIGEST_MIN_TOKENS = '2000';

const D = await import('../src/server/ai/digests.ts');
const { PassageIndex, chunkText } = await import('../src/server/ai/passages.ts');
const { buildSystemPrompt, buildUserMessage } = await import('../src/server/ai/prompt.ts');
const { estimateTokens } = await import('../src/server/dossier.ts');
const { countWords } = await import('../src/server/notes.ts');
const { createApp } = await import('../src/server/app.ts');

after(() => fs.rmSync(root, { recursive: true, force: true }));

/** Long document de test : des paragraphes de remplissage, et quelques faits précis. */
function longText(seed: string, paragraphs = 120): string {
  const out: string[] = [];
  for (let i = 0; i < paragraphs; i++) {
    out.push(`Section ${i} du ${seed}. Le présent paragraphe décrit le contexte général du projet, les équipes concernées et le calendrier prévisionnel de déploiement.`);
    if (i === 37) out.push('Article 12 — Pénalités de retard : 0,5 % du montant par semaine, plafonnées à 8 %, versées au client Hexalis.');
    if (i === 81) out.push('Le chiffre d’affaires 2024 de Norvane atteint 2 340 000 euros, en hausse de 18 %.');
  }
  return out.join('\n\n');
}

const fakeSummarizer = (calls: string[]) => async (doc: { name: string; text: string }) => {
  calls.push(doc.name);
  return { text: `- Synthèse de ${doc.name}\n- Pénalités : 0,5 % par semaine, plafond 8 %`, usd: 0.01 };
};

test('extraits : découpage aux paragraphes, recherche par mots rares, rien pour une phrase vague', () => {
  const text = longText('cahier des charges');
  const chunks = chunkText(text);
  assert.ok(chunks.length > 10);
  assert.ok(chunks.every((c) => c.length <= 1500));
  assert.equal(chunks.join('').replace(/\s/g, ''), text.replace(/\s/g, '')); // rien de perdu

  const index = new PassageIndex([{ name: 'cdc.pdf', text }]);
  const hits = index.search('Et pour les pénalités de retard, quel est le plafond ?');
  assert.ok(hits.length >= 1 && hits.length <= 3);
  assert.equal(hits[0].name, 'cdc.pdf');
  assert.match(hits[0].text, /Pénalités de retard : 0,5 %/);
  assert.deepEqual(index.search('bonjour'), []); // un seul mot : pas d'extrait
  assert.deepEqual(index.search('météo plage vacances soleil'), []); // aucun mot du document
  assert.equal(index.search('pénalités retard plafond', 0).length, 0);
});

test('très long document : découpé en parties pour la synthèse, sans rien perdre', () => {
  const text = longText('rapport', 600);
  const parts = D.splitForDigest(text, 5000);
  assert.ok(parts.length >= 2);
  assert.ok(parts.every((p) => estimateTokens(p) <= 5000 * 1.1));
  assert.equal(parts.join(''), text);
  assert.deepEqual(D.splitForDigest('court', 5000), ['court']);
});

test('synthèses : seulement les longs documents, gardées en cache, refaites si le document change', async () => {
  const dir = path.join(root, 'cache-a');
  const long = { name: 'Vendors/cdc.pdf', text: longText('cahier des charges') };
  const short = { name: 'notes.md', text: 'Rendez-vous le 12 mars avec Hexalis.' };
  assert.ok(estimateTokens(long.text) >= 2000 && estimateTokens(short.text) < 2000);

  const calls: string[] = [];
  const progress: string[] = [];
  const first = await D.makeDigests([long, short], { dir, summarize: fakeSummarizer(calls), onProgress: (d, t) => progress.push(`${d}/${t}`) });
  assert.deepEqual(calls, ['Vendors/cdc.pdf']);
  assert.deepEqual(Object.keys(first.digests), ['Vendors/cdc.pdf']);
  assert.equal(first.made, 1);
  assert.equal(first.usd, 0.01);
  assert.deepEqual(progress, ['0/1', '1/1']);

  const again = await D.makeDigests([long, short], { dir, summarize: fakeSummarizer(calls) });
  assert.equal(again.made, 0);
  assert.equal(again.reused, 1);
  assert.equal(calls.length, 1); // lue dans le cache, sans requête
  assert.deepEqual(D.missingDigests([long, short], { dir }), []);

  const changed = { ...long, text: `${long.text}\n\nAvenant n° 2 signé le 3 décembre.` };
  assert.equal(D.missingDigests([changed], { dir }).length, 1);
  assert.equal((await D.makeDigests([changed], { dir, cachedOnly: true })).made, 0); // aucune requête
  await D.makeDigests([changed], { dir, summarize: fakeSummarizer(calls) });
  assert.equal(calls.length, 2);

  const failing = await D.makeDigests([{ name: 'autre.pdf', text: longText('contrat') }], {
    dir,
    summarize: async () => {
      throw new Error('overloaded');
    },
  });
  assert.deepEqual(failing.digests, {});
  assert.deepEqual(failing.failed, ['autre.pdf: overloaded']);
});

test('prompt : la synthèse remplace le texte complet ; les extraits vont dans le message', () => {
  const long = { name: 'cdc.pdf', text: longText('cahier des charges') };
  const short = { name: 'notes.md', text: 'Rendez-vous le 12 mars.' };
  const system = buildSystemPrompt({ context: '', docs: [long, short], bankYaml: '', digests: { 'cdc.pdf': '- Pénalités : 0,5 % par semaine' } });
  assert.match(system, /<document source="cdc.pdf" synthese="oui">\n- Pénalités : 0,5 % par semaine\n<\/document>/);
  assert.match(system, /<document source="notes.md">\nRendez-vous le 12 mars.\n<\/document>/);
  assert.doesNotMatch(system, /Section 12 du cahier/);
  assert.ok(estimateTokens(system) < 2500);

  const msg = buildUserMessage({ summary: '', transcript: 'Eux : et les pénalités ?', lastUtterance: 'et les pénalités ?', passages: [{ name: 'cdc.pdf', text: 'Article 12 — Pénalités…' }] });
  assert.match(msg, /<extraits_documents>\n<extrait source="cdc.pdf">\nArticle 12 — Pénalités…\n<\/extrait>\n<\/extraits_documents>/);
  assert.doesNotMatch(buildUserMessage({ summary: '', transcript: '', lastUtterance: 'ok' }), /extraits/);
});

async function request(port: number, method: string, url: string, body?: unknown): Promise<{ status: number; json: any }> {
  const data = body === undefined ? undefined : JSON.stringify(body);
  const res = await fetch(`http://127.0.0.1:${port}${url}`, {
    method,
    body: data,
    headers: { Host: `localhost:${port}`, ...(data ? { 'Content-Type': 'application/json' } : {}) },
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 15));
};

test('sujet : longs documents résumés au chargement, synthèse lisible dans la page, extraits prêts', async () => {
  const folder = path.join(root, 'fournisseur');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'cahier-des-charges.md'), longText('cahier des charges'));
  fs.writeFileSync(path.join(folder, 'notes.md'), 'Rendez-vous le 12 mars avec Hexalis.');
  const calls: string[] = [];
  const app = await createApp({ port: 0, quiet: true, summarizer: fakeSummarizer(calls) });
  const messages: string[] = [];
  app.shared.listeners.add((msg) => {
    if (msg?.type === 'info') messages.push(msg.message);
  });
  try {
    const p = app.port;
    const created = await request(p, 'POST', '/api/themes?background=1', { nom: 'Fournisseur', liens: [folder] });
    assert.equal(created.status, 201);
    await until(() => app.shared.theme?.id === 'fournisseur');
    assert.deepEqual(calls, ['fournisseur/cahier-des-charges.md']);
    assert.deepEqual(app.shared.theme?.summaries, ['fournisseur/cahier-des-charges.md']);
    assert.equal(app.shared.themeStep, null);
    assert.ok(app.shared.passages && app.shared.passages.size > 5);
    assert.match(messages.at(-1) ?? '', /^Loaded “Fournisseur”: 2 documents, ~[\d,]+ tokens · 1 long document replaced by key points, 1 summarized now for ~\$0\.01\.$/);
    const tokens = Number(/~([\d,]+) tokens/.exec(messages.at(-1)!)![1].replace(/,/g, ''));
    assert.ok(tokens < 2000, `prompt ~${tokens} tokens`); // le texte complet en ferait plus de 6 000

    const docs = app.shared.theme!.documents;
    const n = docs.indexOf('fournisseur/cahier-des-charges.md');
    const doc = await request(p, 'GET', `/api/themes/fournisseur/documents/${n}`);
    assert.match(doc.json.digest, /^- Synthèse de fournisseur\/cahier-des-charges.md/);
    assert.match(doc.json.text, /Pénalités de retard/); // le texte complet reste lisible
    const note = await request(p, 'GET', `/api/themes/fournisseur/documents/${docs.indexOf('fournisseur/notes.md')}`);
    assert.equal(note.json.digest, undefined);

    // Recharger : la synthèse vient du cache, aucune nouvelle requête.
    await request(p, 'POST', '/api/themes/fournisseur/actualiser', {});
    assert.equal(calls.length, 1);
  } finally {
    await app.close();
  }

  // Redémarrage avec un document modifié : le sujet est prêt tout de suite (début du texte
  // seulement), la synthèse est refaite en arrière-plan, puis le sujet est reconstruit avec elle.
  fs.appendFileSync(path.join(folder, 'cahier-des-charges.md'), '\n\nAvenant n° 2 signé le 3 décembre.');
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const slow = async (doc: { name: string; text: string }) => {
    await gate;
    return fakeSummarizer(calls)(doc);
  };
  const app2 = await createApp({ port: 0, quiet: true, theme: 'fournisseur', summarizer: slow });
  try {
    assert.equal(app2.shared.theme?.id, 'fournisseur');
    assert.deepEqual(app2.shared.theme?.summaries, []);
    assert.equal(app2.shared.themeStep, 'summarizing 0/1');
    assert.equal(app2.shared.themeLoading, null); // un appel peut commencer
    release();
    await until(() => (app2.shared.theme?.summaries.length ?? 0) > 0);
    assert.deepEqual(app2.shared.theme?.summaries, ['fournisseur/cahier-des-charges.md']);
    await until(() => app2.shared.themeStep === null);
    assert.equal(app2.shared.themeStep, null);
    assert.equal(calls.length, 2);
  } finally {
    await app2.close();
  }
});

test('notes internes de 100 000 mots : début en entier, éléments clés, passages ; notes courtes inchangées', async () => {
  const filler = (i: number) => `Paragraphe ${i} : compte rendu ordinaire de la réunion hebdomadaire avec les équipes du projet.`; // 15 mots
  const paragraphs = Array.from({ length: 6_600 }, (_, i) => filler(i));
  paragraphs[0] = 'Objectif : signer avec Hexalis avant la fin du trimestre.';
  paragraphs[4_000] = 'Clause de réversibilité : Norvane restitue les archives sous 45 jours ouvrés.';
  const notes = paragraphs.join('\n\n');
  const words = countWords(notes);
  assert.ok(words > 95_000 && words <= 100_000, `${words} mots`);

  const calls: string[] = [];
  const app = await createApp({ port: 0, quiet: true, summarizer: fakeSummarizer(calls) });
  try {
    const p = app.port;
    const created = await request(p, 'POST', '/api/themes?background=1', { nom: 'Longues notes', liens: [], contexte: notes });
    assert.equal(created.status, 201);
    await until(() => app.shared.theme?.id === 'longues-notes');
    const t = app.shared.theme!;
    assert.deepEqual(calls, ['Internal notes']);
    assert.deepEqual(t.documents, ['Internal notes']);
    assert.deepEqual(t.summaries, ['Internal notes']);
    assert.ok(t.tokens < 15_000, `prompt ~${t.tokens} jetons`); // en entier : plus de 280 000
    assert.match(t.contexte, /^Objectif : signer avec Hexalis/);
    assert.match(t.contexte, /the full text is the document “Internal notes”, internal too\]$/);
    const hit = app.shared.passages!.search('Et pour la réversibilité, les archives sont restituées quand ?')[0];
    assert.match(hit.text, /45 jours ouvrés/); // un détail du milieu des notes remonte
    const doc = await request(p, 'GET', '/api/themes/longues-notes/documents/0');
    assert.equal(doc.json.text, notes); // rien de perdu
    const list = await request(p, 'GET', '/api/themes');
    assert.equal(list.json.themes.find((x: any) => x.id === 'longues-notes').contexte, notes);

    // Notes courtes : envoyées en entier, aucun document ajouté, aucune synthèse.
    const short = 'Objectif : signer. '.repeat(1_000).trim();
    assert.ok(short.length <= 20_000);
    await request(p, 'PUT', '/api/themes/longues-notes', { nom: 'Longues notes', liens: [], contexte: short });
    await until(() => app.shared.theme?.contexte === short);
    assert.equal(app.shared.theme?.contexte, short);
    assert.deepEqual(app.shared.theme?.documents, []);
    assert.equal(calls.length, 1);

    // Trop de texte : une vraie réponse, pas une connexion coupée.
    const huge = await request(p, 'PUT', '/api/themes/longues-notes', { nom: 'Longues notes', liens: [], contexte: 'x'.repeat(5 * 1024 * 1024) });
    assert.equal(huge.status, 413);
    assert.match(huge.json.erreur, /Too much text/);
  } finally {
    await app.close();
  }
});
