import { execFile } from 'node:child_process';
import { supportedExtensions } from './dossier.ts';
import { ThemeError } from './themes.ts';

// « + Ajouter des fichiers » / « + Ajouter un dossier » : la fenêtre de choix du Finder s'ouvre
// sur le Mac (comme dans l'app Claude). Dialog tourne sur ce Mac : le serveur ouvre la fenêtre
// avec AppleScript et reçoit les chemins choisis, que la page n'aurait pas le droit de connaître.
// Les dossiers Dropbox et Google Drive synchronisés par leurs apps y apparaissent (barre latérale).

export type PickKind = 'dossier' | 'fichiers';
/** Ouvre la fenêtre de choix ; renvoie les chemins absolus choisis ([] si l'utilisateur annule). */
export type Picker = (kind: PickKind, prompt: string) => Promise<string[]>;

const TIMEOUT_MS = 10 * 60_000;

function script(kind: PickKind): string[] {
  const types = supportedExtensions()
    .map((e) => `"${e}"`)
    .join(', ');
  const choose =
    kind === 'dossier'
      ? 'set picked to choose folder with prompt (item 1 of argv) with multiple selections allowed without invisibles'
      : `set picked to choose file with prompt (item 1 of argv) of type {${types}} with multiple selections allowed without invisibles`;
  // « activate » : la fenêtre passe devant Chrome au lieu de s'ouvrir derrière.
  return ['on run argv', 'activate', choose, 'set out to ""', 'repeat with f in picked', 'set out to out & POSIX path of f & linefeed', 'end repeat', 'return out', 'end run'];
}

export const finderPicker: Picker = (kind, prompt) =>
  new Promise((resolve, reject) => {
    if (process.platform !== 'darwin') {
      reject(new ThemeError('The Finder picker is only available on macOS: paste the folder’s path or link instead.', 501));
      return;
    }
    const args = script(kind).flatMap((line) => ['-e', line]);
    execFile('osascript', [...args, prompt], { timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) {
        resolve(stdout.split('\n').filter(Boolean));
        return;
      }
      if (/-128\b/.test(stderr)) resolve([]); // « Annuler »
      else if ((err as { killed?: boolean }).killed) reject(new ThemeError('Finder window closed: nothing chosen after 10 minutes.', 408));
      else reject(new ThemeError(`Couldn’t open the Finder window: ${stderr.trim() || err.message}`, 500));
    });
  });

/** Une seule fenêtre à la fois : un second clic rappelle de regarder la fenêtre déjà ouverte. */
export function singlePicker(picker: Picker): Picker {
  let open = false;
  return async (kind, prompt) => {
    if (open) throw new ThemeError('The Finder window is already open (maybe behind Chrome): choose your documents there.', 409);
    open = true;
    try {
      return await picker(kind, prompt);
    } finally {
      open = false;
    }
  };
}
