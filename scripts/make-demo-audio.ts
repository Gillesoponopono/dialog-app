// Génère un enregistrement de démo à deux voix avec la synthèse vocale de macOS (`say`) :
//   samples/demo-eux.wav    l'interlocuteur seul (ce que donnerait l'onglet Meet)
//   samples/demo-moi.wav    moi seul (ce que donnerait le micro), aligné dans le temps
//   samples/demo.script.json texte + horodatage de chaque mot (pour le moteur simulé)
//
// Usage : npm run demo:audio

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPcm16k } from '../src/server/audio-file.ts';
import type { Speaker } from '../src/shared/protocol.ts';

const VOICES: Record<Speaker, string> = {
  eux: process.env.VOICE_EUX || 'Eddy (French (France))',
  moi: process.env.VOICE_MOI || 'Flo (French (France))',
};
const RATE = Number(process.env.VOICE_RATE || 182);

// Pause avant la réplique suivante. Après « Eux », on laisse le temps de lire la suggestion.
const GAP_AFTER: Record<Speaker, number> = { eux: 2.6, moi: 0.9 };

const SCENARIO: [Speaker, string, number?][] = [
  ['eux', "Bonjour, merci d'avoir pris le temps de m'appeler.", 0.9],
  ['moi', 'Bonjour, merci à vous. Je vous propose de faire le point sur notre proposition pour vos quarante immeubles.'],
  ['eux', 'Alors je vais être direct : votre prix est trop élevé par rapport à notre budget.'],
  ['moi', 'Je comprends. Regardons ce que cela représente par rapport aux économies attendues.'],
  ['eux', 'Surtout que Kelvio nous propose quelque chose de nettement moins cher.'],
  ['moi', "Leur prix n'inclut pas les capteurs, et ils demandent un engagement de quarante-huit mois."],
  ['eux', "Et franchement, je ne suis pas convaincu par vos vingt et un pour cent d'économies. Ça ressemble à un chiffre de plaquette."],
  ['moi', 'Ce chiffre vient du pilote mesuré sur votre propre immeuble, la Résidence Carnot.'],
  ['eux', 'Autre sujet : nos données de consommation, elles seraient stockées où exactement ?'],
  ['moi', 'En France, dans deux centres de données en région parisienne.'],
  ['eux', "D'accord.", 0.8],
  ['eux', 'Et il vous faudrait combien de temps pour équiper les quarante sites ?'],
  ['moi', 'Dix semaines au total, avec un premier immeuble opérationnel en trois semaines.'],
  ['eux', 'Vous avez aussi une application mobile pour nos techniciens de maintenance ?'],
  ['moi', 'Je vérifie ce point et je vous réponds par écrit dès demain.'],
  ['eux', "Dernière chose : trois ans d'engagement, pour nous c'est beaucoup trop long."],
];

function trimSilence(pcm: Buffer): { start: number; end: number } {
  const s = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1);
  const win = 160; // 10 ms
  const loud = (i: number) => {
    let sum = 0;
    for (let j = i; j < Math.min(s.length, i + win); j++) sum += Math.abs(s[j]);
    return sum / win > 300;
  };
  let a = 0;
  while (a < s.length && !loud(a)) a += win;
  let b = s.length - win;
  while (b > a && !loud(b)) b -= win;
  return { start: a, end: Math.min(s.length, b + win) };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dialog-demo-'));
const tracks: Record<Speaker, Buffer[]> = { eux: [], moi: [] };
const turns: { speaker: Speaker; text: string; start: number; end: number; words: { word: string; start: number; end: number }[] }[] = [];
let cursor = 1.0; // 1 s de silence au début
const silence = (sec: number) => Buffer.alloc(Math.round(sec * 16000) * 2);
tracks.eux.push(silence(cursor));
tracks.moi.push(silence(cursor));

SCENARIO.forEach(([speaker, text, gap], i) => {
  const aiff = path.join(tmp, `${i}.aiff`);
  const wav = path.join(tmp, `${i}.wav`);
  execFileSync('say', ['-v', VOICES[speaker], '-r', String(RATE), '-o', aiff, '--', text]);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav]);
  const pcm = readPcm16k(wav);
  const { start, end } = trimSilence(pcm);
  const clip = pcm.subarray(start * 2, end * 2);
  const dur = clip.length / 32000;
  const other: Speaker = speaker === 'eux' ? 'moi' : 'eux';
  tracks[speaker].push(clip);
  tracks[other].push(silence(dur));

  // Horodatage approximatif de chaque mot, proportionnel à sa longueur.
  const words = text.split(/\s+/);
  const weights = words.map((w) => w.length + 1);
  const total = weights.reduce((a, b) => a + b, 0);
  let t = cursor;
  const timed = words.map((w, k) => {
    const d = (weights[k] / total) * dur;
    const item = { word: w, start: +t.toFixed(3), end: +(t + d).toFixed(3) };
    t += d;
    return item;
  });
  turns.push({ speaker, text, start: +cursor.toFixed(3), end: +(cursor + dur).toFixed(3), words: timed });
  cursor += dur;

  const pause = gap ?? GAP_AFTER[speaker];
  tracks.eux.push(silence(pause));
  tracks.moi.push(silence(pause));
  cursor += pause;
  process.stdout.write(`  ${speaker === 'eux' ? 'Eux' : 'Moi'} ${dur.toFixed(1)} s  ${text}\n`);
});

function writeWav(file: string, pcm: Buffer): void {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, pcm]));
}

const out = path.join(process.cwd(), 'samples');
fs.mkdirSync(out, { recursive: true });
writeWav(path.join(out, 'demo-eux.wav'), Buffer.concat(tracks.eux));
writeWav(path.join(out, 'demo-moi.wav'), Buffer.concat(tracks.moi));
fs.writeFileSync(path.join(out, 'demo.script.json'), JSON.stringify({ duration: +cursor.toFixed(3), turns }, null, 1));
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nÉcrit : samples/demo-eux.wav, samples/demo-moi.wav, samples/demo.script.json (${cursor.toFixed(1)} s)`);
