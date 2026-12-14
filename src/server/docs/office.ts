import path from 'node:path';
import { isOle, isZip, readZip, type ZipEntry } from './zip.ts';

// Conversion Word / Excel / PowerPoint (formats Office Open XML) en texte lisible par Claude.
//   .docx : paragraphes, listes à puces, tableaux (cellules séparées par « | »), notes de bas de page
//   .xlsx : une section par feuille, une ligne par rangée ; dates, pourcentages et booléens
//           affichés comme dans Excel (21 % et non 0,21) ; valeurs calculées des formules
//   .pptx : une section par diapositive, avec les notes de l'orateur

export type OfficeKind = 'docx' | 'xlsx' | 'pptx';

export function officeKind(file: string): OfficeKind | null {
  const ext = path.extname(file).slice(1).toLowerCase();
  if (['docx', 'docm', 'dotx', 'dotm'].includes(ext)) return 'docx';
  if (['xlsx', 'xlsm', 'xltx', 'xltm'].includes(ext)) return 'xlsx';
  if (['pptx', 'pptm', 'potx', 'potm', 'ppsx', 'ppsm'].includes(ext)) return 'pptx';
  return null;
}

export function officeToText(buf: Buffer, kind: OfficeKind): string {
  if (isOle(buf)) {
    throw new Error('password-protected file (or old format): open it and re-save it without a password');
  }
  if (!isZip(buf)) throw new Error('not a valid Office file');
  const pkg = new Package(readZip(buf));
  const text = kind === 'docx' ? docxText(pkg) : kind === 'xlsx' ? xlsxText(pkg) : pptxText(pkg);
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

// ---------------------------------------------------------------- paquet OPC

class Package {
  private files = new Map<string, ZipEntry>();
  constructor(entries: ZipEntry[]) {
    for (const e of entries) if (!e.dir) this.files.set(e.name.replace(/^\/+/, '').toLowerCase(), e);
  }
  names(): string[] {
    return [...this.files.keys()];
  }
  text(part: string | undefined): string | null {
    const e = part ? this.files.get(part.toLowerCase()) : undefined;
    return e ? e.read().toString('utf8').replace(/^﻿/, '') : null;
  }
  /** Relations d'une partie : Id → { type, cible résolue }. */
  rels(part: string): Map<string, { type: string; target: string }> {
    const dir = path.posix.dirname(part);
    const xml = this.text(path.posix.join(dir, '_rels', `${path.posix.basename(part)}.rels`)) ?? '';
    const map = new Map<string, { type: string; target: string }>();
    for (const m of xml.matchAll(/<Relationship\b[^>]*>/g)) {
      const id = attr(m[0], 'Id');
      const target = attr(m[0], 'Target');
      if (!id || !target || attr(m[0], 'TargetMode') === 'External') continue;
      const resolved = target.startsWith('/') ? target.slice(1) : path.posix.normalize(path.posix.join(dir, target));
      map.set(id, { type: attr(m[0], 'Type') ?? '', target: resolved });
    }
    return map;
  }
  relOfType(part: string, suffix: string): string | undefined {
    for (const r of this.rels(part).values()) if (r.type.endsWith(suffix)) return r.target;
    return undefined;
  }
  mainPart(fallback: string): string {
    return this.relOfType('', '/officeDocument') ?? fallback;
  }
}

// ---------------------------------------------------------------- XML

export function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    return ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()];
  });
}

function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
  return m ? decodeXml(m[1] ?? m[2]) : undefined;
}

/** Retire les doublons de compatibilité (zones de texte enregistrées deux fois : DrawingML + VML). */
function dropFallbacks(xml: string): string {
  return xml.replace(/<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/g, '');
}

interface FlowTags {
  p: string;
  t: string;
  tab?: string;
  br: string[];
  tbl: string;
  tr: string;
  tc: string;
  bullet?: string;
}

const WORD_TAGS: FlowTags = { p: 'w:p', t: 'w:t', tab: 'w:tab', br: ['w:br', 'w:cr'], tbl: 'w:tbl', tr: 'w:tr', tc: 'w:tc', bullet: 'w:numPr' };
const DRAWING_TAGS: FlowTags = { p: 'a:p', t: 'a:t', br: ['a:br'], tbl: 'a:tbl', tr: 'a:tr', tc: 'a:tc' };

/**
 * Texte d'un flux Word ou DrawingML : un paragraphe par ligne, tableaux ligne par ligne
 * avec « | » entre les cellules (tableaux imbriqués gérés : ils restent dans leur cellule).
 */
