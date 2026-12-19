'use strict';
// Test d'integrazione end-to-end del confine RPC (Fase 0).
// Avvia il binario Rust `syndicate-core` e parla il protocollo JSON-RPC reale.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CoreRpcClient, RpcError } = require('../out/coreRpcClient.js');

const BIN =
  process.env.SYNDICATE_CORE_BIN ||
  path.resolve(__dirname, '..', '..', 'core', 'target', 'debug', 'syndicate-core');

function waitForNotification(client, method, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off('notification', handler);
      reject(new Error(`timeout in attesa della notifica ${method}`));
    }, timeoutMs);
    const handler = (message) => {
      if (message.method === method) {
        clearTimeout(timer);
        client.off('notification', handler);
        resolve(message.params);
      }
    };
    client.on('notification', handler);
  });
}

test('round-trip RPC contro il binario syndicate-core', async (t) => {
  assert.ok(
    fs.existsSync(BIN),
    `binario non trovato: ${BIN} (esegui \`cargo build\` in core/)`
  );

  const client = new CoreRpcClient({
    binPath: BIN,
    env: { SYNDICATE_HEARTBEAT_MS: '250' },
  });
  client.on('error', () => {}); // evita l'eccezione speciale 'error' senza listener
  t.after(() => client.dispose());
  client.start();

  // 1. request/response semplice
  const pong = await client.request('ping');
  assert.equal(pong.pong, true);

  // 2. echo conserva il payload
  const echoed = await client.request('echo', { value: 42 });
  assert.equal(echoed.value, 42);

  // 3. specifiche hardware
  const specs = await client.request('get_hardware_specs');
  assert.ok(specs.os && typeof specs.cpuCores === 'number', 'specs incomplete');

  // 4. registrazione nodo (stato persistente nel core)
  const reg = await client.request('node_register', { nodeId: 'it-test-node' });
  assert.equal(reg.nodeId, 'it-test-node');

  // 5. I/O reale su filesystem: write → read
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synd-core-'));
  const file = path.join(dir, 'hello.txt');
  const written = await client.request('fs_write_file', { path: file, content: 'ciao synd' });
  assert.equal(written.bytesWritten, 9);
  const read = await client.request('fs_read_file', { path: file });
  assert.equal(read.content, 'ciao synd');

  // 6. notifica push: heartbeat con il nodeId appena registrato
  const heartbeat = await waitForNotification(client, 'heartbeat');
  assert.equal(heartbeat.nodeId, 'it-test-node');
  assert.ok(heartbeat.seq >= 1);

  // 7. errore JSON-RPC propagato con il codice corretto
  await assert.rejects(
    () => client.request('does_not_exist'),
    (error) => error instanceof RpcError && error.code === -32601
  );

  fs.rmSync(dir, { recursive: true, force: true });
});
