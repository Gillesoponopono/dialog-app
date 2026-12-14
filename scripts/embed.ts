// Calcule une fois pour toutes les plongements (embeddings) des déclencheurs de prep/arguments.yaml,
// et télécharge le modèle local au premier lancement (models/hf/, ~120 Mo).
// Le serveur les recalcule de lui-même si la banque a changé ; cette commande sert à le faire
// avant l'appel et à vérifier la recherche par le sens.
//
// Usage : npm run embed            (calcule)
//         npm run embed -- "phrase" (teste une phrase contre la banque)
//         npm run embed -- --theme entretien (fiches d'un autre thème)

import { config } from '../src/server/config.ts';
import { loadBank } from '../src/server/cards/bank.ts';
import { themeFromArgs, themePaths } from '../src/server/themes.ts';
import { CardMatcher } from '../src/server/cards/search.ts';
import { loadEmbedder, modelCached } from '../src/server/cards/embedder.ts';

const theme = themeFromArgs();
const bank = loadBank(themePaths(theme).cards);
if (!bank.cards.length) {
  console.error(`Aucune fiche pour le thème « ${theme.nom} » (lancez « npm run prep${theme.builtin ? '' : ' -- --theme ' + theme.id} » ou écrivez-les à la main).`);
  process.exit(1);
}
if (!modelCached(config.cards.embeddingModel)) console.log(`Téléchargement du modèle ${config.cards.embeddingModel} (une seule fois)…`);
let t0 = performance.now();
const embed = await loadEmbedder(config.cards.embeddingModel, true);
console.log(`Modèle chargé en ${Math.round(performance.now() - t0)} ms.`);
t0 = performance.now();
const matcher = new CardMatcher(bank, embed, config.cards.embeddingModel);
await matcher.init();
const triggers = bank.cards.reduce((n, c) => n + c.declencheurs.length, 0);
console.log(`${bank.cards.length} fiches, ${triggers} déclencheurs encodés en ${Math.round(performance.now() - t0)} ms (cache : prep/.cache/)`);

const argv = process.argv.slice(2);
const phrases = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--theme');
const samples = phrases.length
  ? phrases
  : [
      'Honnêtement votre tarif dépasse ce que nous pouvons payer',
      "Je doute fortement que vous arriviez à ces résultats chez nous",
      'Vous mettriez combien de semaines à tout installer ?',
      'Qui garantit que nos informations ne partent pas aux États-Unis ?',
      'Il fait beau à Paris aujourd’hui',
    ];
console.log('');
for (const p of samples) {
  const m = await matcher.search(p);
  const shown = m && m.score >= config.cards.threshold;
  console.log(
    `${shown ? '✔' : '·'} ${m ? m.score.toFixed(2) : '—'}  ${(m?.card.id ?? '—').padEnd(22)} (mots-clés ${m?.keyword.toFixed(2) ?? '—'}, sens ${m?.semantic.toFixed(2) ?? '—'}, ${m?.ms.toFixed(1)} ms)  « ${p} »`,
  );
}
console.log(`\nSeuil d'affichage : ${config.cards.threshold} (CARD_THRESHOLD dans .env)`);