function flowLines(xml: string, tags: FlowTags): string[] {
  const out: string[] = [];
  const paras: { text: string; bullet: boolean }[] = [];
  const cells: string[][] = [];
  const rows: string[][] = [];
  let inText = false;

  const line = (s: string) => {
    const clean = s.replace(/[ \t ]+/g, ' ').trim();
    if (cells.length) {
      if (clean) cells[cells.length - 1].push(clean);
    } else out.push(clean);
  };

  const re = /<(\/?)([\w.-]+:[\w.-]+)(?=[\s/>])[^>]*?(\/?)>|([^<]+)/g;
  for (const m of dropFallbacks(xml).matchAll(re)) {
    if (m[4] !== undefined) {
      if (inText && paras.length) paras[paras.length - 1].text += decodeXml(m[4]);
      continue;
    }
    const closing = m[1] === '/';
    const selfClosing = m[3] === '/';
    const name = m[2];
    const para = paras[paras.length - 1];
    if (name === tags.t) {
      inText = !closing && !selfClosing;
    } else if (name === tags.p) {
      if (closing) {
        const done = paras.pop();
        if (done) done.text.split('\n').forEach((l, i) => line(i === 0 && done.bullet && l.trim() ? `• ${l}` : l));
      } else if (selfClosing) line('');
      else paras.push({ text: '', bullet: false });
    } else if (para && !closing && name === tags.tab) {
      para.text += ' ';
    } else if (para && !closing && tags.br.includes(name)) {
      para.text += '\n';
    } else if (para && !closing && name === tags.bullet) {
      para.bullet = true;
    } else if (name === tags.tc) {
      if (closing || selfClosing) rows[rows.length - 1]?.push(closing ? (cells.pop() ?? []).join(' ') : '');
      else cells.push([]);
    } else if (name === tags.tr) {
      if (closing) {
        const row = rows.pop();
        if (row?.some(Boolean)) line(row.join(' | '));
      } else if (!selfClosing) rows.push([]);
    } else if (name === tags.tbl && closing && !cells.length) {
      out.push('');
    }
  }
  return out;
}

// ---------------------------------------------------------------- Word

function docxText(pkg: Package): string {
  const main = pkg.mainPart('word/document.xml');
  const xml = pkg.text(main);
  if (xml === null) throw new Error('empty or unreadable Word document');
  const lines = flowLines(xml, WORD_TAGS);
  for (const [suffix, title] of [
    ['/footnotes', 'Notes de bas de page'],
    ['/endnotes', 'Notes de fin'],
  ] as const) {
    const notes = flowLines(pkg.text(pkg.relOfType(main, suffix)) ?? '', WORD_TAGS).filter(Boolean);
    if (notes.length) lines.push('', `${title} :`, ...notes);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------- PowerPoint

function pptxText(pkg: Package): string {
  const main = pkg.mainPart('ppt/presentation.xml');
  const pres = pkg.text(main) ?? '';
  const rels = pkg.rels(main);
  let slides = [...pres.matchAll(/<p:sldId\b[^>]*>/g)]
    .map((m) => rels.get(attr(m[0], 'r:id') ?? '')?.target)
    .filter((t): t is string => !!t);
  if (!slides.length) {
    slides = pkg
      .names()
      .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
  }
  // Le numéro de diapositive (champ automatique) n'apporte rien au texte.
  const strip = (xml: string) => xml.replace(/<a:fld\b[^>]*type="slidenum"[\s\S]*?<\/a:fld>/g, '');
  const out: string[] = [];
  slides.forEach((part, i) => {
    const xml = pkg.text(part);
    if (!xml) return;
    const lines = flowLines(strip(xml), DRAWING_TAGS).filter(Boolean);
    const notes = flowLines(strip(pkg.text(pkg.relOfType(part, '/notesSlide')) ?? ''), DRAWING_TAGS).filter(Boolean);
    if (!lines.length && !notes.length) return;
    const hidden = /<p:sld\b[^>]*\sshow="(0|false)"/.test(xml) ? ' (masquée)' : '';
    out.push(`## Diapositive ${i + 1}${hidden}`, ...lines);
    if (notes.length) out.push("Notes de l'orateur :", ...notes);
    out.push('');
  });
  return out.join('\n');
}

// ---------------------------------------------------------------- Excel

type CellFormat = 'date' | 'time' | 'datetime' | 'percent' | null;

const BUILTIN_FORMATS: Record<number, CellFormat> = {
  9: 'percent', 10: 'percent',
  14: 'date', 15: 'date', 16: 'date', 17: 'date',
  18: 'time', 19: 'time', 20: 'time', 21: 'time', 45: 'time', 46: 'time', 47: 'time',
  22: 'datetime',
};

function classifyFormat(code: string): CellFormat {
  if (/^\s*(general|standard)\s*$/i.test(code)) return null;
  // Retire le texte littéral, les caractères échappés et les crochets (couleurs, devises,
  // conditions), sauf les durées [h] [mm] [ss].
  const c = code.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/\[(?![hms]+\])[^\]]*\]/gi, '');
  if (c.includes('%')) return 'percent';
  const date = /[dy]/i.test(c);
  const time = /[hs]/i.test(c);
  if (date && time) return 'datetime';
  if (date) return 'date';
  if (time) return 'time';
  if (/m/i.test(c)) return 'date';
  return null;
}

