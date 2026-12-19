import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import * as esbuild from 'esbuild';
import { fileURLToPath } from 'node:url';
import { config, PATHS } from './config.ts';
import { checkLink, describeLink, localPath, pruneLinkCache, toEntry } from './docs/links.ts';
import { countDocs, MAX_DOCS_PER_FOLDER } from './dossier.ts';
import { finderPicker, singlePicker, type Picker } from './picker.ts';
import { loadedMessage, ThemeRuntime, type ThemeSummary } from './active-theme.ts';
import type { Summarizer } from './ai/digests.ts';
import { CardJobs } from './card-jobs.ts';
import { estimateCost, removeCard } from './prep-cards.ts';
import { loadBank } from './cards/bank.ts';
import { allThemeLinks, collectTheme, createTheme, DEMO_ID, getTheme, readEtat, readRole, removeTheme, ThemeError, themePaths, themeViews, updateTheme } from './themes.ts';
import { normalizeRole, roleProblem } from '../shared/roles.ts';
import type { ServerMsg } from '../shared/protocol.ts';
import { CallSession, type Shared } from './session.ts';
import { engineLabel, sttProblem } from './stt/index.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json',
  '.json': 'application/json',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.svg': 'image/svg+xml',
};

const CLIENT_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'client');

async function buildClient(): Promise<void> {
  await esbuild.build({
    entryPoints: { app: path.join(CLIENT_SRC, 'main.ts'), worklet: path.join(CLIENT_SRC, 'worklet.ts') },
    bundle: true,
    format: 'esm',
    target: 'chrome120',
    outdir: PATHS.build,
    sourcemap: true,
    logLevel: 'warning',
  });
}

export function listReplays(): string[] {
  try {
    return fs
      .readdirSync(PATHS.samples)
      .filter((f) => f.endsWith('-eux.wav'))
      .map((f) => f.replace(/-eux\.wav$/, ''))
      .sort();
  } catch {
    return [];
  }
}

