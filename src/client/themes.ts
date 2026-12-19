import type { StatusPayload } from '../shared/protocol.ts';
import { OfflineError, request } from './net.ts';

// Choix du thème de la conversation (« Entretien », « RGPD »…) : chaque thème a ses dossiers
// Dropbox / Google Drive / locaux, connectés une seule fois, puis rechoisis avant chaque appel.

interface ThemeSource {
  lien: string;
  kind: 'dropbox' | 'google' | 'local' | null;
  label: string;
  /** Local : un seul fichier (sinon un dossier). */
  fichier?: boolean;
  /** Local : service qui le synchronise sur le Mac (Dropbox, Google Drive…). */
  lieu?: string | null;
  chemin?: string;
  syncedAt?: string;
  files?: number;
  erreur?: string;
}

interface ThemeView {
  id: string;
  nom: string;
  builtin: boolean;
  liens: string[];
  sources: ThemeSource[];
  contexte: string;
  termes: string[];
  fiches: number;
  dernierUsage?: string;
}

interface FicheView {
  id: string;
  declencheurs: string[];
  reponse: string;
  faits: { texte: string; source?: string }[];
  source?: string;
}

interface CardsView {
  id: string;
  nom: string;
  builtin: boolean;
  docs: number;
  estimationUsd: number;
  generation: StatusPayload['cardJob'];
  fiches: FicheView[];
}

interface ThemeSummary {
  nom: string;
  docs: number;
  tokens: number;
  cards: number;
  issues: string[];
}

interface ListResponse {
  actif: string | null;
  chargement: string | null;
  themes: ThemeView[];
  resume?: ThemeSummary | null;
  erreur?: string;
  /** Documents lus en arrière-plan : la fenêtre se ferme tout de suite, un message donne le résultat. */
  loading?: boolean;
  theme?: string;
}

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const el = {
  button: $<HTMLButtonElement>('#btn-theme'),
  name: $('#theme-name'),
  dialog: $<HTMLDialogElement>('#themes-dialog'),
  pick: $('#themes-pick'),
  list: $('#themes-list'),
  add: $<HTMLButtonElement>('#btn-theme-new'),
  form: $<HTMLFormElement>('#theme-form'),
  formTitle: $('#theme-form-title'),
  formError: $('#theme-form-error'),
  save: $<HTMLButtonElement>('#theme-save'),
  cards: $('#cards-panel'),
  cardsTitle: $('#cards-title'),
  cardsStatus: $('#cards-status'),
  ficheList: $('#fiche-list'),
  generate: $<HTMLButtonElement>('#btn-generate'),
  srcList: $('#src-list'),
  srcAdd: $<HTMLButtonElement>('#btn-src-add'),
  srcMenu: $('#src-menu'),
  srcBusy: $('#src-busy'),
  srcLink: $('#src-link'),
  srcLinkInput: $<HTMLInputElement>('#src-link-input'),
  srcLinkOk: $<HTMLButtonElement>('#src-link-ok'),
};

let themes: ThemeView[] = [];
let actif: string | null = null;
let editing: string | null = null; // identifiant du thème modifié, null = création
let busy = false;
let pendingId: string | null = null; // thème en cours d'activation, pour l'affichage
let status: StatusPayload | null = null;
let notify: (text: string, isError?: boolean) => void = () => {};
let cardsView: CardsView | null = null; // fiches affichées (panneau de relecture)
let ticker: number | undefined;
let sources: ThemeSource[] = []; // documents du thème en cours de création ou de modification
let picking = false; // fenêtre du Finder ouverte
let offline = false; // le formulaire affiche que Dialog ne tourne plus

const KIND_LABEL = { dropbox: 'Dropbox', google: 'Google Drive', local: 'Mac folder' } as const;

const ICON = {
  fichier: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>',
  dossier: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  lien: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
};

