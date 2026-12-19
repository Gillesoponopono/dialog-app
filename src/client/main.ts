import {
  CHANNEL_BYTE,
  type CardPayload,
  type ClientMsg,
  type Fait,
  type ServerMsg,
  type Speaker,
  type StatusPayload,
  type ThemeStatus,
  type TurnLatency,
  type UsagePayload,
} from '../shared/protocol.ts';
import { questionAsked } from '../shared/question-match.ts';
import { parseSuggestion } from '../shared/suggestion-format.ts';
import { AudioCapture } from './audio.ts';
import { request } from './net.ts';
import { applyRoleStatus, openRole } from './role.ts';
import { applyThemeStatus, editTheme, openThemes, serverBack } from './themes.ts';

// ------------------------------------------------------------------ utilitaires

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const wall = () => performance.timeOrigin + performance.now();
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const fmtMs = (ms: number) => (Math.abs(ms) >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`);
const signed = (ms: number) => (ms >= 0 ? '+' : '−') + fmtMs(Math.abs(ms));

const el = {
  main: $('main'),
  live: $('#live'),
  engines: $('#engines'),
  warnings: $('#warnings'),
  transcript: $('#transcript'),
  now: $('#now'),
  answers: $('#answers'),
  hud: $('#hud'),
  toast: $('#toast'),
  notice: $('#notice'),
  noticeText: $('#notice-text'),
  noticeOpen: $<HTMLButtonElement>('#notice-open'),
  start: $<HTMLButtonElement>('#btn-start'),
  replay: $<HTMLButtonElement>('#btn-replay'),
  pause: $<HTMLButtonElement>('#btn-pause'),
  stop: $<HTMLButtonElement>('#btn-stop'),
  save: $<HTMLInputElement>('#chk-save'),
  download: $<HTMLButtonElement>('#btn-download'),
  consent: $<HTMLDialogElement>('#consent'),
  replayDialog: $<HTMLDialogElement>('#replay-dialog'),
  replaySelect: $<HTMLSelectElement>('#replay-select'),
  replayFile: $<HTMLInputElement>('#replay-file'),
  replayMic: $<HTMLInputElement>('#replay-mic'),
  vu: { moi: $('#vu-moi'), eux: $('#vu-eux') } as Record<Speaker, HTMLElement>,
  meet: $('#meet'),
  meetVideo: $<HTMLVideoElement>('#meet-video'),
  notesMain: $('#notes-main'),
  notesLive: $('#notes-live'),
  notesContext: $('#notes-context'),
  notesDocs: $('#notes-docs'),
  notesDocsCount: $('#notes-docs-count'),
  editNotes: $<HTMLButtonElement>('[data-edit-notes]'),
  docReader: $('#doc-reader'),
  docTitle: $('#doc-title'),
  docText: $('#doc-text'),
  docDigest: $('#doc-digest'),
  docDigestText: $('#doc-digest-text'),
  docFullLabel: $('#doc-full-label'),
  docPos: $('#doc-pos'),
  questions: $('#questions-list'),
  meterBtn: $<HTMLButtonElement>('#meter-btn'),
  meterCost: $('#meter-cost'),
  meterTokens: $('#meter-tokens'),
  meterLat: $('#meter-lat'),
  meterLatSub: $('#meter-lat-sub'),
};

// ------------------------------------------------------------------ WebSocket

let ws: WebSocket | null = null;
let status: StatusPayload | null = null;

function connect(): void {
  ws = new WebSocket(`ws://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => {
    send({ type: 'hello' });
    serverBack();
  };
  ws.onmessage = (e) => onServer(JSON.parse(e.data as string) as ServerMsg);
  ws.onclose = () => {
    setLive('off', 'Server disconnected');
    stopCapture();
    setTimeout(connect, 1000);
  };
}

function send(msg: ClientMsg): void {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

// ------------------------------------------------------------------ audio

const capture = new AudioCapture();
const streamStarted: Record<Speaker, boolean> = { moi: false, eux: false };
let capturing = false;
let paused = false;

capture.onFrame = (speaker, pcm, rms) => {
  updateVu(speaker, rms);
  if (!capturing || paused || ws?.readyState !== WebSocket.OPEN) return;
  if (!streamStarted[speaker]) {
    streamStarted[speaker] = true;
    // Instant de capture du premier échantillon : la trame (80 ms) vient de se terminer.
    send({ type: 'stream-start', speaker, captureStartAt: wall() - 80 - 8 });
  }
  const out = new Uint8Array(1 + pcm.byteLength);
  out[0] = CHANNEL_BYTE[speaker];
  out.set(new Uint8Array(pcm), 1);
  ws.send(out);
};
capture.onEnded = (reason, replay) => {
  toast(reason);
  // Fin d'un rejeu : on laisse 4 s pour que la dernière fin de tour et la dernière suggestion arrivent.
  if (replay) setTimeout(() => capturing && stopCall(), 4000);
  else stopCall();
};

// ------------------------------------------------------------------ image de l'onglet Meet

let meetStream: MediaStream | null = null;
let meetHidden = readPref('meet-hidden') === '1';

capture.onVideo = (stream) => {
  meetStream = stream;
  el.meetVideo.srcObject = stream;
  if (stream) void el.meetVideo.play().catch(() => {});
  renderMeet();
};

function renderMeet(): void {
  el.meet.hidden = !meetStream || meetHidden;
}

function toggleMeet(): void {
  meetHidden = !meetHidden;
  writePref('meet-hidden', meetHidden ? '1' : '0');
  renderMeet();
  if (meetStream) toast(meetHidden ? 'Meet video hidden: press M to show it again.' : 'Meet video shown.');
}

$('#meet-hide').onclick = toggleMeet;

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePref(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* stockage indisponible */
  }
}

