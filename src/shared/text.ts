// Normalisation et découpage en mots pour la recherche par mots-clés (FR + EN).
// Volontairement simple et très rapide (< 0,1 ms par phrase) : minuscules, accents
// retirés, élisions supprimées (l', d', qu'…), mots vides ignorés, racinisation
// légère (pluriels, troncature à 6 lettres), chiffres conservés.

const STOPWORDS = new Set(
  (
    // français
    'a au aux avec ce ces cet cette c ca ci d dans de des du elle elles en et eu est etre ete il ils ' +
    'j je l la le les leur leurs lui m ma mais me meme mes moi mon n ne nos notre nous on ou par pas ' +
    'pour qu que qui s sa se ses si son sur t ta te tes toi ton tu un une vos votre vous y ' +
    'suis es sommes etes sont serai sera ai as avons avez ont avait avaient fait faire ' +
    'oui non bon bien alors donc voila hein euh ben bah enfin puis tout tous toute toutes tres ' +
    'aussi comme quand quoi dont cela celui celle ceux celles ici ' +
    // anglais
    'the an and or of to in on for with at by from is are was were be been being it its this that ' +
    'these those i you he she we they me him her us them my your our their do does did have has had ' +
    'so but if then than just very can could would should will shall'
  ).split(/\s+/),
);

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\b(?:l|d|j|m|n|s|t|c|qu|jusqu|lorsqu|puisqu)['’]/g, ' ')
    .replace(/['’]/g, ' ')
    .replace(/[^a-z0-9%€$]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stem(word: string): string {
  let w = word;
  if (/^\d/.test(w)) return w;
  if (w.length > 4) w = w.replace(/(?:s|x)$/, '');
  if (w.length > 6) w = w.slice(0, 6);
  return w;
}

export function tokens(text: string): string[] {
  const out: string[] = [];
  for (const w of normalize(text).split(' ')) {
    if (!w || w.length < 2 || STOPWORDS.has(w)) continue;
    out.push(stem(w));
  }
  return out;
}

/** Garde la fin du texte (l'objection est presque toujours à la fin de la phrase en cours). */
export function tail(text: string, maxWords: number): string {
  const words = text.trim().split(/\s+/);
  return words.length <= maxWords ? text.trim() : words.slice(-maxWords).join(' ');
}