/** Nom court d'un document du thème : « Dropbox « RGPD » », « Fichier « offre.pdf » »… */
function sourceName(s: ThemeSource): string {
  if (!s.kind) return 'Invalid link';
  if (s.kind === 'local') return `${s.fichier ? 'File' : (s.lieu ?? 'Folder')} “${s.label}”`;
  const kind = KIND_LABEL[s.kind];
  return s.label !== kind ? `${kind} “${s.label}”` : kind;
}

function when(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86_400_000);
  const hm = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  if (days === 0) return `today at ${hm}`;
  if (days === 1) return `yesterday at ${hm}`;
  if (days < 7) return `${days} days ago`;
  return `on ${d.toLocaleDateString('en-US', { day: 'numeric', month: 'long' })}`;
}

function sourcesLine(t: ThemeView): string {
  if (!t.sources.length) return t.builtin ? 'Documents in the prep/ folder' : 'No documents connected';
  const names = t.sources.map(sourceName);
  return names.length > 4 ? `${names.slice(0, 3).join(' · ')} · and ${names.length - 3} more` : names.join(' · ');
}

async function api(method: string, url: string, body?: unknown): Promise<ListResponse> {
  if (body === undefined && method !== 'GET') body = {}; // le serveur exige du JSON pour toute modification
  const res = await request(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as ListResponse & { erreur?: string };
  if (!res.ok) throw new Error(data.erreur || `Error ${res.status}`);
  return data;
}

function accept(data: ListResponse): void {
  themes = data.themes;
  actif = data.actif;
  render();
}

function render(): void {
  const listening = !!status?.listening;
  const locked = listening ? `<p class="theme-locked">Call in progress: stop it to change topics.</p>` : '';
  el.list.innerHTML = locked + themes
    .map((t) => {
      const on = t.id === actif;
      const job = status?.cardJob?.themeId === t.id ? status.cardJob : null;
      const meta = job
        ? `<span class="theme-meta busy">Generating cards… ${elapsed(job.startedAt)}</span>`
        : busy && t.id === pendingId ? `<span class="theme-meta busy">Loading documents…</span>` : t.dernierUsage ? `<span class="theme-meta">Used ${esc(when(t.dernierUsage))}</span>` : `<span class="theme-meta">Never used</span>`;
      const tools = [
        `<button type="button" data-cards="${esc(t.id)}" title="View, generate or remove instant cards">Cards · ${t.fiches}</button>`,
        t.liens.length ? `<button type="button" data-refresh="${esc(t.id)}" title="Refresh: re-read the documents now (and download shared links again)">⟳</button>` : '',
        t.builtin ? '' : `<button type="button" data-edit="${esc(t.id)}">Edit</button>`,
        t.builtin ? '' : `<button type="button" data-delete="${esc(t.id)}" title="Delete this topic">🗑</button>`,
      ].join('');
      return `<div class="theme-item${on ? ' active' : ''}">
        <button type="button" class="theme-pick" data-pick="${esc(t.id)}" ${busy || listening ? 'disabled' : ''}>
          <span class="theme-title">${esc(t.nom)}${on ? ' <span class="tag on">selected</span>' : ''}${t.builtin ? ' <span class="tag">demo</span>' : ''}</span>
          <span class="theme-sources">${esc(sourcesLine(t))}</span>
          ${meta}
        </button>
        <div class="theme-tools">${busy ? '' : tools}</div>
      </div>`;
    })
    .join('');
  el.add.disabled = busy;
  el.save.disabled = busy || picking;
}

function done(data: ListResponse, verb: string): void {
  accept(data);
  if (data.erreur) {
    notify(data.erreur, true);
    return;
  }
  const r = data.resume;
  if (data.loading) {
    const t = themes.find((x) => x.id === data.theme);
    const saved = verb === 'Topic' ? '' : `${verb}. `;
    notify(`${saved}Reading the documents${t ? ` of “${t.nom}”` : ''}… The topic button shows “Loading” until it is done.`);
  } else if (r) {
    const docs = `${r.docs} document${r.docs === 1 ? '' : 's'}`;
    const issues = r.issues.length ? ` · ${r.issues.length} issue${r.issues.length === 1 ? '' : 's'}, see the header` : '';
    notify(`${verb} “${r.nom}”: ${docs}, ~${r.tokens.toLocaleString('en-US')} tokens${issues}.`, !r.docs);
  }
  el.dialog.close();
}

async function run<T>(id: string | null, fn: () => Promise<T>): Promise<T | undefined> {
  busy = true;
  pendingId = id;
  render();
  try {
    return await fn();
  } catch (err) {
    if (!el.form.hidden) showFormError(err);
    else notify((err as Error).message, true);
    return undefined;
  } finally {
    busy = false;
    pendingId = null;
    render();
  }
}

function showFormError(err: unknown): void {
  offline = err instanceof OfflineError;
  el.formError.textContent = offline
    ? 'Dialog is not running, so nothing was saved yet. Keep this page open: your changes are still here. Start Dialog again (npm start in its folder), then click again.'
    : (err as Error).message;
}

/** Le serveur répond de nouveau : le formulaire resté ouvert peut être enregistré. */
export function serverBack(): void {
  if (!offline) return;
  offline = false;
  if (!el.form.hidden && el.formError.textContent) el.formError.textContent = `Dialog is running again. Your changes are still here: click ${el.save.textContent}.`;
}

export async function openThemes(): Promise<void> {
  showList();
  if (!el.dialog.open) el.dialog.showModal();
  try {
    accept(await api('GET', '/api/themes'));
    // Premier lancement : aucun thème personnel, on propose directement d'en créer un.
    if (!themes.some((t) => !t.builtin) && !status?.listening) showForm(null);
  } catch (err) {
    notify((err as Error).message, true);
  }
}

/** Ouvre directement le formulaire d'un thème (bouton « Modifier » des notes internes). */
export async function editTheme(id: string): Promise<void> {
  showList();
  if (!el.dialog.open) el.dialog.showModal();
  try {
    accept(await api('GET', '/api/themes'));
    if (themes.some((t) => t.id === id && !t.builtin)) showForm(id);
  } catch (err) {
    notify((err as Error).message, true);
  }
}

function showList(): void {
  el.form.hidden = true;
  el.cards.hidden = true;
  cardsView = null;
  el.pick.hidden = false;
  el.formError.textContent = '';
}

function showForm(id: string | null): void {
  editing = id;
  const t = id ? themes.find((x) => x.id === id) : undefined;
  el.formTitle.textContent = t ? `Edit “${t.nom}”` : 'New topic';
  el.save.textContent = t ? 'Save' : 'Save and use';
  const f = el.form.elements as unknown as Record<string, HTMLInputElement | HTMLTextAreaElement>;
  f.nom.value = t?.nom ?? '';
  sources = t ? t.sources.map((x) => ({ ...x })) : [];
  closeSourceMenu();
  el.srcLink.hidden = true;
  el.srcLinkInput.value = '';
  renderSources();
  f.contexte.value = t?.contexte ?? '';
  f.termes.value = t?.termes.join(', ') ?? '';
  el.formError.textContent = '';
  el.pick.hidden = true;
  el.cards.hidden = true;
  el.form.hidden = false;
  f.nom.focus();
}

el.list.addEventListener('click', async (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b || b.disabled) return;
  const { pick, refresh, edit } = b.dataset;
  const del = b.dataset.delete;
  if (pick) {
    // Même si le thème est déjà choisi : ses dossiers sont relus (documents ajoutés depuis).
    const data = await run(pick, () => api('POST', `/api/themes/${encodeURIComponent(pick)}/activer?background=1`));
    if (data) done(data, 'Topic');
  } else if (refresh) {
    const data = await run(refresh, () => api('POST', `/api/themes/${encodeURIComponent(refresh)}/actualiser?background=1`));
    if (data) done(data, 'Topic refreshed');
  } else if (b.dataset.cards) {
    void showCards(b.dataset.cards);
  } else if (edit) {
    showForm(edit);
  } else if (del) {
    const t = themes.find((x) => x.id === del);
    if (!t) return;
    const ok = confirm(`Delete the topic “${t.nom}”?\n\nYour Dropbox or Google Drive folders are not touched. The topic is moved to themes/.corbeille/ (recoverable).`);
    if (!ok) return;
    const data = await run(del, () => api('DELETE', `/api/themes/${encodeURIComponent(del)}`));
    if (data) {
      accept(data);
      notify(`Topic “${t.nom}” deleted.`);
    }
  }
});

