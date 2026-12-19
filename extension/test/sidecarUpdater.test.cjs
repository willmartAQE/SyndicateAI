'use strict';
// Test dell'updater del sidecar (Fase 3, affondo 3.3).
// Puro Node: nessuna rete reale, download/versione iniettati. Copre parsing del
// manifest, confronto semver, selezione asset, controllo e swap atomico con
// verifica sha256.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const {
  resolveTargetKey,
  parseSemver,
  isNewerSemver,
  parseManifest,
  selectAsset,
  normalizeSha256,
  sha256File,
  checkSidecarUpdate,
  applySidecarUpdate,
} = require('../out/sidecarUpdater.js');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'synd-updater-'));
}

test('resolveTargetKey mappa platform/arch ai target di packaging', () => {
  assert.equal(resolveTargetKey('darwin', 'arm64'), 'darwin-arm64');
  assert.equal(resolveTargetKey('darwin', 'x64'), 'darwin-x64');
  assert.equal(resolveTargetKey('linux', 'x64'), 'linux-x64');
  assert.equal(resolveTargetKey('linux', 'arm64'), 'linux-arm64');
  assert.equal(resolveTargetKey('linux', 'arm'), 'linux-armhf');
  assert.equal(resolveTargetKey('win32', 'x64'), 'win32-x64');
  assert.equal(resolveTargetKey('win32', 'arm64'), 'win32-arm64');
  assert.equal(resolveTargetKey('freebsd', 'x64'), undefined);
});

test('parseSemver legge forme comuni e rifiuta input invalidi', () => {
  assert.deepEqual(parseSemver('1.2.3'), [1, 2, 3]);
  assert.deepEqual(parseSemver('v1.2.3'), [1, 2, 3]);
  assert.deepEqual(parseSemver('1.2'), [1, 2, 0]);
  assert.deepEqual(parseSemver('2.0.0-beta.1'), [2, 0, 0]);
  assert.equal(parseSemver('abc'), undefined);
  assert.equal(parseSemver(''), undefined);
});

test('isNewerSemver confronta le versioni', () => {
  assert.equal(isNewerSemver('0.0.2', '0.0.1'), true);
  assert.equal(isNewerSemver('0.1.0', '0.0.9'), true);
  assert.equal(isNewerSemver('1.0.0', '0.9.9'), true);
  assert.equal(isNewerSemver('0.0.1', '0.0.1'), false);
  assert.equal(isNewerSemver('0.0.1', '0.0.2'), false);
  assert.equal(isNewerSemver('v0.0.2', '0.0.1'), true);
  assert.equal(isNewerSemver('bad', '0.0.1'), false);
});

test('parseManifest valida e normalizza il manifest', () => {
  const manifest = parseManifest(
    JSON.stringify({
      version: ' 0.0.2 ',
      assets: {
        'darwin-arm64': { url: ' https://example.com/core ', sha256: 'ABC123' },
      },
    })
  );
  assert.equal(manifest.version, '0.0.2');
  assert.deepEqual(manifest.assets['darwin-arm64'], {
    url: 'https://example.com/core',
    sha256: 'abc123',
  });
});

test('parseManifest rifiuta manifest malformati', () => {
  assert.throws(() => parseManifest('not json'), /JSON/);
  assert.throws(() => parseManifest({ assets: {} }), /version/);
  assert.throws(() => parseManifest({ version: '1.0.0' }), /assets/);
  assert.throws(
    () => parseManifest({ version: '1.0.0', assets: { 'linux-x64': { sha256: 'a' } } }),
    /url/
  );
  assert.throws(
    () => parseManifest({ version: '1.0.0', assets: { 'linux-x64': { url: 'https://x' } } }),
    /sha256/
  );
});

test('selectAsset sceglie il target corretto', () => {
  const manifest = parseManifest({
    version: '1.0.0',
    assets: {
      'linux-x64': { url: 'https://x/linux', sha256: 'a' },
      'darwin-arm64': { url: 'https://x/mac', sha256: 'b' },
    },
  });
  assert.equal(selectAsset(manifest, 'darwin-arm64').url, 'https://x/mac');
  assert.equal(selectAsset(manifest, 'win32-x64'), undefined);
});