function updateVu(speaker: Speaker, rms: number): void {
  const level = Math.max(0, Math.min(1, (20 * Math.log10(rms + 1e-9) + 60) / 55));
  el.vu[speaker].style.setProperty('--level', String(level));
}

function stopCapture(): void {
  capturing = false;
  capture.stop();
  streamStarted.moi = streamStarted.eux = false;
  updateVu('moi', 0);
  updateVu('eux', 0);
}

// ------------------------------------------------------------------ démarrage / arrêt

async function startCall(): Promise<void> {
  el.consent.showModal();
}

el.consent.addEventListener('close', async () => {
  if (el.consent.returnValue !== 'ok') return;
  try {
    resetBoard();
    newCallLog('live');
    capturing = true;
    paused = false;
    send({ type: 'start', mode: 'live', channels: ['moi', 'eux'], saveSession: el.save.checked });
    await capture.startLive(true);
    if (!capturing) capture.stop(); // le serveur a refusé le démarrage pendant les demandes d'autorisation
  } catch (err) {
    stopCapture();
    send({ type: 'stop' });
    toast(err instanceof DOMException && err.name === 'NotAllowedError' ? 'Permission denied (microphone or tab sharing).' : (err as Error).message, true);
  }
});

async function openReplay(): Promise<void> {
  const names = status?.replays ?? [];
  el.replaySelect.innerHTML = names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('') || '<option value="">(no recording in samples/)</option>';
  el.replayDialog.showModal();
}

el.replayDialog.addEventListener('close', async () => {
  if (el.replayDialog.returnValue !== 'ok') return;
  try {
    const file = el.replayFile.files?.[0];
    let eux: ArrayBuffer;
    let moi: ArrayBuffer | null = null;
    let replayName: string | undefined;
    if (file) {
      eux = await file.arrayBuffer();
    } else {
      replayName = el.replaySelect.value;
      if (!replayName) throw new Error('Choose a recording or a file.');
      eux = await (await fetch(`/samples/${replayName}-eux.wav`)).arrayBuffer();
      const r = await fetch(`/samples/${replayName}-moi.wav`);
      if (r.ok) moi = await r.arrayBuffer();
    }
    const withMoi = !!moi || el.replayMic.checked;
    resetBoard();
    newCallLog('replay');
    capturing = true;
    paused = false;
    send({ type: 'start', mode: 'replay', channels: withMoi ? ['moi', 'eux'] : ['eux'], replayName, saveSession: el.save.checked });
    await capture.startReplay(eux, moi, el.replayMic.checked && !moi);
    if (!capturing) capture.stop();
  } catch (err) {
    stopCapture();
    send({ type: 'stop' });
    toast((err as Error).message, true);
  }
});

function stopCall(): void {
  stopCapture();
  send({ type: 'stop' });
}

function togglePause(): void {
  if (!status?.listening) return;
  paused = !paused;
  if (!paused) streamStarted.moi = streamStarted.eux = false; // nouvelle référence de temps
  send({ type: 'pause', paused });
}

el.start.onclick = startCall;
el.replay.onclick = openReplay;
el.stop.onclick = stopCall;
el.pause.onclick = togglePause;

// ------------------------------------------------------------------ messages du serveur

function onServer(msg: ServerMsg): void {
  switch (msg.type) {
    case 'status':
      applyStatus(msg.status);
      break;
    case 'transcript':
      renderTranscript(msg.speaker, msg.turnId, msg.text, msg.final, msg.at);
      break;
    case 'card':
      renderCard(msg.ref, msg.card, msg.score, msg.via, msg.repeat);
      break;
    case 'ai-start':
      startAi(msg.ref, msg.trigger, msg.speculative);
      break;
    case 'ai-delta':
      appendAi(msg.ref, msg.text);
      break;
    case 'ai-end':
      endAi(msg.ref, msg.status, msg.error);
      break;
    case 'latency':
      latencies.set(msg.entry.turnId, msg.entry);
      renderHud();
      break;
    case 'usage':
      usage = msg.usage;
      renderHud();
      break;
    case 'saved':
      showSaved(msg.dir, msg.files);
      break;
    case 'replay-done':
      break;
    case 'error':
      toast(msg.message, true);
      break;
    case 'info':
      toast(msg.message);
      break;
  }
}

function applyStatus(s: StatusPayload): void {
  if (status?.listening && !s.listening && callLog.meta && !callLog.meta.endedAt) callLog.meta.endedAt = Date.now();
  status = s;
  if (s.listening && s.paused) setLive('paused', 'Paused');
  else if (s.listening) setLive('on', 'Listening');
  else setLive('off', 'Stopped');
  if (!s.listening && capturing) stopCapture();
  el.start.disabled = s.listening || !!s.themeLoading;
  el.replay.disabled = s.listening || !!s.themeLoading;
  applyThemeStatus(s, toast);
  applyRoleStatus(s, toast);
  renderThemeNotes(s.theme);
  el.stop.disabled = !s.listening;
  el.pause.disabled = !s.listening;
  el.pause.textContent = s.paused ? 'Resume' : 'Pause';
  if (!s.listening) el.save.checked = s.saveSession;
  const ai = s.aiReady ? `${s.ai} ${s.aiWarm ? '· cache warm ✓' : '· cache cold'}` : s.ai;
  el.engines.innerHTML = [
    `<span title="Transcription: ${esc(s.stt)}"><b>Speech</b> ${esc(s.stt)}</span>`,
    `<span title="${esc(s.aiWarmInfo ?? ai)}"><b>AI</b> ${esc(ai)}</span>`,
    `<span><b>Cards</b> ${s.cards} ${s.semantic ? '(meaning ✓)' : '(keywords)'} · <b>Docs</b> ${s.dossierDocs}</span>`,
  ].join('');
  renderWarnings(s);
  if (s.listening) hideNotice();
  updateDownload();
}

