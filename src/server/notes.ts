import type { LoadedTheme } from './themes.ts';

// Notes internes d'un sujet. Courtes, elles sont envoyées en entier à Claude avec chaque requête.
// Longues (jusqu'à 100 000 mots), elles suivent le chemin des longs documents : le début reste dans
// le contexte de l'appel, et le texte complet devient un document du sujet, remplacé par ses
// éléments clés (ai/digests.ts) et complété à chaque question par ses passages (ai/passages.ts).

export const MAX_NOTES_WORDS = 100_000;

/** Début des notes toujours envoyé en entier (caractères, environ 3 500 mots). */
export const NOTES_HEAD_CHARS = 20_000;

/** Nom du document fait des notes. Sans extension : aucun fichier lu ne peut porter ce nom. */
export const NOTES_DOC = 'Internal notes';

export const countWords = (text: string): number => text.match(/\S+/g)?.length ?? 0;

/** Début du texte, coupé à une fin de ligne ou à un espace proche de la limite. */
export function notesHead(text: string, max = NOTES_HEAD_CHARS): string {
  if (text.length <= max) return text;
  let cut = text.lastIndexOf('\n', max);
  if (cut < max * 0.8) cut = text.lastIndexOf(' ', max);
  if (cut < max * 0.8) cut = max;
  return text.slice(0, cut).trimEnd();
}

/** Notes longues : le début dans le contexte, le texte complet en document (le dernier de la liste). */
export function splitLongNotes(loaded: LoadedTheme): LoadedTheme {
  if (loaded.context.length <= NOTES_HEAD_CHARS) return loaded;
  return {
    ...loaded,
    context: `${notesHead(loaded.context)}\n\n[… beginning of the notes only: the full text is the document “${NOTES_DOC}”, internal too]`,
    docs: [...loaded.docs, { name: NOTES_DOC, text: loaded.context }],
  };
}