export interface App {
  server: http.Server;
  shared: Shared;
  themes: ThemeRuntime;
  port: number;
  semanticReady: Promise<void>;
  close(): Promise<void>;
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** Assez pour 100 000 mots de notes internes, accents et échappements JSON compris. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      // Trop gros : la suite est lue sans être gardée. Couper la connexion empêcherait la réponse
      // d'arriver, et la page croirait que Dialog ne tourne plus.
      if (size > MAX_BODY_BYTES) {
        chunks.length = 0;
        reject(new ThemeError('Too much text to save at once.', 413));
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new ThemeError('Invalid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * API des thèmes. Les liens d'un thème donnent accès à des documents privés : seule la page
 * locale peut lire ou modifier les thèmes (hôte local exigé contre le « DNS rebinding », origine
 * locale et corps JSON exigés contre les requêtes envoyées par un autre site ouvert dans Chrome).
 */
/** Documents proposés pour un thème (choisis dans le Finder ou collés), vérifiés et décrits. */
function describeSources(liens: string[]) {
  return liens.map((lien) => {
    const c = checkLink(lien);
    if ('error' in c) return { lien, erreur: c.error, ...describeLink(lien) };
    const info = describeLink(lien);
    if (info.kind === 'local' && !info.fichier) {
      const n = countDocs(localPath(lien));
      const erreur = n > MAX_DOCS_PER_FOLDER ? `${info.label} contains more than ${MAX_DOCS_PER_FOLDER} documents: pick a more specific subfolder.` : undefined;
      return { lien, ...info, files: Math.min(n, MAX_DOCS_PER_FOLDER), erreur };
    }
    return { lien, ...info };
  });
}

async function handleSources(req: http.IncomingMessage, res: http.ServerResponse, action: string | undefined, picker: Picker): Promise<void> {
  const body = (await readJson(req)) as Record<string, unknown>;
  if (action === 'choisir') {
    const kind = body.type === 'dossier' ? 'dossier' : body.type === 'fichiers' ? 'fichiers' : null;
    if (!kind) throw new ThemeError('Expected type: “dossier” or “fichiers”.');
    const pour = typeof body.theme === 'string' && body.theme.trim() ? ` for the topic “${body.theme.trim().slice(0, 60)}”` : ' for this topic';
    const prompt = kind === 'dossier' ? `Folder${pour}: Dialog will read its documents on every call.` : `Documents${pour} (PDF, Word, Excel, PowerPoint, text)`;
    const chosen = await picker(kind, prompt);
    return sendJson(res, 200, { sources: describeSources(chosen.map(toEntry)) });
  }
  if (action === 'verifier') {
    const liens = Array.isArray(body.liens) ? body.liens.filter((l): l is string => typeof l === 'string' && !!l.trim()).map((l) => l.trim()).slice(0, 50) : [];
    return sendJson(res, 200, { sources: describeSources(liens) });
  }
  sendJson(res, 404, { erreur: 'Not found.' });
}

/** Ouvre un dossier dans le Finder (appel enregistré). */
export type Reveal = (dir: string) => void;
const finderReveal: Reveal = (dir) => {
  if (process.platform === 'darwin') execFile('open', [dir], () => {});
};

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL, runtime: ThemeRuntime, jobs: CardJobs, shared: Shared, picker: Picker, reveal: Reveal): Promise<void> {
  const origin = req.headers.origin;
  if (!LOCAL_HOST.test(req.headers.host ?? '') || (origin && !LOCAL_ORIGIN.test(origin))) {
    req.resume(); // corps ignoré, mais lu : la connexion reste saine
    sendJson(res, 403, { erreur: 'Access is restricted to the local Dialog page.' });
    return;
  }
  const method = req.method ?? 'GET';
  if (method !== 'GET' && !/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
    req.resume();
    sendJson(res, 415, { erreur: 'JSON body expected.' });
    return;
  }
  const sources = url.pathname.match(/^\/api\/sources\/([\w-]+)$/);
  if (sources && method === 'POST') {
    try {
      await handleSources(req, res, sources[1], picker);
    } catch (err) {
      if (err instanceof ThemeError) sendJson(res, err.status, { erreur: err.message });
      else sendJson(res, 500, { erreur: `Unexpected error: ${(err as Error).message}` });
    }
    return;
  }
  if (url.pathname === '/api/sessions/ouvrir' && method === 'POST') {
    // « Ouvrir le dossier » après un appel enregistré : seulement un dossier de sessions/.
    try {
      const body = (await readJson(req)) as Record<string, unknown>;
      // Chemins réels comparés : ni « .. » ni lien symbolique ne sortent de sessions/.
      const real = (p: string) => (fs.existsSync(p) ? fs.realpathSync(p) : '');
      const dir = typeof body.dossier === 'string' ? real(path.resolve(body.dossier)) : '';
      const root = real(path.resolve(PATHS.sessions));
      if (!dir || !root || (dir !== root && !dir.startsWith(root + path.sep))) {
        return sendJson(res, 404, { erreur: 'Folder not found.' });
      }
      reveal(dir);
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, err instanceof ThemeError ? err.status : 500, { erreur: (err as Error).message });
    }
  }
  const parts = url.pathname.replace(/^\/api\/themes\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (!url.pathname.startsWith('/api/themes')) {
    req.resume();
    sendJson(res, 404, { erreur: 'Not found.' });
    return;
  }
  const [id, action, cardId] = parts;
  const withBody = action === 'role' && method === 'PUT';
  if (method === 'DELETE' || (action && !withBody)) req.resume(); // corps sans objet pour ces routes : lu et ignoré
  const list = () => ({ actif: runtime.activeId, chargement: shared.themeLoading, themes: themeViews() });
  // ?background=1 (la page) : réponse tout de suite, documents lus ensuite ; l'en-tête affiche
  // « Loading… », puis un message donne le résultat. Sans (tests, scripts) : réponse à la fin du chargement.
  const background = url.searchParams.get('background') === '1';
  const activate = async (themeId: string, refresh?: boolean): Promise<ThemeSummary | null> => {
    if (!background) return runtime.activate(themeId, { refresh });
    if (shared.activeCalls) throw new ThemeError('Stop the current call before switching topics.', 409);
    const broadcast = (msg: ServerMsg) => shared.listeners.forEach((l) => l(msg));
    runtime.activate(themeId, { refresh }).then(
      (r) => broadcast({ type: 'info', message: loadedMessage(r) }),
      (err) => broadcast({ type: 'error', message: `Topic not loaded: ${(err as Error).message}` }),
    );
    return null;
  };
  try {
    if (!id && method === 'GET') return sendJson(res, 200, list());
    if (id && withBody) {
      // Rôle de l'utilisateur pour ce thème (recruteur, candidat…) : retenu, et appliqué tout de suite au thème actif.
      const body = await readJson(req);
      const problem = roleProblem(body);
      if (problem) throw new ThemeError(problem);
      runtime.setRole(id, normalizeRole(body));
      return sendJson(res, 200, { theme: id, role: readRole(id) });
    }
    if (!id && method === 'POST') {
      // Création : le thème est aussitôt choisi et ses dossiers téléchargés.
      const theme = createTheme(await readJson(req));
      let resume: ThemeSummary | null = null;
      let erreur: string | undefined;
      try {
        resume = await activate(theme.id, true);
      } catch (err) {
        erreur = (err as Error).message; // ex. appel en cours : le thème est créé, à choisir ensuite
      }
      return sendJson(res, 201, { ...list(), theme: theme.id, resume, erreur, loading: background && !erreur });
    }
    if (id && !action && method === 'PUT') {
      const theme = updateTheme(id, await readJson(req));
      pruneLinkCache(allThemeLinks());
      const reload = runtime.activeId === theme.id && !shared.activeCalls;
      const resume = reload ? await activate(theme.id, true) : null;
      return sendJson(res, 200, { ...list(), theme: theme.id, resume, loading: background && reload });
    }
    if (id && !action && method === 'DELETE') {
      if (runtime.activeId === id && shared.activeCalls) throw new ThemeError('Stop the current call before deleting this topic.', 409);
      removeTheme(id);
      pruneLinkCache(allThemeLinks());
      if (runtime.activeId === id) {
        const next = themeViews().find((t) => t.id !== id)?.id ?? DEMO_ID;
        await runtime.activate(next);
      }
      return sendJson(res, 200, list());
    }
    if (id && action === 'google' && method === 'POST') {
      // « Get from Google » : Google Docs privés du sujet actif, téléchargés par Chrome (attend au plus 3 min).
      return sendJson(res, 200, await runtime.fetchGoogle(id));
    }
    if (id && action === 'documents' && method === 'GET') {
      // Texte lu d'un document du thème actif, affiché dans « Notes internes ».
      const doc = runtime.document(id, Number(cardId));
      if (!doc) return sendJson(res, 404, { erreur: 'Document not found (select this topic first).' });
      return sendJson(res, 200, doc);
    }
    if (id && action === 'fiches') {
      const theme = getTheme(id);
      if (!theme) throw new ThemeError('Topic not found.', 404);
      const cardsView = async () => {
        const loaded = await collectTheme(theme, { refresh: false });
        const bank = loadBank(themePaths(theme).cards);
        return {
          id: theme.id,
          nom: theme.nom,
          builtin: theme.builtin,
          docs: loaded.docs.length,
          estimationUsd: estimateCost(loaded),
          generation: shared.cardJob?.themeId === theme.id ? shared.cardJob : null,
          fiches: bank.cards.map(({ id: cid, declencheurs, reponse, faits, source }) => ({ id: cid, declencheurs, reponse, faits, source })),
        };
      };
      if (!cardId && method === 'GET') return sendJson(res, 200, await cardsView());
      if (!cardId && method === 'POST') {
        jobs.start(theme.id);
        return sendJson(res, 202, await cardsView());
      }
      if (cardId && method === 'DELETE') {
        if (theme.builtin) throw new ThemeError('The demo topic’s cards are edited in prep/arguments.yaml.', 403);
        if (!removeCard(theme, cardId)) throw new ThemeError('Card not found.', 404);
        await runtime.reload(theme.id);
        return sendJson(res, 200, await cardsView());
      }
    }
    if (id && (action === 'activer' || action === 'actualiser') && method === 'POST') {
      if (!getTheme(id)) throw new ThemeError('Topic not found.', 404);
      const resume = await activate(id, action === 'actualiser' ? true : undefined);
      return sendJson(res, 200, { ...list(), theme: id, resume, loading: background });
    }
    sendJson(res, 404, { erreur: 'Not found.' });
  } catch (err) {
    if (err instanceof ThemeError) sendJson(res, err.status, { erreur: err.message });
    else {
      console.error('[api]', err);
      sendJson(res, 500, { erreur: `Unexpected error: ${(err as Error).message}` });
    }
  }
}

export async function createApp(
  opts: { port?: number; quiet?: boolean; theme?: string; picker?: Picker; reveal?: Reveal; summarizer?: Summarizer } = {},
): Promise<App> {
  const log = opts.quiet ? () => {} : (...a: unknown[]) => console.log(...a);
  const warnings: string[] = [];

  await buildClient();

  const shared: Shared = {
    matcher: null,
    claude: null,
    dossierDocs: 0,
    warnings,
    themeWarnings: [],
    replays: listReplays,
    keyterms: [],
    theme: null,
    themeLoading: null,
    themeStep: null,
    passages: null,
    cardJob: null,
    update: null,
    activeCalls: 0,
    listeners: new Set(),
  };
  if (config.ai.enabled && !config.ai.apiKey) {
    warnings.push('ANTHROPIC_API_KEY missing from .env: AI suggestions disabled (cards still work).');
  }

  // --- Thème de travail : documents, contexte, fiches, termes rares (le dernier utilisé, sinon la démo)
  const runtime = new ThemeRuntime(shared, (s) => log(s), opts.summarizer);
  const jobs = new CardJobs(shared, runtime, (s) => log(s));
  const picker = singlePicker(opts.picker ?? finderPicker);
  pruneLinkCache(allThemeLinks());
  const last = readEtat().actif;
  const startId = opts.theme ?? (last && getTheme(last) ? last : DEMO_ID);
  let resume: ThemeSummary;
  try {
    // Rouvrir le dernier thème ne compte pas comme une utilisation (seuls les choix de l'utilisateur datent un thème).
    resume = await runtime.activate(startId, { remember: false, digests: 'later' });
  } catch (err) {
    warnings.push(`Couldn’t load topic “${startId}” (${(err as Error).message}): demo loaded instead.`);
    resume = await runtime.activate(DEMO_ID, { remember: false });
  }

  // --- HTTP (API des thèmes, fichiers statiques) + WebSocket
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      void handleApi(req, res, url, runtime, jobs, shared, picker, opts.reveal ?? finderReveal);
      return;
    }
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const base = rel.startsWith('/samples/') ? PATHS.samples : PATHS.public;
    const file = path.normalize(path.join(base, rel.replace(/^\/samples\//, '/')));
    if (!file.startsWith(base + path.sep)) {
      res.writeHead(403).end();
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404).end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  });

  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    // Seule la page locale peut se connecter : un autre site ouvert dans le navigateur
    // ne doit pas pouvoir écouter la transcription.
    const origin = req.headers.origin;
    const allowed = !origin || LOCAL_ORIGIN.test(origin);
    if (!allowed || !req.url?.startsWith('/ws')) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const session = new CallSession(ws, shared);
      ws.on('message', (data, isBinary) => session.handle(data as Buffer, isBinary));
      ws.on('close', () => session.close());
    });
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? config.port, config.host, () => {
      const addr = server.address();
      resolve(typeof addr === 'object' && addr ? addr.port : config.port);
    });
  });

  log('');
  log(`  Dialog → http://localhost:${port}`);
  log(`  Transcription : ${engineLabel(config.stt.engine)}${sttProblem(config.stt.engine) ? '  ⚠ ' + sttProblem(config.stt.engine) : ''}`);
  log(`  IA            : ${config.ai.enabled && config.ai.apiKey ? `${config.ai.model} (réflexion ${config.ai.thinking}, effort ${config.ai.effort})` : 'désactivée'}`);
  log(`  Thème         : ${resume.nom} : ${resume.docs} document(s), ~${resume.tokens.toLocaleString('fr-FR')} jetons de prompt système`);
  for (const l of resume.report) log(`  Dossier       : ${l}`);
  log(`  Fiches        : ${resume.cards}`);
  for (const w of [...warnings, ...shared.themeWarnings]) log(`  ⚠ ${w}`);
  log('');

  return {
    server,
    shared,
    themes: runtime,
    port,
    semanticReady: runtime.semanticSettled,
    close: () =>
      new Promise((resolve) => {
        for (const c of wss.clients) c.terminate();
        server.close(() => resolve());
      }),
  };
}
