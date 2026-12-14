// Mode préparation : lit les documents et le contexte d'un thème (par défaut la démo, prep/) et
// demande à un modèle Claude puissant un brouillon de fiches : objections probables, réponse,
// faits, sources. Relisez et corrigez ensuite le fichier (ou retirez des fiches dans Dialog).
// Même génération que le bouton « Générer les fiches » de l'interface.
//
// Usage : npm run prep                      → prep/arguments.yaml (ou arguments.draft.yaml s'il existe déjà)
//         npm run prep -- --theme entretien → themes/entretien/arguments.yaml
//         npm run prep -- --force           → remplace les fiches existantes (l'ancien fichier est gardé en .bak)

import path from 'node:path';
import { config } from '../src/server/config.ts';
import { estimateTokens, FORMATS_LABEL } from '../src/server/dossier.ts';
import { collectTheme, themeFromArgs } from '../src/server/themes.ts';
import { dossierXml, estimateCost, generateCards, writeCards } from '../src/server/prep-cards.ts';

const force = process.argv.includes('--force');
if (!config.ai.apiKey) {
  console.error('ANTHROPIC_API_KEY manquante : copiez .env.example en .env et renseignez la clé.');
  process.exit(1);
}
const theme = themeFromArgs();
console.log(`Thème « ${theme.nom} » (${theme.id})`);
const loaded = await collectTheme(theme, { refresh: true, log: console.log });
for (const l of loaded.report) console.log(`Dossier : ${l}`);
for (const i of loaded.issues) console.warn(`⚠ ${i}`);
if (!loaded.docs.length) {
  console.error(theme.builtin ? `Aucun document : ajoutez vos fichiers dans prep/dossier/ (${FORMATS_LABEL}) ou des liens dans prep/liens.txt.` : `Aucun document lu pour ce thème : vérifiez ses dossiers dans Dialog (bouton Thème).`);
  process.exit(1);
}
const usd = (x: number) => x.toLocaleString('fr-FR', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
console.log(`Dossier : ${loaded.docs.length} document(s), ~${estimateTokens(dossierXml(loaded)).toLocaleString('fr-FR')} jetons. Modèle : ${config.ai.prepModel}, ~${usd(estimateCost(loaded))}`);

const t0 = Date.now();
process.stdout.write('Génération en cours (réflexion puis rédaction, 1 à 3 minutes)… ');
let dots = 0;
let result;
try {
  result = await generateCards(loaded, {
    onProgress: (chars) => {
      while (dots < Math.floor(chars / 400)) {
        dots++;
        process.stdout.write('.');
      }
    },
  });
} catch (err) {
  console.error(`\nÉchec : ${(err as Error).message}`);
  process.exit(1);
}
console.log(` ${Math.round((Date.now() - t0) / 1000)} s`);
if (result.truncated) console.warn('⚠ Réponse tronquée (max_tokens atteint) : brouillon incomplet.');
for (const s of result.unknownSources) console.warn(`⚠ Source inconnue (fiche ${s}) — à vérifier.`);

const target = writeCards(theme, result.yaml, { replace: force });
console.log(`${result.fiches.length} fiches écrites dans ${path.relative(process.cwd(), target)}`);
if (target.endsWith('arguments.draft.yaml')) console.log('Des fiches existaient déjà : comparez puis fusionnez à la main (ou relancez avec --force).');
console.log(`Jetons : ${result.inputTokens} en entrée, ${result.outputTokens} en sortie (~${usd(result.usd)}, modèle ${result.model}).`);