// ------------------------------------------------------------------ avertissements (à gauche de l'image)
// Deux avertissements visibles, les autres repliés ; Google Docs privés : bouton « Get from Google ».

let googleBusy = false;

function renderWarnings(s: StatusPayload): void {
  const wasOpen = el.warnings.querySelector<HTMLDetailsElement>('details.more')?.open ?? false;
  const howOpen = el.warnings.querySelector<HTMLDetailsElement>('.update-note details')?.open ?? false;
  const parts: string[] = [];
  const u = s.update;
  if (u) {
    const notes = u.notes.slice(0, 5).map((n) => `<li>${esc(n)}</li>`).join('');
    parts.push(
      `<div class="update-note"><b>✨ New version of Dialog available</b> <span class="update-num">(version ${u.latest}, ${esc(u.date)})</span>` +
        (notes ? `<ul>${notes}</ul>` : '') +
        `<details${howOpen ? ' open' : ''}><summary>How to update</summary>` +
        `In the Terminal window where Dialog runs: press <kbd>Ctrl</kbd>+<kbd>C</kbd>, type <code>npm run update</code> and press Return, then <code>npm start</code>. ` +
        `Your topics, documents, keys and settings are kept.</details></div>`,
    );
  }
  const google = s.theme?.google ?? [];
  if (google.length) {
    const n = google.length;
    const names = esc(google.slice(0, 25).join('\n') + (n > 25 ? `\n… and ${n - 25} more` : ''));
    parts.push(
      `<div class="google-get"><span>🔒 ${n} private Google file${n === 1 ? '' : 's'} to fetch with your Google account.</span>` +
        `<button type="button" data-google-get title="${names}" ${googleBusy || s.listening ? 'disabled' : ''}>${googleBusy ? 'Waiting for Chrome…' : 'Get from Google'}</button></div>`,
    );
  }
  const w = s.warnings;
  parts.push(...w.slice(0, 2).map((x) => `<div>⚠ ${esc(x)}</div>`));
  if (w.length > 2) {
    const more = w.length - 2;
    parts.push(`<details class="more"${wasOpen ? ' open' : ''}><summary>${more} more warning${more === 1 ? '' : 's'}</summary>${w.slice(2).map((x) => `<div>⚠ ${esc(x)}</div>`).join('')}</details>`);
  }
  el.warnings.innerHTML = parts.join('');
}

