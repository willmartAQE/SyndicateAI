'use strict';
// Test d'integrazione del CoreBridge (Fase 2, affondo 2.1).
// Verifica che `invoke` mappi il request/response RPC e che `listen` faccia il
// fan-out per nome delle notifiche push, con la stessa forma `{ event, payload }`
// dei `listen` di Tauri. Gira contro il binario reale `syndicate-core`.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CoreRpcClient, RpcError } = require('../out/coreRpcClient.js');
const { CoreBridge } = require('../out/coreBridge.js');

const BIN =
  process.env.SYNDICATE_CORE_BIN ||
  path.resolve(__dirname, '..', '..', 'core', 'target', 'debug', 'syndicate-core');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('CoreBridge: invoke mappa request e listen fa fan-out delle notifiche', async (t) => {
  assert.ok(
    fs.existsSync(BIN),
    `binario non trovato: ${BIN} (esegui \`cargo build\` in core/)`
  );

  const client = new CoreRpcClient({
    binPath: BIN,
    env: { SYNDICATE_HEARTBEAT_MS: '150' },
  });
  client.on('error', () => {});
  t.after(() => client.dispose());

  const bridge = new CoreBridge(client);
  client.start();

  // 1. invoke → request/response correlato per id.
  const pong = await bridge.invoke('ping');
  assert.equal(pong.pong, true);
  const echoed = await bridge.invoke('echo', { value: 7 });
  assert.equal(echoed.value, 7);

  // 2. listen: il callback riceve { event, payload } come i listen di Tauri.
  const primary = [];
  await bridge.listen('heartbeat', (e) => {
    assert.equal(e.event, 'heartbeat');
    primary.push(e.payload);
  });

  const deadline = Date.now() + 5000;
  while (primary.length === 0 && Date.now() < deadline) {
    await sleep(50);
  }
  assert.ok(primary.length >= 1, 'nessun heartbeat ricevuto');
  assert.equal(typeof primary[0].seq, 'number');

  // 3. unsubscribe: dopo l'unlisten non arrivano più notifiche a quel listener,
  //    mentre il listener ancora attivo continua a riceverle.
  const secondary = [];
  const unlistenSecondary = await bridge.listen('heartbeat', (e) => secondary.push(e.payload));
  unlistenSecondary();
  const secondaryAfterUnsub = secondary.length;
  await sleep(500); // ~3 intervalli di heartbeat
  assert.equal(secondary.length, secondaryAfterUnsub, 'notifiche consegnate dopo unsubscribe');
  assert.ok(primary.length >= 1, 'il listener attivo ha smesso di ricevere');

  // 4. errore JSON-RPC propagato con il codice corretto.
  await assert.rejects(
    () => bridge.invoke('does_not_exist'),
    (error) => error instanceof RpcError && error.code === -32601
  );
});
