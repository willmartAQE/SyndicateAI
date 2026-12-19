'use strict';
// Test d'integrazione del gruppo Git (Fase 1): i comandi di checkpoint/diff/
// rollback/accept esposti via RPC dal binario `syndicate-core`.
// Esercita la catena completa contro un repo temporaneo reale.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CoreRpcClient } = require('../out/coreRpcClient.js');

const BIN =
  process.env.SYNDICATE_CORE_BIN ||
  path.resolve(__dirname, '..', '..', 'core', 'target', 'debug', 'syndicate-core');

test('git checkpoint/diff/accept/rollback via RPC contro syndicate-core', async (t) => {
  assert.ok(
    fs.existsSync(BIN),
    `binario non trovato: ${BIN} (esegui \`cargo build\` in core/)`
  );

  const client = new CoreRpcClient({
    binPath: BIN,
    env: { SYNDICATE_HEARTBEAT_MS: '600000' },
  });
  client.on('error', () => {});
  t.after(() => client.dispose());
  client.start();

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synd-git-rpc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'a.txt'), 'v1');

  // 1. init_git_if_needed crea il repo e registra il primo checkpoint.
  const initialized = await client.request('init_git_if_needed', { projectRoot: root });
  assert.equal(initialized, true);
  assert.ok(fs.existsSync(path.join(root, '.git')));

  // Idempotente: la seconda chiamata riporta false.
  const again = await client.request('init_git_if_needed', { projectRoot: root });
  assert.equal(again, false);

  // 2. Checkpoint su tree sporco: crea un commit e riporta lo sha.
  fs.writeFileSync(path.join(root, 'a.txt'), 'v1b');
  const checkpoint = await client.request('create_checkpoint', { projectRoot: root });
  assert.equal(checkpoint.createdNewCommit, true);
  assert.match(checkpoint.commitSha, /^[0-9a-f]{7,}$/);

  // 3. Diff tracciato: la base è il checkpoint dello stato, non serve baseRef.
  fs.writeFileSync(path.join(root, 'a.txt'), 'v2');
  const diffs = await client.request('get_diff_since_checkpoint', { projectRoot: root });
  const entry = diffs.find((d) => d.path === 'a.txt');
  assert.ok(entry, 'diff di a.txt mancante');
  assert.equal(entry.status, 'modified');
  assert.equal(entry.oldContent.trim(), 'v1b');
  assert.equal(entry.newContent.trim(), 'v2');

  // 4. I file non tracciati compaiono come "added".
  fs.writeFileSync(path.join(root, 'nuovo.txt'), 'ciao');
  const diffs2 = await client.request('get_diff_since_checkpoint', { projectRoot: root });
  const added = diffs2.find((d) => d.path === 'nuovo.txt');
  assert.ok(added, 'diff del file non tracciato mancante');
  assert.equal(added.status, 'added');
  assert.equal(added.newContent.trim(), 'ciao');

  // 5. accept_changes committa le modifiche correnti e avanza lo sha.
  const accepted = await client.request('accept_changes', {
    projectRoot: root,
    message: 'feat: test integrazione',
  });
  assert.equal(accepted.committedFiles, 2);
  assert.equal(accepted.message, 'feat: test integrazione');
  assert.notEqual(accepted.commitSha, checkpoint.commitSha);

  // 6. rollback_to_checkpoint scarta la modifica non committata tornando all'ultimo commit.
  fs.writeFileSync(path.join(root, 'a.txt'), 'v3');
  const head = await client.request('rollback_to_checkpoint', { projectRoot: root });
  assert.equal(head, accepted.commitSha);
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8').trim(), 'v2');
});
