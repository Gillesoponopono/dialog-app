// Requêtes vers le serveur Dialog. Quand il ne tourne plus (terminal fermé, Ctrl+C…), le navigateur
// ne donne que « Failed to fetch » : on dit plutôt ce qui se passe et quoi faire.

export class OfflineError extends Error {
  constructor() {
    super('Dialog is not running. Start it again (npm start in its folder), then try again.');
    this.name = 'OfflineError';
  }
}

export async function request(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new OfflineError(); // fetch n'échoue que si le serveur est injoignable (une erreur HTTP répond)
  }
}