el.form.addEventListener('submit', async (e) => {
  e.preventDefault();
  el.formError.textContent = '';
  const f = el.form.elements as unknown as Record<string, HTMLInputElement | HTMLTextAreaElement>;
  const body = { nom: f.nom.value, liens: sources.map((x) => x.lien), contexte: f.contexte.value, termes: f.termes.value };
  const id = editing;
  el.save.textContent = id ? 'Saving…' : 'Connecting documents…';
  const data = await run(id, () => (id ? api('PUT', `/api/themes/${encodeURIComponent(id)}?background=1`, body) : api('POST', '/api/themes?background=1', body)));
  el.save.textContent = id ? 'Save' : 'Save and use';
  if (!data) return;
  if (data.resume || data.erreur || data.loading) done(data, id ? 'Topic saved' : 'Topic connected');
  else {
    accept(data);
    showList();
  }
});

// ------------------------------------------------------------------ documents du thème (+ Ajouter)

function sourceDetail(s: ThemeSource): string {
  if (s.erreur) return s.erreur;
  if (s.kind === 'local') {
    const n = s.files === undefined ? '' : ` · ${s.files} document${s.files === 1 ? '' : 's'}`;
    return `${s.chemin ?? s.lien}${n}`;
  }
  if (!s.kind) return s.lien;
  const copy = s.syncedAt ? `copied ${new Date(s.syncedAt).toLocaleString('en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : 'downloaded on save';
  return `Shared link · ${copy}`;
}

function renderSources(): void {
  if (!sources.length) {
    el.srcList.innerHTML = `<p class="src-empty">No documents yet: add files or a folder.</p>`;
    return;
  }
  el.srcList.innerHTML = sources
    .map((s, i) => {
      const icon = s.kind === 'local' ? (s.fichier ? ICON.fichier : ICON.dossier) : ICON.lien;
      const name = s.kind === 'local' ? s.label : s.kind ? KIND_LABEL[s.kind] + (s.label !== KIND_LABEL[s.kind] ? ` · ${s.label}` : '') : 'Invalid link';
      return `<div class="src-row${s.erreur || !s.kind ? ' bad' : ''}">
        <span class="src-icon">${icon}</span>
        <span class="src-text"><b>${esc(name)}</b><small title="${esc(s.lien)}">${esc(sourceDetail(s))}</small></span>
        <button type="button" class="icon" data-src-remove="${i}" title="Remove from topic (nothing is deleted)">✕</button>
      </div>`;
    })
    .join('');
}

/** Ajoute des documents (sans doublon) ; un thème sans nom prend le nom du premier dossier. */
function addSources(list: ThemeSource[]): void {
  const fresh = list.filter((x) => !sources.some((s) => s.lien === x.lien));
  sources.push(...fresh);
  renderSources();
  const f = el.form.elements as unknown as Record<string, HTMLInputElement>;
  const folder = fresh.find((x) => x.kind === 'local' && !x.fichier && !x.erreur);
  if (!f.nom.value.trim() && !editing && folder) f.nom.value = folder.label.slice(0, 60);
  const bad = fresh.find((x) => x.erreur);
  el.formError.textContent = bad ? bad.erreur! : '';
}

async function postSources(url: string, body: unknown): Promise<ThemeSource[]> {
  const res = await request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { sources?: ThemeSource[]; erreur?: string };
  if (!res.ok) throw Object.assign(new Error(data.erreur || `Error ${res.status}`), { status: res.status });
  return data.sources ?? [];
}

function closeSourceMenu(): void {
  el.srcMenu.hidden = true;
  el.srcAdd.setAttribute('aria-expanded', 'false');
}

function setPicking(on: boolean): void {
  picking = on;
  el.srcAdd.disabled = on;
  el.srcBusy.hidden = !on;
  el.save.disabled = busy || on;
}

async function choose(type: 'fichiers' | 'dossier'): Promise<void> {
  el.formError.textContent = '';
  setPicking(true);
  try {
    const nom = (el.form.elements as unknown as Record<string, HTMLInputElement>).nom.value;
    addSources(await postSources('/api/sources/choisir', { type, theme: nom }));
  } catch (err) {
    showFormError(err);
    if ((err as { status?: number }).status === 501) showLinkField(); // pas de Finder : chemin ou lien à coller
  } finally {
    setPicking(false);
  }
}

function showLinkField(): void {
  el.srcLink.hidden = false;
  el.srcLinkInput.focus();
}

async function addLink(): Promise<void> {
  const lien = el.srcLinkInput.value.trim();
  if (!lien) return;
  el.formError.textContent = '';
  el.srcLinkOk.disabled = true;
  try {
    const [s] = await postSources('/api/sources/verifier', { liens: [lien] });
    if (s?.erreur) {
      el.formError.textContent = s.erreur;
      return;
    }
    if (s) addSources([s]);
    el.srcLinkInput.value = '';
    el.srcLink.hidden = true;
  } catch (err) {
    showFormError(err);
  } finally {
    el.srcLinkOk.disabled = false;
  }
}

el.srcAdd.addEventListener('click', () => {
  const open = el.srcMenu.hidden;
  el.srcMenu.hidden = !open;
  el.srcAdd.setAttribute('aria-expanded', String(open));
  if (open) el.srcMenu.querySelector<HTMLButtonElement>('button')?.focus();
});
el.srcMenu.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-src]');
  if (!b) return;
  closeSourceMenu();
  const kind = b.dataset.src;
  if (kind === 'lien') showLinkField();
  else void choose(kind === 'dossier' ? 'dossier' : 'fichiers');
});
el.srcMenu.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const items = [...el.srcMenu.querySelectorAll<HTMLButtonElement>('button')];
  const i = items.indexOf(document.activeElement as HTMLButtonElement);
  items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
});
document.addEventListener('click', (e) => {
  if (!el.srcMenu.hidden && !(e.target as HTMLElement).closest('.src-add')) closeSourceMenu();
});
// Échap ferme d'abord le menu (sinon il fermerait toute la fenêtre des thèmes).
el.dialog.addEventListener('cancel', (e) => {
  if (!el.srcMenu.hidden) {
    e.preventDefault();
    closeSourceMenu();
    el.srcAdd.focus();
  }
});
el.srcList.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-src-remove]');
  if (!b) return;
  sources.splice(Number(b.dataset.srcRemove), 1);
  el.formError.textContent = '';
  renderSources();
});
el.srcLinkOk.addEventListener('click', () => void addLink());
el.srcLinkInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault(); // n'enregistre pas le thème
    void addLink();
  }
});

// ------------------------------------------------------------------ fiches d'un thème

function elapsed(startedAt: number): string {
  const s = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

const usd = (x: number) => `$${x < 0.1 ? x.toFixed(2) : (Math.ceil(x * 20) / 20).toFixed(2)}`;

async function showCards(id: string): Promise<void> {
  try {
    const res = await request(`/api/themes/${encodeURIComponent(id)}/fiches`);
    const data = (await res.json()) as CardsView & { erreur?: string };
    if (!res.ok) throw new Error(data.erreur || `Error ${res.status}`);
    cardsView = data;
    el.pick.hidden = true;
    el.form.hidden = true;
    el.cards.hidden = false;
    renderCards();
  } catch (err) {
    notify((err as Error).message, true);
  }
}

function renderCards(): void {
  const v = cardsView;
  if (!v) return;
  const job = status?.cardJob ?? null;
  const mine = job?.themeId === v.id;
  el.cardsTitle.textContent = `Cards for “${v.nom}”`;
  el.generate.hidden = v.builtin;
  el.generate.textContent = v.fiches.length ? 'Regenerate' : 'Generate cards';
  el.generate.disabled = !!job || !v.docs;
  el.generate.title = !v.docs ? 'No documents read for this topic' : job && !mine ? `Generation in progress for “${job.nom}”` : `Claude Opus 5.5 · 1 to 3 minutes · about ${usd(v.estimationUsd)}`;

  const n = v.fiches.length;
  const cardsWord = `card${n === 1 ? '' : 's'}`;
  let line: string;
  if (mine) {
    line = `Generating cards… ${elapsed(job!.startedAt)}${job!.chars ? ` · ${job!.chars.toLocaleString('en-US')} characters written` : ' · the model is reading the documents and thinking'}. You can close this window and carry on.`;
  } else if (v.builtin) {
    line = `${n} hand-written ${cardsWord} (prep/arguments.yaml). They show up instantly when the other person says something close to a trigger phrase.`;
  } else if (n) {
    line = `${n} ${cardsWord}. Review them and remove any that are wrong or unhelpful: they show up instantly during the call when the other person says something close to a trigger phrase.`;
  } else {
    line = v.docs
      ? `No cards: Dialog relies on AI suggestions alone (about 1 second). Generate instant prepared answers from the topic's ${v.docs} document${v.docs === 1 ? '' : 's'}: 1 to 3 minutes, about ${usd(v.estimationUsd)}.`
      : 'No documents read for this topic: add documents first (Edit).';
  }
  el.cardsStatus.textContent = line;
  el.cardsStatus.classList.toggle('busy', mine);

  el.ficheList.innerHTML = v.fiches.length
    ? v.fiches
        .map(
          (c) => `<div class="fiche-item">
            <div class="fiche-top"><span class="fiche-id">${esc(c.id)}</span>${v.builtin ? '' : `<button type="button" data-remove="${esc(c.id)}">Remove</button>`}</div>
            <div class="fiche-triggers">“${c.declencheurs.slice(0, 4).map(esc).join('” · “')}”${c.declencheurs.length > 4 ? ` · +${c.declencheurs.length - 4}` : ''}</div>
            <div class="fiche-answer">${esc(c.reponse)}</div>
            ${c.faits.length ? `<ul>${c.faits.map((x) => `<li>${esc(x.texte)}${x.source ? ` <span class="src">${esc(x.source)}</span>` : ''}</li>`).join('')}</ul>` : ''}
          </div>`,
        )
        .join('')
    : `<div class="fiche-empty">${mine ? 'Cards will appear here when generation finishes.' : 'No cards yet.'}</div>`;

  clearInterval(ticker);
  if (mine) ticker = window.setInterval(() => (cardsView ? renderCardsStatusOnly() : clearInterval(ticker)), 1000);
}