test('checkSidecarUpdate: non configurato non scarica nulla', async () => {
  let fetched = false;
  const res = await checkSidecarUpdate({
    manifestUrl: '   ',
    currentVersion: '0.0.1',
    target: 'darwin-arm64',
    fetchText: async () => {
      fetched = true;
      return '{}';
    },
  });
  assert.equal(res.reason, 'not-configured');
  assert.equal(res.updateAvailable, false);
  assert.equal(fetched, false);
});

test('checkSidecarUpdate: già aggiornato', async () => {
  const res = await checkSidecarUpdate({
    manifestUrl: 'https://x/manifest.json',
    currentVersion: '0.0.2',
    target: 'linux-x64',
    fetchText: async () =>
      JSON.stringify({ version: '0.0.2', assets: { 'linux-x64': { url: 'u', sha256: 's' } } }),
  });
  assert.equal(res.reason, 'up-to-date');
  assert.equal(res.updateAvailable, false);
  assert.equal(res.remoteVersion, '0.0.2');
});

test('checkSidecarUpdate: aggiornamento disponibile', async () => {
  const res = await checkSidecarUpdate({
    manifestUrl: 'https://x/manifest.json',
    currentVersion: '0.0.1',
    target: 'linux-x64',
    fetchText: async () =>
      JSON.stringify({ version: '0.0.3', assets: { 'linux-x64': { url: 'https://x/b', sha256: 'S' } } }),
  });
  assert.equal(res.reason, 'ok');
  assert.equal(res.updateAvailable, true);
  assert.equal(res.remoteVersion, '0.0.3');
  assert.deepEqual(res.asset, { url: 'https://x/b', sha256: 's' });
});

test('checkSidecarUpdate: nessun asset per la piattaforma', async () => {
  const res = await checkSidecarUpdate({
    manifestUrl: 'https://x/manifest.json',
    currentVersion: '0.0.1',
    target: 'win32-x64',
    fetchText: async () =>
      JSON.stringify({ version: '0.0.3', assets: { 'linux-x64': { url: 'u', sha256: 's' } } }),
  });
  assert.equal(res.reason, 'no-asset-for-platform');
  assert.equal(res.updateAvailable, false);
  assert.equal(res.asset, null);
});

test('checkSidecarUpdate: errore di rete riportato senza lanciare', async () => {
  const res = await checkSidecarUpdate({
    manifestUrl: 'https://x/manifest.json',
    currentVersion: '0.0.1',
    target: 'linux-x64',
    fetchText: async () => {
      throw new Error('boom');
    },
  });
  assert.equal(res.reason, 'error');
  assert.equal(res.updateAvailable, false);
  assert.match(res.error, /boom/);
});

test('sha256File calcola il digest del file', async () => {
  const dir = makeTempDir();
  const file = path.join(dir, 'blob');
  const content = Buffer.from('hello syndicate');
  fs.writeFileSync(file, content);
  assert.equal(await sha256File(file), sha256(content));
});

test('applySidecarUpdate: verifica sha256 e sostituisce con swap atomico', async () => {
  const dir = makeTempDir();
  const destPath = path.join(dir, 'bin', 'syndicate-core');
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, 'VECCHIO BINARIO');

  const content = Buffer.from('NUOVO BINARIO syndicate-core');
  const asset = { url: 'https://x/download', sha256: sha256(content) };

  await applySidecarUpdate({
    asset,
    destPath,
    download: async (_url, dest) => {
      fs.writeFileSync(dest, content);
    },
  });

  assert.equal(fs.readFileSync(destPath, 'utf8'), 'NUOVO BINARIO syndicate-core');
  assert.equal(fs.existsSync(`${destPath}.download`), false, 'file temporaneo non rimosso');
});

test('applySidecarUpdate: sha256 errato lascia il binario intatto', async () => {
  const dir = makeTempDir();
  const destPath = path.join(dir, 'syndicate-core');
  fs.writeFileSync(destPath, 'VECCHIO');

  await assert.rejects(
    () =>
      applySidecarUpdate({
        asset: { url: 'https://x/download', sha256: 'deadbeef' },
        destPath,
        download: async (_url, dest) => {
          fs.writeFileSync(dest, 'CONTENUTO NON CORRETTO');
        },
      }),
    /sha256 non corrispondente/
  );

  assert.equal(fs.readFileSync(destPath, 'utf8'), 'VECCHIO');
  assert.equal(fs.existsSync(`${destPath}.download`), false, 'file temporaneo non rimosso');
});

test('normalizeSha256 uniforma il digest', () => {
  assert.equal(normalizeSha256('  ABCdef  '), 'abcdef');
});