async function getGoogleDocs(): Promise<void> {
  const t = status?.theme;
  if (!t || googleBusy) return;
  googleBusy = true;
  renderWarnings(status!);
  toast('Chrome opens each Google file to download it with your Google account (the tabs close by themselves). If Google asks you to sign in, do it in that tab. Dialog waits up to 3 minutes.');
  try {
    const res = await request(`/api/themes/${encodeURIComponent(t.id)}/google`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const r = (await res.json().catch(() => ({}))) as { got?: string[]; missing?: string[]; erreur?: string };
    if (!res.ok) throw new Error(r.erreur || `Error ${res.status}`);
    const got = r.got?.length ?? 0;
    const missing = r.missing ?? [];
    if (!missing.length) toast(`${got} Google file${got === 1 ? '' : 's'} read.`);
    else {
      const list = missing.slice(0, 2).join(', ') + (missing.length > 2 ? `, and ${missing.length - 2} more` : '');
      toast(`${got} read. Not received within 3 minutes: ${list}. Check Chrome (sign-in page, or “Ask where to save” in its download settings), then click again.`, !got);
    }
  } catch (err) {
    toast((err as Error).message, true);
  } finally {
    googleBusy = false;
    if (status) renderWarnings(status);
  }
}

function setLive(state: 'on' | 'off' | 'paused', label: string): void {
  el.live.className = `live ${state}`;
  el.live.textContent = `● ${label}`;
}

// ------------------------------------------------------------------ transcription (en bas)

const turnEls = new Map<string, HTMLElement>();

function renderTranscript(speaker: Speaker, turnId: string, text: string, final: boolean, at: number): void {
  logTranscript(speaker, turnId, text, at);
  const atBottom = el.transcript.scrollHeight - el.transcript.scrollTop - el.transcript.clientHeight < 40;
  let line = turnEls.get(turnId);
  if (!line) {
    line = document.createElement('div');
    line.className = `turn ${speaker}`;
    line.innerHTML = `<span class="who">${speaker === 'eux' ? 'Them' : 'Me'}</span><span class="text"></span>`;
    el.transcript.appendChild(line);
    turnEls.set(turnId, line);
    while (el.transcript.children.length > 300) {
      el.transcript.firstElementChild?.remove();
    }
  }
  line.classList.toggle('interim', !final);
  (line.querySelector('.text') as HTMLElement).textContent = text;
  if (atBottom) el.transcript.scrollTop = el.transcript.scrollHeight;
  if (final) trackAsked(speaker, turnId, text);
}

// ------------------------------------------------------------------ transcription complète à télécharger
// L'écran garde les 300 dernières lignes ; ce journal garde tout l'appel, en mémoire seulement, jusqu'au
// prochain appel (ou au rechargement de la page). Bouton « Download transcript », à droite de l'image de Meet.

interface CallMeta {
  mode: 'live' | 'replay';
  startedAt: number;
  endedAt?: number;
  topic: string | null;
  role: string | null;
}

const callLog = {
  meta: null as CallMeta | null,
  lines: new Map<string, { speaker: Speaker; at: number; text: string }>(),
  downloaded: false,
};

function newCallLog(mode: CallMeta['mode']): void {
  callLog.meta = { mode, startedAt: Date.now(), topic: status?.theme?.nom ?? null, role: status?.theme?.role.label ?? null };
  callLog.lines.clear();
  callLog.downloaded = false;
  updateDownload();
}

function logTranscript(speaker: Speaker, turnId: string, text: string, at: number): void {
  const line = callLog.lines.get(turnId);
  if (line) line.text = text;
  else callLog.lines.set(turnId, { speaker, at, text });
  updateDownload();
}

function updateDownload(): void {
  const has = [...callLog.lines.values()].some((l) => l.text.trim());
  el.download.disabled = !has;
  // Mis en avant une fois l'appel terminé, tant que la transcription n'a pas été téléchargée.
  el.download.classList.toggle('ready', has && !status?.listening && !callLog.downloaded);
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const clock = (t: number, seconds = true) => {
  const d = new Date(t);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}${seconds ? `:${pad2(d.getSeconds())}` : ''}`;
};

function transcriptText(): string {
  const meta = callLog.meta;
  const lines = [...callLog.lines.values()].filter((l) => l.text.trim());
  const start = meta?.startedAt ?? lines[0]?.at ?? Date.now();
  const end = meta?.endedAt;
  const minutes = Math.round(((end ?? Date.now()) - start) / 60000);
  const day = new Date(start).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const span = end ? `${clock(start, false)} – ${clock(end, false)} (${minutes < 1 ? 'under 1 min' : `${minutes} min`})` : `from ${clock(start, false)} (call in progress)`;
  const topic = meta ? meta.topic : (status?.theme?.nom ?? null);
  const role = meta ? meta.role : (status?.theme?.role.label ?? null);
  const head = ['Dialog · Call transcript', `${day} · ${span}`];
  const about = [topic && `Topic: ${topic}`, role && `Role: ${role}`].filter(Boolean).join(' · ');
  if (about) head.push(about);
  if (meta?.mode === 'replay') head.push('Test mode (replayed recording)');
  head.push('"Me" is your microphone, "Them" is the Meet tab.');
  const body = lines.map((l) => `[${clock(l.at)}] ${l.speaker === 'eux' ? 'Them' : 'Me'}: ${l.text.trim()}`);
  return `${head.join('\n')}\n\n${body.join('\n\n')}\n`;
}

function downloadTranscript(): void {
  const start = new Date(callLog.meta?.startedAt ?? Date.now());
  const name = `dialog-transcript-${start.getFullYear()}-${pad2(start.getMonth() + 1)}-${pad2(start.getDate())}-${pad2(start.getHours())}h${pad2(start.getMinutes())}.txt`;
  // UTF-8 avec BOM : Word et le Bloc-notes reconnaissent les accents sans demander l'encodage.
  const url = URL.createObjectURL(new Blob(['\ufeff', transcriptText()], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  callLog.downloaded = true;
  updateDownload();
  toast(`Transcript downloaded: ${name}`);
}

el.download.onclick = downloadTranscript;

// ------------------------------------------------------------------ réponses à dire (centre)
//
// Une suggestion se répartit sur l'écran : la réponse à dire en une phrase, en gros, sous l'image
// de Meet ; la réponse complète et son commentaire dans le fil des réponses (comme la
// transcription) ; les faits à citer dans « Internal notes » (gauche) ; la question à poser à
// droite. Le lien entre tout cela est la référence de la suggestion (`ref`).

const MAX_ANSWERS = 200;
const answerEls = new Map<string, HTMLElement>(); // ref -> ligne du fil des réponses
const answerByFiche = new Map<string, HTMLElement>(); // id de fiche -> ligne (pour ne pas la répéter)
const aiText = new Map<string, string>();
const aiAcked = new Set<string>();
let nowRef: string | null = null;
const emptyNow = el.now.innerHTML;

/** Signale au serveur l'instant où la réponse est réellement visible (après peinture). */
function ackRendered(ref: string, kind: 'card' | 'ai'): void {
  if (document.hidden) {
    send({ type: 'rendered', ref, kind, at: wall() });
    return;
  }
  requestAnimationFrame(() => requestAnimationFrame((ts) => send({ type: 'rendered', ref, kind, at: performance.timeOrigin + ts })));
}

/** Première phrase (au moins 12 caractères, pour ne pas couper après « M. » ou « 1. »). */
export function firstSentence(text: string): string {
  const t = text.trim();
  const re = /[.!?…](?=\s|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    if (m.index + 1 >= 12) return t.slice(0, m.index + 1);
  }
  return t;
}

/** La réponse à dire, en une phrase, juste sous l'image de Meet. */
function setNow(ref: string, kind: 'fiche' | 'ia', text: string, about: string, streaming = false): void {
  nowRef = ref;
  el.now.className = `now ${kind}${streaming ? ' streaming' : ''}`;
  el.now.innerHTML = `<div class="now-head"><span class="tag">${kind === 'fiche' ? 'Card' : 'AI'}</span><span class="now-about">${esc(about)}</span></div>
    <p class="now-text">${esc(firstSentence(text))}</p>`;
}

function clearNow(): void {
  nowRef = null;
  el.now.className = 'now';
  el.now.innerHTML = emptyNow;
}

/** Ajoute une ligne au fil des réponses (en bas, comme la transcription). */
function addAnswer(ref: string, kind: 'fiche' | 'ia'): HTMLElement {
  const atBottom = el.answers.scrollHeight - el.answers.scrollTop - el.answers.clientHeight < 40;
  const row = document.createElement('div');
  row.className = `turn ans ${kind}`;
  row.dataset.ref = ref;
  row.innerHTML = `<span class="who">${kind === 'fiche' ? 'Card' : 'AI'}</span><span class="text"><span class="ans-about"></span><span class="ans-text"></span><span class="ans-meta"></span></span>`;
  el.answers.appendChild(row);
  answerEls.set(ref, row);
  while (el.answers.children.length > MAX_ANSWERS) removeAnswer((el.answers.firstElementChild as HTMLElement).dataset.ref!);
  if (atBottom) el.answers.scrollTop = el.answers.scrollHeight;
  return row;
}

function fillAnswer(row: HTMLElement, about: string, text: string, meta = ''): void {
  (row.querySelector('.ans-about') as HTMLElement).textContent = about;
  (row.querySelector('.ans-text') as HTMLElement).textContent = text;
  (row.querySelector('.ans-meta') as HTMLElement).textContent = meta;
}

function removeAnswer(ref: string): void {
  const row = answerEls.get(ref);
  if (!row) return;
  answerEls.delete(ref);
  if (row.dataset.fiche && answerByFiche.get(row.dataset.fiche) === row) answerByFiche.delete(row.dataset.fiche);
  row.remove();
}

function flash(row: HTMLElement): void {
  row.classList.add('flash');
  setTimeout(() => row.classList.remove('flash'), 1200);
}

function factsHtml(faits: { texte: string; source?: string }[]): string {
  if (!faits.length) return '';
  return `<ul class="facts">${faits
    .map((f) => `<li>${esc(f.texte)}${f.source ? ` <span class="src">${esc(f.source)}</span>` : ''}</li>`)
    .join('')}</ul>`;
}

function renderCard(ref: string, card: CardPayload, score: number, via: string, repeat: boolean): void {
  const about = card.id.replace(/[-_]+/g, ' ');
  const existing = answerByFiche.get(card.id);
  if (existing && repeat) {
    // Même fiche il y a peu : elle revient en gros, sans nouvelle ligne dans le fil.
    setNow(existing.dataset.ref!, 'fiche', card.reponse, about);
    flash(existing);
    bumpNotes(existing.dataset.ref!);
    ackRendered(ref, 'card');
    return;
  }
  if (existing) removeNotes(existing.dataset.ref!);
  const row = addAnswer(ref, 'fiche');
  row.dataset.fiche = card.id;
  answerByFiche.set(card.id, row);
  fillAnswer(row, about, card.reponse, `${card.source ? `${card.source} · ` : ''}${score.toFixed(2)} · ${via}`);
  setNow(ref, 'fiche', card.reponse, about);
  setNotes(ref, 'fiche', about, card.faits);
  ackRendered(ref, 'card');
}

function startAi(ref: string, trigger: string, speculative: boolean): void {
  // Une suggestion interrompue est remplacée par la nouvelle (avec ses faits et sa question).
  for (const old of [...el.answers.querySelectorAll<HTMLElement>('.turn.ans.ia.cancelled')]) removeAnswer(old.dataset.ref!);
  for (const old of [...el.notesLive.querySelectorAll<HTMLElement>('.note-group.cancelled')]) removeNotes(old.dataset.ref!);
  for (const old of [...el.questions.querySelectorAll<HTMLElement>('.q.cancelled')]) removeQuestion(old.dataset.ref!);
  const row = addAnswer(ref, 'ia');
  row.classList.add('streaming');
  row.title = speculative ? 'Prepared while the sentence was ending (confirmed)' : '';
  fillAnswer(row, trigger, '');
  aiText.set(ref, '');
}

function appendAi(ref: string, delta: string): void {
  const row = answerEls.get(ref);
  if (!row) return;
  const raw = (aiText.get(ref) ?? '') + delta;
  aiText.set(ref, raw);
  const p = parseSuggestion(raw);
  fillAnswer(row, p.dit, p.reponse);
  if (p.reponse) setNow(ref, 'ia', p.reponse, p.dit, true);
  setNotes(ref, 'ia', p.dit, p.faits);
  if (p.question) setQuestion(ref, p.question);
  if (!aiAcked.has(ref) && (p.reponse || p.dit)) {
    aiAcked.add(ref);
    ackRendered(ref, 'ai');
  }
}

function endAi(ref: string, st: string, error?: string): void {
  const row = answerEls.get(ref);
  if (!row) return;
  row.classList.remove('streaming');
  if (nowRef === ref) el.now.classList.remove('streaming');
  const ok = st !== 'cancelled' && st !== 'error';
  finishQuestion(ref, ok);
  if (!ok) noteEls.get(ref)?.classList.add('cancelled');
  const said = parseSuggestion(aiText.get(ref) ?? '').reponse;
  if (ok && !said) {
    removeAnswer(ref); // rien à dire (politesse, banalité)
    return;
  }
  if (!ok) {
    row.classList.add('cancelled');
    (row.querySelector('.ans-meta') as HTMLElement).textContent = st === 'cancelled' ? 'interrupted, they kept talking' : (error ?? 'error');
    if (nowRef === ref) el.now.classList.add('cancelled');
  }
}

// ------------------------------------------------------------------ notes internes (gauche)

const MAX_NOTE_GROUPS = 6;
const noteEls = new Map<string, HTMLElement>(); // ref -> faits à citer de la suggestion

function setNotes(ref: string, kind: 'fiche' | 'ia', about: string, faits: Fait[]): void {
  let group = noteEls.get(ref);
  if (!faits.length) return;
  if (!group) {
    for (const g of el.notesLive.querySelectorAll('.note-group.fresh')) g.classList.remove('fresh');
    group = document.createElement('div');
    group.className = `note-group ${kind} fresh`;
    group.dataset.ref = ref;
    el.notesLive.prepend(group);
    noteEls.set(ref, group);
    for (const old of [...el.notesLive.children].slice(MAX_NOTE_GROUPS)) removeNotes((old as HTMLElement).dataset.ref!);
  }
  group.innerHTML = `<div class="note-about"><b>${kind === 'fiche' ? 'Card' : 'AI'}</b>${esc(about)}</div>${factsHtml(faits)}`;
}

function bumpNotes(ref: string): void {
  const group = noteEls.get(ref);
  if (!group) return;
  for (const g of el.notesLive.querySelectorAll('.note-group.fresh')) g.classList.remove('fresh');
  group.classList.add('fresh');
  el.notesLive.prepend(group);
}

function removeNotes(ref: string): void {
  noteEls.get(ref)?.remove();
  noteEls.delete(ref);
}

/** Notes et documents du sujet, sous les faits de l'appel. Redessinés seulement s'ils changent. */
let themeNotesKey = '';
function renderThemeNotes(t: ThemeStatus | null): void {
  const key = t ? `${t.id}\0${t.docs}\0${t.contexte}\0${t.documents.join('\n')}\0${t.summaries.join('\n')}` : '';
  if (key === themeNotesKey) return;
  themeNotesKey = key;
  closeDoc();
  const contexte = t?.contexte ?? '';
  if (contexte) el.notesContext.innerHTML = markdownLite(contexte);
  else el.notesContext.textContent = t?.builtin ? 'No notes.' : 'No notes for this topic yet. “Edit”: your company, the other person, the goal, the key points.';
  el.notesContext.classList.toggle('empty', !contexte);
  el.editNotes.hidden = !t || t.builtin;
  const docs = t?.documents ?? [];
  el.notesDocsCount.textContent = t ? `(${t.docs})` : '';
  const shown = docs.slice(0, 80);
  const sums = new Set(t?.summaries ?? []);
  let html = shown
    .map((d, i) => {
      const kp = sums.has(d);
      const tip = kp ? `Read “${d}”: Claude gets its key points, plus passages of the full text` : `Read “${d}”`;
      return `<li><button type="button" class="doc-link" data-doc="${i}" title="${esc(tip)}">${kp ? '<span class="kp">key points</span>' : ''}${esc(d)}</button></li>`;
    })
    .join('');
  if (t && t.docs > shown.length) html += `<li class="more">… and ${t.docs - shown.length} more</li>`;
  el.notesDocs.innerHTML = html || '<li class="more">No document read.</li>';
}

/** Markdown minimal des notes (titres, gras, listes), le texte étant échappé d'abord. */
function markdownLite(text: string): string {
  const inline = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<i>$2</i>');
  const out: string[] = [];
  let list = false;
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    const item = line.match(/^\s*[-*•]\s+(.*)$/);
    if (item) {
      if (!list) out.push('<ul>');
      list = true;
      out.push(`<li>${inline(item[1])}</li>`);
      continue;
    }
    if (list) out.push('</ul>');
    list = false;
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) out.push(`<p class="md-h">${inline(heading[1])}</p>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push('</ul>');
  return out.join('');
}

// Lecture d'un document du sujet, dans la colonne de gauche (élargie le temps de la lecture).
let docSeq = 0;
async function openDoc(n: number): Promise<void> {
  const t = status?.theme;
  if (!t) return;
  const seq = ++docSeq;
  el.notesMain.hidden = true;
  el.docReader.hidden = false;
  el.main.classList.add('reading');
  el.docTitle.textContent = t.documents[n] ?? '';
  el.docPos.textContent = `${n + 1} / ${t.docs}`;
  el.docText.textContent = 'Loading…';
  el.docText.classList.add('loading');
  el.docDigest.hidden = true;
  el.docFullLabel.hidden = true;
  el.docReader.parentElement!.scrollTop = 0;
  try {
    const res = await request(`/api/themes/${encodeURIComponent(t.id)}/documents/${n}`);
    const body = (await res.json()) as { name?: string; text?: string; digest?: string; erreur?: string };
    if (seq !== docSeq) return;
    if (!res.ok) throw new Error(body.erreur ?? `Error ${res.status}`);
    el.docTitle.textContent = body.name ?? '';
    el.docText.textContent = body.text?.trim() || '(this document has no readable text)';
    if (body.digest) {
      el.docDigestText.textContent = body.digest.trim();
      el.docDigest.hidden = false;
      el.docFullLabel.hidden = false;
    }
  } catch (err) {
    if (seq === docSeq) el.docText.textContent = (err as Error).message;
  } finally {
    if (seq === docSeq) el.docText.classList.remove('loading');
  }
}

function closeDoc(): void {
  docSeq++;
  el.docReader.hidden = true;
  el.notesMain.hidden = false;
  el.main.classList.remove('reading');
}

$('#doc-back').onclick = closeDoc;

// ------------------------------------------------------------------ questions à poser (droite)

const MAX_QUESTIONS = 30;
const questionEls = new Map<string, HTMLElement>(); // ref -> question de la suggestion
const normQ = (s: string) => s.toLowerCase().replace(/[\s?¿!.]+/g, ' ').trim();

function setQuestion(ref: string, text: string): void {
  let item = questionEls.get(ref);
  if (!item) {
    for (const q of el.questions.querySelectorAll('.q.fresh')) q.classList.remove('fresh');
    item = document.createElement('li');
    item.className = 'q fresh streaming';
    item.dataset.ref = ref;
    item.innerHTML = '<label><input type="checkbox" title="Asked" /><span></span></label>';
    el.questions.prepend(item);
    questionEls.set(ref, item);
    for (const old of [...el.questions.children].slice(MAX_QUESTIONS)) removeQuestion((old as HTMLElement).dataset.ref!);
  }
  (item.querySelector('span') as HTMLElement).textContent = text;
}

/** Fin de la suggestion : question confirmée (sauf doublon d'une question déjà listée) ou grisée. */
function finishQuestion(ref: string, ok: boolean): void {
  const item = questionEls.get(ref);
  if (!item) return;
  item.classList.remove('streaming');
  if (!ok) {
    item.classList.add('cancelled');
    return;
  }
  const text = normQ(item.textContent ?? '');
  for (const other of el.questions.querySelectorAll<HTMLElement>('.q:not(.cancelled)')) {
    if (other !== item && normQ(other.textContent ?? '') === text) {
      removeQuestion(ref);
      other.classList.add('fresh');
      return;
    }
  }
}

function removeQuestion(ref: string): void {
  questionEls.get(ref)?.remove();
  questionEls.delete(ref);
}

function markAsked(item: HTMLElement, asked: boolean, auto: boolean): void {
  (item.querySelector('input') as HTMLInputElement).checked = asked;
  item.classList.toggle('asked', asked);
  item.classList.toggle('auto', asked && auto);
  item.title = asked && auto ? 'Ticked automatically: you asked it. Click to untick.' : '';
}

el.questions.addEventListener('change', (e) => {
  const box = e.target as HTMLInputElement;
  const item = box.closest<HTMLElement>('.q');
  if (item) markAsked(item, box.checked, false);
});

// Ce que l'utilisateur a dit depuis la dernière intervention de l'interlocuteur : une question
// est souvent coupée en deux morceaux de transcription.
let mySpeech: { id: string; text: string }[] = [];

function trackAsked(speaker: Speaker, turnId: string, text: string): void {
  if (speaker === 'eux') {
    mySpeech = [];
    return;
  }
  mySpeech = mySpeech.filter((p) => p.id !== turnId).concat({ id: turnId, text }).slice(-3);
  const said = mySpeech.map((p) => p.text).join(' ');
  for (const item of el.questions.querySelectorAll<HTMLElement>('.q:not(.asked):not(.cancelled):not(.streaming)')) {
    if (questionAsked(item.querySelector('span')?.textContent ?? '', said)) markAsked(item, true, true);
  }
}

// ------------------------------------------------------------------ effacer, clics

function clearAnswers(): void {
  for (const ref of [...answerEls.keys()]) removeAnswer(ref);
  for (const ref of [...noteEls.keys()]) removeNotes(ref);
  clearNow();
}

function resetBoard(): void {
  clearAnswers();
  el.questions.innerHTML = '';
  questionEls.clear();
  el.transcript.innerHTML = '';
  turnEls.clear();
  mySpeech = [];
  latencies.clear();
  usage = null;
  hideNotice();
  renderHud();
}

document.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  // « Change » de sujet ou de rôle (texte d'accueil, fenêtre « Before you start ») : la fenêtre en cours se ferme d'abord.
  if (target.closest('[data-open-themes]')) {
    if (el.consent.open) el.consent.close('cancel');
    void openThemes();
  }
  if (target.closest('[data-open-role]')) {
    if (el.consent.open) el.consent.close('cancel');
    openRole();
  }
  if (target.closest('[data-edit-notes]') && status?.theme && !status.theme.builtin) {
    void editTheme(status.theme.id);
  }
  if (target.closest('[data-google-get]')) void getGoogleDocs();
  const doc = target.closest<HTMLElement>('[data-doc]');
  if (doc) void openDoc(Number(doc.dataset.doc));
});

