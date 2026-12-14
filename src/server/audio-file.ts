import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

// Lecture d'un fichier audio en PCM 16 bits / 16 kHz / mono, pour le rejeu côté serveur.
// WAV 16 kHz mono 16 bits : lu directement. Autres formats : conversion par ffmpeg.

export function readPcm16k(file: string): Buffer {
  const buf = fs.readFileSync(file);
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') {
    let off = 12;
    let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
    while (off + 8 <= buf.length) {
      const id = buf.toString('ascii', off, off + 4);
      const size = buf.readUInt32LE(off + 4);
      const body = off + 8;
      if (id === 'fmt ') {
        fmt = {
          format: buf.readUInt16LE(body),
          channels: buf.readUInt16LE(body + 2),
          rate: buf.readUInt32LE(body + 4),
          bits: buf.readUInt16LE(body + 14),
        };
      } else if (id === 'data' && fmt) {
        if (fmt.format === 1 && fmt.channels === 1 && fmt.rate === 16000 && fmt.bits === 16) {
          return buf.subarray(body, Math.min(buf.length, body + size));
        }
        break;
      }
      off = body + size + (size & 1);
    }
  }
  const res = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 's16le', '-ac', '1', '-ar', '16000', '-'], {
    maxBuffer: 1 << 30,
  });
  if (res.error || res.status !== 0) {
    throw new Error(`Couldn’t read ${file}: convert it to 16 kHz mono WAV, or install ffmpeg.`);
  }
  return res.stdout;
}
