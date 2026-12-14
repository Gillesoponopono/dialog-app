// Banc de mesure des latences, sans navigateur.
// Rejoue samples/<nom>-eux.wav (et -moi.wav) en temps réel dans le serveur, comme si
// l'audio venait de Meet, et mesure pour chaque intervention de « Eux » :
//   - fiche : délai entre la fin de la phrase et l'envoi de la fiche ;
//   - IA : délai entre la fin de la phrase et le premier mot de la suggestion,
//          décomposé en fin de tour (transcription) + premier jeton Claude.
// Le « rendu » est compté à la réception du message : un vrai navigateur ajoute ~1 image (≤ 17 ms).
//
// Usage : npm run bench -- [--engine flux|nova|whisper|mock] [--name demo] [--no-ai] [--no-speculative]

import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
if (opt('engine')) process.env.STT_ENGINE = opt('engine');
if (args.includes('--no-ai')) process.env.AI_ENABLED = 'false';
if (args.includes('--no-speculative')) process.env.AI_SPECULATIVE = 'false';
process.env.OPEN_BROWSER = 'false';
const name = opt('name') ?? 'demo';
const verbose = args.includes('--verbose');

const { createApp } = await import('../src/server/app.ts');
const { config } = await import('../src/server/config.ts');
const { now } = await import('../src/server/time.ts');
type ServerMsg = import('../src/shared/protocol.ts').ServerMsg;
type TurnLatency = import('../src/shared/protocol.ts').TurnLatency;
type UsagePayload = import('../src/shared/protocol.ts').UsagePayload;

// Le script de démo correspond au thème de démo (prep/), quel que soit le thème choisi dans l'interface.
const app = await createApp({ port: 0, quiet: !verbose, theme: opt('theme') ?? 'demo' });
await app.semanticReady;

