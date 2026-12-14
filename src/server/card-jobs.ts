import { config } from './config.ts';
import { estimateTokens } from './dossier.ts';
import type { Shared } from './session.ts';
import type { ThemeRuntime } from './active-theme.ts';
import { collectTheme, getTheme, ThemeError } from './themes.ts';
import { generateCards, writeCards } from './prep-cards.ts';

// Génération des fiches d'un thème depuis l'interface (bouton « Générer les fiches ») : une
// génération à la fois, en arrière-plan (1 à 3 minutes), avec sa progression dans l'état envoyé
// aux onglets. À la fin, le fichier de fiches est remplacé (l'ancien gardé en .bak) et le thème
// relu s'il est actif (après l'appel en cours s'il y en a un).

const fmtUsd = (x: number) => `$${x.toFixed(2)}`;

export class CardJobs {
  private lastNotify = 0;

  constructor(
    private shared: Shared,
    private runtime: ThemeRuntime,
    private log: (s: string) => void,
  ) {}

  start(id: string): void {
    const theme = getTheme(id);
    if (!theme) throw new ThemeError('Topic not found.', 404);
    if (theme.builtin) throw new ThemeError('The demo topic’s cards are generated with “npm run prep”.', 403);
    if (!config.ai.apiKey) throw new ThemeError('ANTHROPIC_API_KEY missing from .env: can’t generate cards.');
    const running = this.shared.cardJob;
    if (running) throw new ThemeError(`Card generation already running for “${running.nom}”: wait for it to finish.`, 409);

    this.shared.cardJob = { themeId: theme.id, nom: theme.nom, startedAt: Date.now(), chars: 0 };
    this.notify();
    void this.run(theme.id);
  }

  private async run(id: string): Promise<void> {
    const t0 = Date.now();
    try {
      const theme = getTheme(id);
      if (!theme) throw new Error('topic deleted in the meantime.');
      const loaded = await collectTheme(theme, { refresh: false });
      this.log(`[fiches] Génération pour « ${theme.nom} » : ${loaded.docs.length} document(s), ~${estimateTokens(loaded.docs.map((d) => d.text).join('\n')).toLocaleString('fr-FR')} jetons, modèle ${config.ai.prepModel}…`);
      const result = await generateCards(loaded, {
        onProgress: (chars) => {
          if (this.shared.cardJob) this.shared.cardJob.chars = chars;
          if (Date.now() - this.lastNotify > 1500) this.notify();
        },
      });
      const current = getTheme(id);
      if (!current) throw new Error('topic deleted during generation.');
      writeCards(current, result.yaml, { replace: true });
      const s = Math.round((Date.now() - t0) / 1000);
      this.log(`[fiches] « ${current.nom} » : ${result.fiches.length} fiches en ${s} s (${result.inputTokens} + ${result.outputTokens} jetons, ~${fmtUsd(result.usd)}).`);
      this.shared.cardJob = null;
      await this.runtime.reload(id).catch((err) => this.log(`[fiches] relecture du thème impossible : ${(err as Error).message}`));
      const warn = result.unknownSources.length ? ` ${result.unknownSources.length} source(s) to check.` : '';
      const cut = result.truncated ? ' Response truncated: list incomplete.' : '';
      this.broadcast('info', `${result.fiches.length} cards generated for “${current.nom}” in ${s} s (~${fmtUsd(result.usd)}).${warn}${cut} Review them: Topic → Cards.`);
    } catch (err) {
      const msg = `Card generation failed: ${(err as Error).message}`;
      this.log(`[fiches] ${msg}`);
      this.broadcast('error', msg);
    } finally {
      this.shared.cardJob = null;
      this.notify();
    }
  }

  private notify(): void {
    this.lastNotify = Date.now();
    for (const l of this.shared.listeners) l();
  }

  private broadcast(type: 'info' | 'error', message: string): void {
    for (const l of this.shared.listeners) l({ type, message });
  }
}
