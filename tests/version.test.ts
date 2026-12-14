import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkForUpdate, readLocalRelease } from '../src/server/version.ts';

const REPO = 'exemple/dialog-test';

function install(release: number): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dialog-version-'));
  fs.writeFileSync(path.join(dir, 'version.json'), JSON.stringify({ release, date: '2026-12-01', repo: REPO, history: [], files: {} }));
  return dir;
}

function fakeFetch(body: unknown, status = 200, seen: string[] = []): typeof fetch {
  return (async (url: string | URL | Request) => {
    seen.push(String(url));
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
}

const latest = {
  release: 4,
  date: '2026-12-14',
  repo: REPO,
  history: [
    { release: 4, date: '2026-12-14', notes: 'Key points for long documents' },
    { release: 3, date: '2026-12-10', notes: 'Google Docs shortcuts' },
    { release: 2, date: '2026-12-01', notes: 'Already installed' },
  ],
  files: {},
};

test('development copy (no version.json): no check, no request', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dialog-version-'));
  const seen: string[] = [];
  assert.equal(readLocalRelease(dir), null);
  assert.equal(await checkForUpdate({ root: dir, fetchImpl: fakeFetch(latest, 200, seen) }), null);
  assert.deepEqual(seen, []);
});

test('newer version: number, date and the notes of the missing versions', async () => {
  const seen: string[] = [];
  const u = await checkForUpdate({ root: install(2), fetchImpl: fakeFetch(latest, 200, seen) });
  assert.deepEqual(u, {
    current: 2,
    latest: 4,
    date: '2026-12-14',
    notes: ['Key points for long documents', 'Google Docs shortcuts'],
    url: `https://github.com/${REPO}`,
  });
  assert.deepEqual(seen, [`https://raw.githubusercontent.com/${REPO}/main/version.json`]);
});

test('up to date, offline, or unexpected answer: nothing to show', async () => {
  assert.equal(await checkForUpdate({ root: install(4), fetchImpl: fakeFetch(latest) }), null);
  assert.equal(await checkForUpdate({ root: install(2), fetchImpl: fakeFetch({}, 404) }), null);
  assert.equal(await checkForUpdate({ root: install(2), fetchImpl: fakeFetch({ release: 'x' }) }), null);
  assert.equal(await checkForUpdate({ root: install(2), fetchImpl: fakeFetch({ ...latest, repo: 'autre/depot' }) }), null);
  const offline = (async () => {
    throw new TypeError('fetch failed');
  }) as typeof fetch;
  assert.equal(await checkForUpdate({ root: install(2), fetchImpl: offline }), null);
});
