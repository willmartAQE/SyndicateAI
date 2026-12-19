'use strict';
// Test del bus notifiche (Fase 2, affondo 2.2):
// - Coalescer: unit, accumulo e riversamento in batch, flush residuo alla dispose.
// - NotificationBus: subscribe/subscribeBatched contro il binario reale
//   `syndicate-core` sul canale heartbeat.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CoreRpcClient } = require('../out/coreRpcClient.js');
const { CoreBridge } = require('../out/coreBridge.js');
const {
  Coalescer,
  NotificationBus,
  NOTIFICATION_CHANNELS,
  STREAMING_CHANNELS,
} = require('../out/notifications.js');

const BIN =
  process.env.SYNDICATE_CORE_BIN ||
  path.resolve(__dirname, '..', '..', 'core', 'target', 'debug', 'syndicate-core');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('Coalescer: accumula i push e li riversa in un unico batch', async () => {
  const batches = [];
  const coalescer = new Coalescer((batch) => batches.push(batch), 30);

  coalescer.push(1);
  coalescer.push(2);
  coalescer.push(3);
  assert.equal(batches.length, 0, 'nessun flush sincrono al push');

  await sleep(90);
  assert.deepEqual(batches, [[1, 2, 3]]);

  coalescer.push(4);
  await sleep(90);
  assert.deepEqual(batches, [[1, 2, 3], [4]]);
});

test('Coalescer: la dispose riversa il buffer residuo', () => {
  const batches = [];
  const coalescer = new Coalescer((batch) => batches.push(batch), 10_000);
  coalescer.push('a');
  coalescer.push('b');
  coalescer.dispose();
  assert.deepEqual(batches, [['a', 'b']]);
});

test('Contratto canali: i canali streaming sono un sottoinsieme di quelli noti', () => {
  assert.ok(NOTIFICATION_CHANNELS.includes('synd-heartbeat'));
  for (const channel of STREAMING_CHANNELS) {
    assert.ok(
      NOTIFICATION_CHANNELS.includes(channel),
      `canale streaming non dichiarato: ${channel}`
    );
  }
});

test('NotificationBus: subscribe e subscribeBatched contro il core reale', async (t) => {
  assert.ok(
    fs.existsSync(BIN),
    `binario non trovato: ${BIN} (esegui \`cargo build\` in core/)`
  );

  const client = new CoreRpcClient({
    binPath: BIN,
    env: { SYNDICATE_HEARTBEAT_MS: '120' },
  });
  client.on('error', () => {});
  t.after(() => client.dispose());

  const bus = new NotificationBus(new CoreBridge(client));
  t.after(() => bus.dispose());
  client.start();

  const singles = [];
  const batches = [];
  await bus.subscribe('heartbeat', (payload) => singles.push(payload));
  const unlistenBatched = await bus.subscribeBatched(
    'heartbeat',
    (batch) => batches.push(batch),
    40
  );

  const deadline = Date.now() + 5000;
  while ((singles.length === 0 || batches.length === 0) && Date.now() < deadline) {
    await sleep(40);
  }
  assert.ok(singles.length >= 1, 'nessun heartbeat consegnato da subscribe');
  assert.ok(batches.length >= 1, 'nessun batch consegnato da subscribeBatched');
  assert.equal(typeof singles[0].seq, 'number');
  assert.equal(typeof batches[0][0].seq, 'number');

  // 1. Dopo l'unlisten del batched, i payload residui vengono riversati e non
  //    arrivano più nuovi batch.
  unlistenBatched();
  const batchesAfterUnsub = batches.length;
  await sleep(400); // ~3 heartbeat
  assert.equal(batches.length, batchesAfterUnsub, 'batch consegnati dopo unsubscribe');
  assert.ok(singles.length >= 1, 'la sottoscrizione singola ha smesso di ricevere');

  // 2. La dispose del bus interrompe la consegna.
  bus.dispose();
  const singlesAfterDispose = singles.length;
  await sleep(400);
  assert.equal(singles.length, singlesAfterDispose, 'notifiche consegnate dopo la dispose');
});
