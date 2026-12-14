import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from '../config.ts';

// Plongements (embeddings) calculés localement : modèle multilingue léger (MiniLM-L12,
// 384 dimensions, quantifié 8 bits, ~120 Mo) exécuté avec ONNX Runtime.
//   - moteur natif (onnxruntime-node) si disponible : ~5-15 ms par phrase sur Apple Silicon ;
//   - sinon WebAssembly (onnxruntime-web) : plus lent (~20-40 ms), mais fonctionne partout,
//     y compris avec un Node Intel lancé sous Rosetta.
// Le modèle est téléchargé une seule fois dans models/hf/, puis tout se passe hors ligne :
// aucun appel réseau pendant l'appel.

export type EmbedFn = (texts: string[]) => Promise<number[][]>;

const FILES = ['tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx'];
const MAX_TOKENS = 128;

export let embedBackend = '';

function modelDir(model: string): string {
  return path.join(PATHS.models, 'hf', ...model.split('/'));
}

export function modelCached(model: string): boolean {
  return FILES.every((f) => fs.existsSync(path.join(modelDir(model), f)));
}

async function download(model: string): Promise<void> {
  const dir = modelDir(model);
  for (const f of FILES) {
    const dest = path.join(dir, f);
    if (fs.existsSync(dest)) continue;
    const res = await fetch(`https://huggingface.co/${model}/resolve/main/${f}`);
    if (!res.ok) throw new Error(`downloading ${model}/${f}: HTTP ${res.status}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest + '.part', Buffer.from(await res.arrayBuffer()));
    fs.renameSync(dest + '.part', dest);
  }
}

type OrtModule = typeof import('onnxruntime-web');

async function loadOrt(): Promise<{ ort: OrtModule; backend: string }> {
  try {
    const ort = (await import('onnxruntime-node')) as unknown as OrtModule;
    return { ort, backend: 'natif' };
  } catch {
    const ort = await import('onnxruntime-web');
    return { ort, backend: 'wasm' };
  }
}

export async function loadEmbedder(model: string, allowDownload: boolean): Promise<EmbedFn> {
  if (!modelCached(model)) {
    if (!allowDownload) throw new Error(`model ${model} missing (run “npm run embed”)`);
    await download(model);
  }
  const dir = modelDir(model);
  const { Tokenizer } = await import('@huggingface/tokenizers');
  const tokenizer = new Tokenizer(
    JSON.parse(fs.readFileSync(path.join(dir, 'tokenizer.json'), 'utf8')),
    JSON.parse(fs.readFileSync(path.join(dir, 'tokenizer_config.json'), 'utf8')),
  );
  const { ort, backend } = await loadOrt();
  embedBackend = backend;
  const session = await ort.InferenceSession.create(new Uint8Array(fs.readFileSync(path.join(dir, 'onnx/model_quantized.onnx'))), {
    graphOptimizationLevel: 'all',
  });
  const inputs = new Set(session.inputNames);

  return async (texts: string[]) => {
    const encs = texts.map((t) => tokenizer.encode(t));
    const len = Math.min(MAX_TOKENS, Math.max(...encs.map((e) => e.ids.length)));
    const n = texts.length;
    const ids = new BigInt64Array(n * len);
    const mask = new BigInt64Array(n * len);
    encs.forEach((e, i) => {
      for (let j = 0; j < Math.min(len, e.ids.length); j++) {
        ids[i * len + j] = BigInt(e.ids[j]);
        mask[i * len + j] = 1n;
      }
    });
    const feeds: Record<string, InstanceType<OrtModule['Tensor']>> = {
      input_ids: new ort.Tensor('int64', ids, [n, len]),
      attention_mask: new ort.Tensor('int64', mask, [n, len]),
    };
    if (inputs.has('token_type_ids')) feeds.token_type_ids = new ort.Tensor('int64', new BigInt64Array(n * len), [n, len]);
    const out = await session.run(feeds);
    const hidden = out[session.outputNames[0]];
    const data = hidden.data as Float32Array;
    const dim = hidden.dims[2] as number;
    // Moyenne des jetons (hors remplissage), puis normalisation L2.
    const result: number[][] = [];
    for (let i = 0; i < n; i++) {
      const v = new Array<number>(dim).fill(0);
      let count = 0;
      for (let j = 0; j < len; j++) {
        if (mask[i * len + j] === 0n) continue;
        count++;
        const off = (i * len + j) * dim;
        for (let k = 0; k < dim; k++) v[k] += data[off + k];
      }
      let norm = 0;
      for (let k = 0; k < dim; k++) {
        v[k] /= count || 1;
        norm += v[k] * v[k];
      }
      norm = Math.sqrt(norm) || 1;
      result.push(v.map((x) => x / norm));
    }
    return result;
  };
}

export function cosine(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
