import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from '../src/server/cards/bank.ts';
import { CardMatcher } from '../src/server/cards/search.ts';
import { normalize, tokens } from '../src/server/cards/text.ts';

const bank = loadBank('prep/arguments.yaml');
const kw = new CardMatcher(bank, null, 'none');

test('normalisation : accents, élisions, ponctuation', () => {
  assert.equal(normalize("C'est TROP cher, d'accord ?"), 'est trop cher accord');
  assert.deepEqual(tokens("L'offre de Kelvio est moins chère"), ['offre', 'kelvio', 'moin', 'chere']);
});

test('mots-clés : formulation exacte', async () => {
  const m = await kw.search('alors je vais être direct, votre prix est trop élevé par rapport à notre budget');
  assert.equal(m?.card.id, 'prix-trop-eleve');
  assert.ok(m!.score >= 0.9, `score ${m!.score}`);
});

test('mots-clés : formulation approchée', async () => {
  const m = await kw.search('Kelvio nous propose quelque chose de moins cher');
  assert.equal(m?.card.id, 'concurrent-moins-cher');
});

test('mots-clés : phrase sans rapport sous le seuil', async () => {
  const m = await kw.search('il fait beau aujourdhui à Paris, vous avez passé un bon weekend');
  assert.ok(!m || m.score < 0.55, `score ${m?.score} (${m?.card.id})`);
});

test('recherche locale très rapide', async () => {
  const t0 = performance.now();
  for (let i = 0; i < 200; i++) await kw.search('et il vous faudrait combien de temps pour équiper les quarante sites');
  const per = (performance.now() - t0) / 200;
  assert.ok(per < 2, `${per.toFixed(3)} ms par recherche`);
});
