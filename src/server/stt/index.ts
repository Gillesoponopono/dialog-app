import fs from 'node:fs';
import path from 'node:path';
import { config, PATHS, type SttEngine } from '../config.ts';
import type { Speaker } from '../../shared/protocol.ts';
import type { Transcriber } from './types.ts';
import { DeepgramFluxTranscriber } from './deepgram-flux.ts';
import { DeepgramNovaTranscriber } from './deepgram-nova.ts';
import { WhisperTranscriber } from './whisper.ts';
import { MockTranscriber, loadScript } from './mock.ts';

export type { Transcriber, SttEvent } from './types.ts';

/** Termes rares (noms propres, produits) pour aider la reconnaissance : prep/termes.txt. */
export function loadKeyterms(file = PATHS.keyterms): string[] {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.replace(/#.*/, '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function engineLabel(engine: SttEngine): string {
  switch (engine) {
    case 'flux':
      return `Deepgram ${config.stt.fluxModel}`;
    case 'nova':
      return `Deepgram ${config.stt.novaModel} (${config.stt.novaLanguage})`;
    case 'whisper':
      return `Local Whisper (${path.basename(config.stt.whisper.model)})`;
    case 'mock':
      return 'Simulated (demo script)';
  }
}

export function sttProblem(engine: SttEngine): string | null {
  if ((engine === 'flux' || engine === 'nova') && !config.stt.deepgramKey) {
    return 'DEEPGRAM_API_KEY missing from .env: Deepgram transcription unavailable (use STT_ENGINE=whisper, or the simulated engine for the demo).';
  }
  if (engine === 'whisper' && !config.stt.whisper.serverUrl && !fs.existsSync(config.stt.whisper.model)) {
    return `Whisper model missing (${config.stt.whisper.model}): run “npm run whisper:setup”.`;
  }
  return null;
}

export function createTranscriber(engine: SttEngine, speaker: Speaker, replayName?: string, keyterms: string[] = loadKeyterms()): Transcriber {
  const label = `${engineLabel(engine)} · ${speaker}`;
  switch (engine) {
    case 'flux':
      return new DeepgramFluxTranscriber({
        apiKey: config.stt.deepgramKey,
        host: config.stt.deepgramHost,
        model: config.stt.fluxModel,
        languageHints: config.stt.languageHints,
        eotThreshold: config.stt.eotThreshold,
        // La spéculation ne sert que pour « Eux » (seul flux qui déclenche l'IA).
        eagerEotThreshold: speaker === 'eux' && config.ai.speculative ? config.stt.eagerEotThreshold : 0,
        eotTimeoutMs: config.stt.eotTimeoutMs,
        keyterms,
        label,
      });
    case 'nova':
      return new DeepgramNovaTranscriber({
        apiKey: config.stt.deepgramKey,
        host: config.stt.deepgramHost,
        model: config.stt.novaModel,
        language: config.stt.novaLanguage,
        endpointingMs: config.stt.endpointingMs,
        utteranceEndMs: config.stt.utteranceEndMs,
        keyterms,
        label,
      });
    case 'whisper':
      return new WhisperTranscriber({ ...config.stt.whisper, label });
    case 'mock': {
      const script = replayName ? loadScript(path.join(PATHS.samples, `${replayName}.script.json`)) : null;
      if (!script) throw new Error(`The simulated engine needs the script samples/${replayName ?? '<name>'}.script.json (run “npm run demo:audio”).`);
      return new MockTranscriber({
        script,
        speaker,
        eotDelayMs: config.stt.mock.eotDelayMs,
        eagerDelayMs: speaker === 'eux' && config.ai.speculative ? config.stt.mock.eagerDelayMs : 0,
        updateEveryMs: config.stt.mock.updateEveryMs,
        label,
      });
    }
  }
}
