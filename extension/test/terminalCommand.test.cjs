'use strict';
// Test d'integrazione del primo comando estratto (Fase 1): la sandbox del
// terminale agente esposta via RPC. Verifica validazione, blocco policy ed
// esecuzione reale attraverso il binario `syndicate-core`.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CoreRpcClient, RpcError } = require('../out/coreRpcClient.js');

const BIN =
  process.env.SYNDICATE_CORE_BIN ||
  path.resolve(__dirname, '..', '..', 'core', 'target', 'debug', 'syndicate-core');

// Codice di policy definito in core/src/protocol.rs (ERR_POLICY).
const ERR_POLICY = -32001;

test('sandbox terminale via RPC contro syndicate-core', async (t) => {
  assert.ok(
    fs.existsSync(BIN),
    `binario non trovato: ${BIN} (esegui \`cargo build\` in core/)`
  );

  // Heartbeat disattivato di fatto: non ci interessa qui e non deve interferire.
  const client = new CoreRpcClient({
    binPath: BIN,
    env: { SYNDICATE_HEARTBEAT_MS: '600000' },
  });
  client.on('error', () => {});
  t.after(() => client.dispose());
  client.start();

  // 1. validazione di un comando whitelisted
  const ok = await client.request('validate_command', { command: 'node --version' });
  assert.equal(ok.program, 'node');
  assert.deepEqual(ok.args, ['--version']);

  // 2. comando pericoloso → errore di policy, nessuna esecuzione
  await assert.rejects(
    () => client.request('validate_command', { command: 'rm -rf /' }),
    (error) => error instanceof RpcError && error.code === ERR_POLICY
  );

  // 3. esecuzione reale nella sandbox (node è il runtime del test, quindi presente)
  const run = await client.request('run_terminal_command', {
    command: 'node --version',
    projectRoot: process.cwd(),
  });
  assert.equal(run.success, true);
  assert.equal(run.exitCode, 0);
  assert.match(run.stdout.trim(), /^v\d+\./);

  // 4. esecuzione di un comando bloccato → errore di policy, nessuno spawn
  await assert.rejects(
    () =>
      client.request('run_terminal_command', {
        command: 'cat .env',
        projectRoot: process.cwd(),
      }),
    (error) => error instanceof RpcError && error.code === ERR_POLICY
  );
});