const latencies = new Map<string, TurnLatency>();
const aiText = new Map<string, string>();
const aiTurn = new Map<string, string>();
const finalAi = new Map<string, string>();
const cardsOf = new Map<string, string[]>();
const errors: string[] = [];
let usage: UsagePayload | null = null;
const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws`);
const acked = new Set<string>();
const ack = (ref: string, kind: 'card' | 'ai') => {
  if (acked.has(ref)) return;
  acked.add(ref);
  ws.send(JSON.stringify({ type: 'rendered', ref, kind, at: now() }));
};

let engineLabel = '';
const startedAt = Date.now();
console.log(`\nRejeu de samples/${name} en temps réel… (≈ ${Math.round(JSON.parse(fs.readFileSync(`samples/${name}.script.json`, 'utf8')).duration)} s)\n`);

ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'hello' }));
  // Laisse le réchauffage du cache démarrer, comme à l'ouverture de la page.
  setTimeout(() => ws.send(JSON.stringify({ type: 'server-replay', name })), 300);
});

ws.on('message', (data) => {
  const msg = JSON.parse(data.toString()) as ServerMsg;
  switch (msg.type) {
    case 'status':
      engineLabel = msg.status.stt;
      if (verbose) console.log('[status]', msg.status.stt, '|', msg.status.ai, '|', msg.status.aiWarmInfo ?? '');
      break;
    case 'transcript':
      if (msg.final && verbose) console.log(`  ${msg.speaker === 'eux' ? 'EUX' : 'moi'} : ${msg.text}`);
      break;
    case 'card':
      ack(msg.ref, 'card');
      cardsOf.set(msg.turnId, [...(cardsOf.get(msg.turnId) ?? []), msg.card.id]);
      break;
    case 'ai-start':
      aiText.set(msg.ref, '');
      aiTurn.set(msg.ref, msg.turnId);
      break;
    case 'ai-delta':
      aiText.set(msg.ref, (aiText.get(msg.ref) ?? '') + msg.text);
      ack(msg.ref, 'ai');
      break;
    case 'ai-end':
      if (msg.status === 'done') finalAi.set(aiTurn.get(msg.ref)!, aiText.get(msg.ref) ?? '');
      break;
    case 'latency':
      latencies.set(msg.entry.turnId, msg.entry);
      break;
    case 'usage':
      usage = msg.usage;
      break;
    case 'error':
      errors.push(msg.message);
      console.log(`  ⚠ ${msg.message}`);
      break;
    case 'info':
      console.log(`  ℹ ${msg.message}`);
      break;
    case 'replay-done':
      setTimeout(report, 500);
      break;
  }
});

function pct(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}
const f = (ms: number | null | undefined) => (ms === null || ms === undefined || Number.isNaN(ms) ? '—' : `${ms >= 0 ? '+' : '−'}${Math.abs(Math.round(ms))} ms`);
const pad = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s.padEnd(n));

async function report(): Promise<void> {
  const rows = [...latencies.values()].filter((l) => l.text);
  const cardLat: number[] = [];
  const aiLat: number[] = [];
  const eotLat: number[] = [];
  const ttft: number[] = [];
  const search: number[] = [];
  let spec = 0;
  console.log(`\nMoteur : ${engineLabel} · IA : ${config.ai.enabled && config.ai.apiKey ? config.ai.model : 'désactivée'} · spéculation : ${config.ai.speculative ? 'oui' : 'non'}\n`);
  console.log(`${pad('Intervention de « Eux »', 46)} ${pad('Fiche', 24)} ${pad('Fiche vs fin', 13)} ${pad('IA 1er mot', 11)} ${pad('Fin de tour', 12)} ${pad('Claude 1er j.', 13)} IA`);
  console.log('─'.repeat(135));
  for (const l of rows) {
    const end = l.speechEndAt;
    const c = end && l.cardShownAt ? l.cardShownAt - end : null;
    const a = end && l.aiShownAt ? l.aiShownAt - end : null;
    const e = end && l.endOfTurnAt ? l.endOfTurnAt - end : null;
    const t = l.aiFirstTokenAt && l.aiRequestAt ? l.aiFirstTokenAt - l.aiRequestAt : null;
    if (c !== null) cardLat.push(c);
    if (a !== null) aiLat.push(a);
    if (e !== null) eotLat.push(e);
    if (t !== null && l.aiShownAt) ttft.push(t);
    if (l.cardSearchMs !== undefined) search.push(l.cardSearchMs);
    if (l.aiSpeculative && l.aiShownAt) spec++;
    const trig = { silence: 'silence local', eager: 'fin probable', fin: 'fin confirmée' }[l.aiTrigger ?? 'fin'];
    const status = l.aiShownAt
      ? `lancée sur ${trig}, vue sur ${l.aiShownOn === 'silence' ? 'silence' : 'fin de tour'}`
      : l.aiStatus === 'empty' ? 'RIEN' : l.aiStatus === 'skipped' ? 'banalité ignorée' : (l.aiStatus ?? '—');
    console.log(
      `${pad(l.text, 46)} ${pad(cardsOf.get(l.turnId)?.join(', ') ?? '—', 24)} ${pad(c === null ? '—' : c < 0 ? `avant (${f(c)})` : f(c), 13)} ${pad(f(a), 11)} ${pad(f(e), 12)} ${pad(f(t), 13)} ${status}`,
    );
  }
  console.log('─'.repeat(135));
  const line = (label: string, xs: number[], extra = '') =>
    console.log(`${pad(label, 46)} n=${String(xs.length).padEnd(3)} médiane ${f(pct(xs, 50)).padEnd(10)} p95 ${f(pct(xs, 95)).padEnd(10)} max ${f(xs.length ? Math.max(...xs) : null)} ${extra}`);
  line('Fiche affichée − fin de phrase', cardLat, `(${cardLat.filter((x) => x < 0).length} affichées avant la fin)`);
  line('Fiche : temps de recherche local', search.map((x) => x));
  line('IA : 1er mot affiché − fin de phrase', aiLat, `(objectif < 1500 ms ; ${spec} via spéculation)`);
  line('  dont fin de tour (transcription)', eotLat);
  line('  dont Claude : 1er jeton − requête', ttft);
  // Requêtes doublées (AI_HEDGE=2) : comparaison dans la même session.
  const hedged = rows.filter((l) => (l.aiTtfts?.length ?? 0) > 1);
  if (hedged.length) {
    const first = hedged.map((l) => l.aiTtfts![0]).filter((x): x is number => x !== null);
    const best = hedged.map((l) => Math.min(...(l.aiTtfts!.filter((x) => x !== null) as number[])));
    line('  Claude 1er jeton, requête n°1 seule', first, '(= sans doublage)');
    line(`  Claude 1er jeton, plus rapide des ${hedged[0].aiTtfts!.length}`, best, '(avec doublage)');
  }
  if (usage) {
    const u: UsagePayload = usage;
    const k = (n: number) => `${(n / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} k`;
    console.log(
      `\nConsommation : ${u.requests} requêtes Claude · ${k(u.cacheReadTokens)} jetons lus en cache · ${k(u.inputTokens)} à froid · ${k(u.cacheWriteTokens)} écrits en cache · ${u.estimated ? '≈ ' : ''}${k(u.outputTokens)} générés` +
        `\n              ≈ ${u.claudeUsd.toFixed(4)} $ Claude + ${u.sttUsd.toFixed(4)} $ transcription (${u.sttSeconds} s d'audio)`,
    );
  }
  if (errors.length) console.log(`\n${errors.length} erreur(s) : ${[...new Set(errors)].join(' | ')}`);

  if (finalAi.size) {
    console.log('\nSuggestions IA affichées :');
    for (const l of rows) {
      const t = finalAi.get(l.turnId);
      if (t) console.log(`\n« ${l.text} »\n${t.trim().split('\n').map((x) => '   ' + x).join('\n')}`);
    }
  }

  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  fs.mkdirSync('sessions', { recursive: true });
  const file = path.join('sessions', `bench-${stamp}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({ engine: engineLabel, ai: config.ai.model, speculative: config.ai.speculative, durationS: (Date.now() - startedAt) / 1000, usage, turns: rows, suggestions: Object.fromEntries(finalAi) }, null, 2),
  );
  console.log(`\nDétail : ${file}\n`);
  ws.close();
  await app.close();
  process.exit(0);
}