// ------------------------------------------------------------------ raccourcis clavier

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (!(e.target instanceof Element) || e.target.closest('input, select, textarea, dialog')) return;
  const k = e.key.toLowerCase();
  if (k === ' ') {
    e.preventDefault();
    togglePause();
  } else if (k === 'escape' && !el.docReader.hidden) {
    closeDoc();
  } else if (k === 'x' || k === 'backspace') {
    // Efface les réponses et leurs faits ; la liste des questions à poser reste (cases cochées comprises).
    clearAnswers();
  } else if (k === 'f') {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen();
  } else if (k === 'd') {
    toggleHud();
  } else if (k === 'm') {
    toggleMeet();
  } else if (k === 'r' && !status?.listening) {
    openRole();
  } else if (k === 't' && !status?.listening) {
    void openThemes();
  }
});

// ------------------------------------------------------------------ coût et latence (en bas à droite)

const latencies = new Map<string, TurnLatency>();
let usage: UsagePayload | null = null;
let hudOn = false; // le détail s'ouvre à la demande (clic sur la petite fenêtre ou D)

function toggleHud(): void {
  hudOn = !hudOn;
  renderHud();
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const AI_TARGET_MS = 1500; // objectif : 1er mot de l'IA < 1,5 s après la fin de la phrase
const CARD_TARGET_MS = 300; // objectif : fiche < 300 ms

function latencyClass(ms: number, target: number): string {
  return ms <= target ? 'ok' : ms <= target * 1.7 ? 'warn' : 'err';
}

function renderMeter(): void {
  const u = usage;
  if (u) {
    const total = u.claudeUsd + u.sttUsd;
    const tokens = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens + u.outputTokens;
    el.meterCost.textContent = `${u.estimated ? '≈ ' : ''}${fmtUsd(total)}`;
    el.meterTokens.textContent = tokens ? `${fmtTok(tokens)} tokens\n${u.requests} Claude request${u.requests > 1 ? 's' : ''}` : 'no tokens yet';
    el.meterCost.title =
      `Claude: ${fmtUsd(u.claudeUsd)} (${fmtTok(u.cacheReadTokens)} read from cache, ${fmtTok(u.inputTokens)} uncached, ` +
      `${fmtTok(u.cacheWriteTokens)} written to cache, ${fmtTok(u.outputTokens)} generated)\n` +
      `Transcription: ${fmtUsd(u.sttUsd)} (${fmtDuration(u.sttSeconds)} of audio)`;
  } else {
    el.meterCost.textContent = fmtUsd(0);
    el.meterTokens.textContent = 'no tokens yet';
    el.meterCost.title = '';
  }

  const all = [...latencies.values()].filter((l) => l.speechEndAt);
  const ai = all.filter((l) => l.aiShownAt).map((l) => l.aiShownAt! - l.speechEndAt!);
  const cards = all.filter((l) => l.cardShownAt).map((l) => l.cardShownAt! - l.speechEndAt!);
  const lastAi = ai[ai.length - 1];
  const parts: string[] = [];
  if (lastAi !== undefined) {
    el.meterLat.textContent = fmtMs(Math.max(0, lastAi));
    el.meterLat.className = latencyClass(lastAi, AI_TARGET_MS);
    if (ai.length > 1) parts.push(`median ${fmtMs(Math.max(0, median(ai)!))}`);
  } else {
    el.meterLat.textContent = '—';
    el.meterLat.className = '';
  }
  const mc = median(cards);
  if (mc !== null) parts.push(`card ${mc <= 0 ? 'before the end' : fmtMs(mc)}`);
  el.meterLatSub.textContent = parts.join('\n') || 'end of sentence → 1st word';
  el.meterLat.title = `Time between the end of the other person's sentence and the first word shown. Targets: AI < ${fmtMs(AI_TARGET_MS)}, card < ${fmtMs(CARD_TARGET_MS)}.`;
}

el.meterBtn.addEventListener('click', () => toggleHud());
window.addEventListener('resize', () => {
  if (hudOn) renderHud();
});

function renderHud(): void {
  renderMeter();
  el.hud.hidden = !hudOn;
  el.meterBtn.classList.toggle('active', hudOn);
  if (!hudOn) return;
  // Le détail s'ouvre au-dessus de la petite fenêtre.
  const top = el.meterBtn.getBoundingClientRect().top;
  el.hud.style.bottom = top > 0 ? `${Math.round(window.innerHeight - top + 8)}px` : '';
  const all = [...latencies.values()].filter((l) => l.speechEndAt);
  const last = all[all.length - 1];
  const cardLat = all.filter((l) => l.cardShownAt).map((l) => l.cardShownAt! - l.speechEndAt!);
  const aiLat = all.filter((l) => l.aiShownAt).map((l) => l.aiShownAt! - l.speechEndAt!);
  const rows: string[] = [];
  if (last) {
    rows.push(`<div class="hud-text">“${esc(last.text.slice(0, 70))}${last.text.length > 70 ? '…' : ''}”</div>`);
    if (last.cardShownAt) {
      const d = last.cardShownAt - last.speechEndAt!;
      rows.push(`<div><b>Card</b> ${d < 0 ? `shown before the end (${signed(d)})` : signed(d)} · search ${last.cardSearchMs ?? '?'} ms</div>`);
    } else rows.push('<div><b>Card</b> —</div>');
    if (last.aiShownAt) {
      const eot = last.endOfTurnAt! - last.speechEndAt!;
      const ttft = last.aiFirstTokenAt && last.aiRequestAt ? last.aiFirstTokenAt - last.aiRequestAt : NaN;
      rows.push(
        `<div><b>AI</b> 1st word ${signed(last.aiShownAt - last.speechEndAt!)}${last.aiSpeculative ? ' <i>(speculative)</i>' : ''}</div>` +
          `<div class="hud-sub">end of turn ${fmtMs(eot)} · Claude 1st token ${Number.isNaN(ttft) ? '?' : fmtMs(ttft)}` +
          ` · tokens: ${fmtTok(last.cacheReadTokens ?? 0)} from cache, ${fmtTok(last.inputTokens ?? 0)} uncached, ${last.outputTokens === undefined ? '…' : fmtTok(last.outputTokens)} generated</div>`,
      );
    } else rows.push(`<div><b>AI</b> ${last.aiStatus === 'empty' ? 'nothing to say' : last.aiStatus === 'skipped' ? 'small talk ignored' : (last.aiStatus ?? '—')}</div>`);
  }
  const mc = median(cardLat);
  const ma = median(aiLat);
  rows.push(`<div class="hud-med">Medians · card ${mc === null ? '—' : signed(mc)} (n=${cardLat.length}) · AI ${ma === null ? '—' : signed(ma)} (n=${aiLat.length})</div>`);
  if (usage) {
    const u = usage;
    const total = u.claudeUsd + u.sttUsd;
    rows.push(
      `<div class="hud-usage"><b>Tokens</b> this call · ${u.requests} Claude request${u.requests > 1 ? 's' : ''}</div>` +
        `<div class="hud-sub">${fmtTok(u.cacheReadTokens)} from cache · ${fmtTok(u.inputTokens)} uncached · ${fmtTok(u.cacheWriteTokens)} written to cache · ${u.estimated ? '≈ ' : ''}${fmtTok(u.outputTokens)} generated</div>` +
        `<div class="hud-sub">≈ ${fmtUsd(u.claudeUsd)} Claude + ${fmtUsd(u.sttUsd)} transcription (${fmtDuration(u.sttSeconds)} of audio) = <b class="hud-total">${fmtUsd(total)}</b></div>`,
    );
  }
  el.hud.innerHTML = rows.join('');
}

function fmtTok(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toLocaleString('en-US', { maximumFractionDigits: n < 10_000 ? 1 : 0 })}k`;
  return `${(n / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 })}M`;
}

function fmtUsd(x: number): string {
  return `$${x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: x < 0.1 ? 3 : 2 })}`;
}

function fmtDuration(s: number): string {
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${String(s % 60).padStart(2, '0')}` : ''}`;
}

// ------------------------------------------------------------------ appel enregistré : où le trouver

let savedDir = '';

function showSaved(dir: string, files: string[]): void {
  savedDir = dir;
  const list = files.length ? ` (${files.map(esc).join(', ')})` : '';
  el.noticeText.innerHTML = `<b>Call saved</b> in <code>${esc(dir)}</code>${list}`;
  el.notice.hidden = false;
}

function hideNotice(): void {
  el.notice.hidden = true;
}

el.noticeOpen.onclick = async () => {
  try {
    const res = await request('/api/sessions/ouvrir', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dossier: savedDir }) });
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { erreur?: string }).erreur ?? `Error ${res.status}`);
  } catch (err) {
    toast((err as Error).message, true);
  }
};
$('#notice-close').onclick = hideNotice;

// ------------------------------------------------------------------ notifications

let toastTimer: number | undefined;
function toast(text: string, isError = false): void {
  el.toast.textContent = text;
  el.toast.className = `toast show${isError ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.toast.className = 'toast'), isError ? 9000 : 5000);
}

renderHud();
connect();