/** Rafraîchit seulement la ligne d'état (compteur de secondes) sans reconstruire la liste. */
function renderCardsStatusOnly(): void {
  const job = status?.cardJob;
  if (!cardsView || job?.themeId !== cardsView.id) return;
  el.cardsStatus.textContent = el.cardsStatus.textContent!.replace(/^Generating cards… [^·.]+/, `Generating cards… ${elapsed(job.startedAt)} `);
}

el.generate.onclick = async () => {
  const v = cardsView;
  if (!v) return;
  const n = v.fiches.length;
  const replace = n ? `\nThe current ${n === 1 ? 'card' : `${n} cards`} will be replaced (a copy is kept in the topic's folder).` : '';
  const ok = confirm(
    `Generate cards for “${v.nom}” with Claude Opus 5.5?\n\n1 to 3 minutes, about ${usd(v.estimationUsd)}, billed to your Anthropic key.${replace}\nYou can keep using Dialog while the cards are being generated.`,
  );
  if (!ok) return;
  try {
    const res = await request(`/api/themes/${encodeURIComponent(v.id)}/fiches`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const data = (await res.json()) as CardsView & { erreur?: string };
    if (!res.ok) throw new Error(data.erreur || `Error ${res.status}`);
    cardsView = data;
    if (status && data.generation) status = { ...status, cardJob: data.generation };
    renderCards();
    notify(`Generating cards for “${v.nom}”: 1 to 3 minutes.`);
  } catch (err) {
    notify((err as Error).message, true);
  }
};

el.ficheList.addEventListener('click', async (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-remove]');
  const v = cardsView;
  if (!b || !v) return;
  const cardId = b.dataset.remove!;
  if (!confirm(`Remove the card “${cardId}”?`)) return;
  try {
    const res = await request(`/api/themes/${encodeURIComponent(v.id)}/fiches/${encodeURIComponent(cardId)}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const data = (await res.json()) as CardsView & { erreur?: string };
    if (!res.ok) throw new Error(data.erreur || `Error ${res.status}`);
    cardsView = data;
    renderCards();
    const t = themes.find((x) => x.id === v.id);
    if (t) t.fiches = data.fiches.length;
  } catch (err) {
    notify((err as Error).message, true);
  }
});

el.cards.querySelector<HTMLButtonElement>('[data-back]')!.onclick = () => {
  showList();
  api('GET', '/api/themes').then(accept, () => {});
};

el.add.onclick = () => showForm(null);
el.form.querySelector<HTMLButtonElement>('[data-cancel]')!.onclick = () => (themes.some((t) => !t.builtin) ? showList() : el.dialog.close());
el.dialog.querySelector<HTMLButtonElement>('[data-close]')!.onclick = () => el.dialog.close();
el.dialog.addEventListener('close', () => {
  cardsView = null;
  clearInterval(ticker);
});
el.button.onclick = () => openThemes();

/** Met à jour le bouton du bandeau et les rappels du thème choisi. */
export function applyThemeStatus(s: StatusPayload, onNotify: typeof notify): void {
  status = s;
  notify = onNotify;
  const t = s.theme;
  // Étape en premier : le bouton est étroit, la fin du libellé est coupée.
  const step = s.themeStep ? s.themeStep.charAt(0).toUpperCase() + s.themeStep.slice(1) : '';
  const label = s.themeLoading
    ? step
      ? `${step} · ${s.themeLoading}`
      : `Loading “${s.themeLoading}”…`
    : t
      ? step
        ? `${step} · ${t.nom}`
        : `${t.nom} · ${t.docs} doc${t.docs === 1 ? '' : 's'}`
      : 'Choose a topic';
  el.name.textContent = label;
  el.button.classList.toggle('loading', !!s.themeLoading || !!s.themeStep);
  const stepTip = s.themeStep ? `Summarizing the long documents into key points (${s.themeStep.replace(/^\D+/, '')}), once: they are kept for the next calls.\n` : '';
  el.button.title = t ? `${stepTip}Topic: ${t.nom}\n${t.report.join('\n') || 'No documents connected'}\n\nClick to change (T)` : 'Choose the topic of the call (T)';
  for (const id of ['#empty-theme-name', '#consent-theme-name']) {
    const node = document.querySelector(id);
    if (node) node.textContent = t ? `${t.nom} (${t.docs} document${t.docs === 1 ? '' : 's'})` : '…';
  }
  if (t && actif !== t.id) actif = t.id;
  const jobEnded = prevJob && !s.cardJob;
  prevJob = s.cardJob?.themeId ?? null;
  if (el.dialog.open && !el.pick.hidden) {
    render();
    if (jobEnded) api('GET', '/api/themes').then(accept, () => {}); // nombre de fiches à jour
  }
  if (cardsView) {
    if (jobEnded) void showCards(cardsView.id); // génération terminée : nouvelles fiches
    else renderCards();
  }
}

let prevJob: string | null = null;
