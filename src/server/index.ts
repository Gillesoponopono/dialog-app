import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.ts';
import { createApp } from './app.ts';
import { checkForUpdate } from './version.ts';

const PROJECT_DIR = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'));

/** Processus qui écoutent déjà sur le port (via lsof ; liste vide si indisponible). */
function listeners(port: number): number[] {
  if (process.platform === 'win32') return [];
  try {
    const out = execFileSync('lsof', ['-nP', `-tiTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' });
    return out.split('\n').filter(Boolean).map(Number).filter((pid) => pid && pid !== process.pid);
  } catch {
    return []; // lsof sort en erreur quand personne n'écoute
  }
}

/** Vrai si `pid` est un serveur Dialog lancé depuis ce même dossier de projet. */
function isOurServer(pid: number): boolean {
  try {
    const cmd = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
    if (!/src[\\/]server[\\/]index\.ts/.test(cmd)) return false;
    const cwd = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' })
      .split('\n')
      .find((l) => l.startsWith('n'))
      ?.slice(1);
    return !!cwd && fs.realpathSync(cwd) === PROJECT_DIR;
  } catch {
    return false;
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * « npm run dev » veut dire « (re)démarrer Dialog » : si une instance de ce
 * projet tient déjà le port (souvent oubliée dans un autre terminal), on l'arrête
 * proprement avant de la remplacer, au lieu d'échouer sur EADDRINUSE.
 */
async function replacePreviousInstance(port: number): Promise<void> {
  const previous = listeners(port).filter(isOurServer);
  if (!previous.length) return;
  console.log(`\n  Dialog tournait déjà (PID ${previous.join(', ')}) : arrêt de l'ancienne instance et redémarrage…`);
  for (const pid of previous) process.kill(pid, 'SIGTERM');
  const deadline = Date.now() + 5000;
  while (previous.some(alive) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  for (const pid of previous.filter(alive)) process.kill(pid, 'SIGKILL');
}

await replacePreviousInstance(config.port);

let app: Awaited<ReturnType<typeof createApp>>;
try {
  app = await createApp();
} catch (err) {
  if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
    console.error(
      `\n  Le port ${config.port} est déjà utilisé par un autre programme.\n` +
        `  → Fermez ce programme, ou lancez Dialog sur un autre port : PORT=3001 npm run dev\n`,
    );
    process.exit(1);
  }
  throw err;
}

if (config.openBrowser) {
  const url = `http://localhost:${app.port}`;
  // La capture de l'audio d'un onglet (getDisplayMedia) fonctionne dans Chrome.
  const chrome = '/Applications/Google Chrome.app';
  if (process.platform === 'darwin') {
    const args = fs.existsSync(chrome) ? ['-a', 'Google Chrome', url] : [url];
    spawn('open', args, { stdio: 'ignore', detached: true }).unref();
  } else if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true }).unref();
  } else {
    spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
  }
}

// Copie publiée (version.json) : prévenir quand une nouvelle version est en ligne.
if (config.updateCheck) {
  const check = async () => {
    const u = await checkForUpdate();
    if (!u || u.latest === app.shared.update?.latest) return;
    app.shared.update = u;
    console.log(`\n  ✨ Nouvelle version de Dialog disponible (n° ${u.latest} du ${u.date}). Pour l'installer : Ctrl+C, puis npm run update, puis npm start\n`);
    for (const l of app.shared.listeners) l();
  };
  void check();
  setInterval(() => void check(), 6 * 3600_000).unref();
}

const shutdown = () => {
  app.close().finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', () => {
  console.log('\n  Dialog arrêté (une nouvelle instance a pris le relais, ou arrêt demandé).');
  shutdown();
});
