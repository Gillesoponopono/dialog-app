// Montre ce que Claude lira pendant l'appel pour un thème : ses documents (dossiers Dropbox,
// Google Drive et locaux, retéléchargés), avec leur taille, et les fichiers ignorés.
//
// Usage : npm run dossier                      → thème de démo (prep/)
//         npm run dossier -- --theme entretien → un autre thème (identifiant ou nom)
//         npm run dossier -- --texte           → affiche aussi le début du texte extrait

import { estimateTokens, FORMATS_LABEL } from '../src/server/dossier.ts';
import { collectTheme, themeFromArgs } from '../src/server/themes.ts';

const showText = process.argv.includes('--texte');
const theme = themeFromArgs();
const t0 = performance.now();
console.log(`Thème « ${theme.nom} » (${theme.id})`);
const { docs, issues, report, google } = await collectTheme(theme, { refresh: true, log: console.log });

for (const l of report) console.log(`Dossier : ${l}`);
console.log(`\n${docs.length} document(s) lus (${FORMATS_LABEL}) :\n`);
let total = 0;
for (const d of docs) {
  const t = estimateTokens(d.text);
  total += t;
  console.log(`  ${d.name.padEnd(60)} ~${t.toLocaleString('fr-FR').padStart(7)} jetons`);
  if (showText) console.log(`\n${d.text.slice(0, 600).replace(/^/gm, '      ')}${d.text.length > 600 ? '\n      …' : ''}\n`);
}
console.log(`\n  Total ~${total.toLocaleString('fr-FR')} jetons${total > 90_000 ? '  ⚠ au-delà de 100 000, Haiku coûte 5× plus cher' : ''}`);
if (google.length) {
  console.log(`\n${google.length} Google Doc(s) privé(s) à récupérer (bouton « Get from Google » dans Dialog) :`);
  for (const g of google) console.log(`  🔒 ${g.name}`);
}
if (issues.length) {
  console.log(`\n${issues.length} fichier(s) ignoré(s) ou problème(s) :`);
  for (const i of issues) console.log(`  ⚠ ${i}`);
}
console.log(`\n(${Math.round(performance.now() - t0)} ms)`);