function parseStyles(xml: string | null): CellFormat[] {
  if (!xml) return [];
  const custom = new Map<number, string>();
  for (const m of xml.matchAll(/<numFmt\b[^>]*>/g)) {
    const id = Number(attr(m[0], 'numFmtId'));
    const code = attr(m[0], 'formatCode');
    if (Number.isFinite(id) && code !== undefined) custom.set(id, code);
  }
  const xfs = xml.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/)?.[0] ?? '';
  return [...xfs.matchAll(/<xf\b[^>]*>/g)].map((m) => {
    const id = Number(attr(m[0], 'numFmtId') ?? 0);
    return custom.has(id) ? classifyFormat(custom.get(id)!) : (BUILTIN_FORMATS[id] ?? null);
  });
}

function richText(xml: string): string {
  return [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decodeXml(m[1])).join('');
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => (m[1] ? richText(m[1]) : ''));
}

const fmtNum = (n: number) => String(Number(n.toPrecision(15)));
const pad2 = (n: number) => String(n).padStart(2, '0');

function fmtSerial(serial: number, kind: 'date' | 'time' | 'datetime', date1904: boolean): string {
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const d = new Date(base + Math.round(serial * 86_400) * 1000);
  const day = `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  const secs = d.getUTCSeconds() ? `:${pad2(d.getUTCSeconds())}` : '';
  const time = `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}${secs}`;
  if (kind === 'date') return day;
  if (kind === 'time') return serial >= 1 ? `${fmtNum(serial * 24)} h` : time;
  return `${day} ${time}`;
}

function columnIndex(ref: string | undefined): number | null {
  const letters = ref?.match(/^[A-Z]+/i)?.[0];
  if (!letters) return null;
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

const MAX_COLUMNS = 200;

function xlsxText(pkg: Package): string {
  const main = pkg.mainPart('xl/workbook.xml');
  const wb = pkg.text(main);
  if (wb === null) throw new Error('unreadable Excel workbook');
  const rels = pkg.rels(main);
  const date1904 = /<workbookPr\b[^>]*\sdate1904="(1|true)"/.test(wb);
  const shared = parseSharedStrings(pkg.text(pkg.relOfType(main, '/sharedStrings')));
  const styles = parseStyles(pkg.text(pkg.relOfType(main, '/styles')));

  const out: string[] = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const rel = rels.get(attr(m[0], 'r:id') ?? '');
    if (!rel || !rel.type.endsWith('/worksheet')) continue;
    const xml = pkg.text(rel.target);
    if (!xml) continue;

    const rows: Map<number, string>[] = [];
    let minCol = Infinity;
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = new Map<number, string>();
      let next = 0;
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const col = columnIndex(attr(c[1], 'r')) ?? next;
        next = col + 1;
        const body = c[2] ?? '';
        const raw = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        const type = attr(c[1], 't') ?? 'n';
        let value = '';
        if (type === 's') value = raw !== undefined ? (shared[Number(raw)] ?? '') : '';
        else if (type === 'inlineStr') value = richText(body.match(/<is>([\s\S]*?)<\/is>/)?.[1] ?? '');
        else if (raw === undefined) value = '';
        else if (type === 'b') value = raw.trim() === '1' ? 'VRAI' : 'FAUX';
        else if (type === 'str' || type === 'e' || type === 'd') value = decodeXml(raw);
        else {
          const n = Number(raw);
          const fmt = styles[Number(attr(c[1], 's') ?? 0)] ?? null;
          if (!Number.isFinite(n)) value = decodeXml(raw);
          else if (fmt === 'percent') value = `${fmtNum(n * 100)} %`;
          else if (fmt) value = fmtSerial(n, fmt, date1904);
          else value = fmtNum(n);
        }
        value = value.replace(/\s+/g, ' ').trim();
        if (!value || col >= MAX_COLUMNS) continue;
        cells.set(col, value);
        minCol = Math.min(minCol, col);
      }
      if (cells.size) rows.push(cells);
    }
    if (!rows.length) continue;

    const hidden = /\sstate="(hidden|veryHidden)"/.test(m[0]) ? ' (masquée)' : '';
    out.push(`## Feuille « ${attr(m[0], 'name') ?? '?'} »${hidden}`);
    for (const cells of rows) {
      const max = Math.max(...cells.keys());
      const vals: string[] = [];
      for (let col = minCol; col <= max; col++) vals.push(cells.get(col) ?? '');
      out.push(vals.join(' | '));
    }
    out.push('');
  }
  return out.join('\n');
}
