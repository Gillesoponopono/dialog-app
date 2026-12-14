import zlib from 'node:zlib';

// Lecteur ZIP minimal (sans dépendance) : suffit pour les fichiers Office (.docx, .xlsx,
// .pptx sont des archives ZIP de fichiers XML) et pour les dossiers téléchargés depuis Dropbox.
// Lit le répertoire central (tailles fiables même avec descripteurs de données) ; gère ZIP64.

export interface ZipEntry {
  name: string;
  size: number;
  dir: boolean;
  read(): Buffer;
}

const MAX_ENTRY_BYTES = 512 * 1024 * 1024;

export function isZip(buf: Buffer): boolean {
  return buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50;
}

/** Conteneur OLE : ancien format Office (.doc, .xls, .ppt) ou fichier Office protégé par mot de passe. */
export function isOle(buf: Buffer): boolean {
  return buf.length >= 8 && buf.readUInt32BE(0) === 0xd0cf11e0 && buf.readUInt32BE(4) === 0xa1b11ae1;
}

function decodeName(raw: Buffer, utf8Flag: boolean): string {
  const s = raw.toString('utf8');
  return utf8Flag || !s.includes('�') ? s : raw.toString('latin1');
}

export function readZip(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22, min = Math.max(0, buf.length - 22 - 0xffff); i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('unreadable ZIP archive');
  let count = buf.readUInt16LE(eocd + 10);
  let cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || buf.readUInt32LE(loc) !== 0x07064b50) throw new Error('unreadable ZIP64 archive');
    const rec = Number(buf.readBigUInt64LE(loc + 8));
    if (buf.readUInt32LE(rec) !== 0x06064b50) throw new Error('unreadable ZIP64 archive');
    count = Number(buf.readBigUInt64LE(rec + 32));
    cdOffset = Number(buf.readBigUInt64LE(rec + 48));
  }

  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('corrupt ZIP directory');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    let compSize = buf.readUInt32LE(p + 20);
    let size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    let local = buf.readUInt32LE(p + 42);
    const name = decodeName(buf.subarray(p + 46, p + 46 + nameLen), (flags & 0x800) !== 0);
    // Champ supplémentaire ZIP64 : tailles et position sur 64 bits.
    for (let e = p + 46 + nameLen, end = e + extraLen; e + 4 <= end; ) {
      const id = buf.readUInt16LE(e);
      const len = buf.readUInt16LE(e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) (size = Number(buf.readBigUInt64LE(q))), (q += 8);
        if (compSize === 0xffffffff) (compSize = Number(buf.readBigUInt64LE(q))), (q += 8);
        if (local === 0xffffffff) local = Number(buf.readBigUInt64LE(q));
      }
      e += 4 + len;
    }
    p += 46 + nameLen + extraLen + commentLen;

    const encrypted = (flags & 1) !== 0;
    const at = local;
    const csize = compSize;
    entries.push({
      name,
      size,
      dir: name.endsWith('/'),
      read() {
        if (encrypted) throw new Error(`${name}: encrypted file`);
        if (size > MAX_ENTRY_BYTES) throw new Error(`${name}: too large`);
        if (buf.readUInt32LE(at) !== 0x04034b50) throw new Error(`${name}: corrupt ZIP entry`);
        const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
        const data = buf.subarray(start, start + csize);
        if (method === 0) return data;
        if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES });
        throw new Error(`${name}: unsupported ZIP compression (method ${method})`);
      },
    });
  }
  return entries;
}
