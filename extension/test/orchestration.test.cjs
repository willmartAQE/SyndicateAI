'use strict';
// Test dell'orchestratore in extension host (Fase 2, affondo 2.3b):
// il grafo del frontend (`useAppStore`/`syndNetworkClient`) viene impacchettato
// in `out/orchestration.js` e, una volta installato l'adattatore nativo, `invoke`
// di `tauriBridge` raggiunge il sidecar reale via `rpcRuntime` — senza modifiche a
// `tauriBridge.ts`/`useAppStore.ts`.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CoreRpcClient } = require('../out/coreRpcClient.js');
const { CoreBridge } = require('../out/coreBridge.js');

const orchestration = require('../out/orchestration.js');
const {
  installOrchestration,
  getHardwareSpecs,
  hasNativeTransport,
  useAppStore,
  applyHostCall,
  registerHostModule,
  getActiveAgentProjectRoot,
  startAppRuntime,
} = orchestration;

const BIN =
  process.env.SYNDICATE_CORE_BIN ||
  path.resolve(__dirname, '..', '..', 'core', 'target', 'debug', 'syndicate-core');

function inMemoryStore() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
  };
}

test('il bundle dell\'orchestrazione è caricabile in Node senza DOM', () => {
  assert.equal(typeof installOrchestration, 'function');
  assert.equal(typeof getHardwareSpecs, 'function');
  assert.equal(typeof hasNativeTransport, 'function');
  assert.equal(typeof useAppStore.getState, 'function', 'store zustand non inizializzato');
  assert.equal(typeof applyHostCall, 'function');
  assert.equal(typeof startAppRuntime, 'function');
});

test('applyHostCall: esegue una funzione host serializzabile (senza I/O)', async () => {
  // `getActiveServerUrl` è un getter puro: prova il dispatch per `target` senza rete.
  const url = await applyHostCall('syndNetworkClient', 'getActiveServerUrl', []);
  assert.equal(typeof url, 'string');
});

test('applyHostCall: rifiuta modulo o funzione sconosciuti', async () => {
  await assert.rejects(() => applyHostCall('moduloIgnoto', 'fn', []), /Modulo host sconosciuto/);
  await assert.rejects(
    () => applyHostCall('tauriBridge', 'fnIgnota', []),
    /Funzione host sconosciuta/
  );
});

test('registerHostModule: rende invocabile un modulo host aggiuntivo', async () => {
  // Superficie iniettata dall'estensione (es. `vscodeNative`): l'host la espone
  // alla webview senza esporre `vscode` (spec §4).
  registerHostModule('testSurface', { somma: (a, b) => a + b });
  assert.equal(await applyHostCall('testSurface', 'somma', [2, 3]), 5);
});

test('getActiveAgentProjectRoot: legge la root del progetto attivo dallo store', () => {
  // In Tauri il project root lo iniettava `get_active_project_root`; nell'host lo
  // fornisce lo stato dell'orchestrazione (usato da diff/terminale/FS core).
  useAppStore.setState({ agentProjectOverview: { projectRoot: '/tmp/progetto' } });
  assert.equal(getActiveAgentProjectRoot(), '/tmp/progetto');
  useAppStore.setState({ agentProjectOverview: null });
  assert.equal(getActiveAgentProjectRoot(), undefined);
  useAppStore.setState({ agentProjectOverview: { projectRoot: '' } });
  assert.equal(getActiveAgentProjectRoot(), undefined);
  useAppStore.setState({ agentProjectOverview: null });
});

test('installOrchestration instrada invoke del frontend sul core reale', async (t) => {
  assert.ok(
    fs.existsSync(BIN),
    `binario non trovato: ${BIN} (esegui \`cargo build\` in core/)`
  );

  // Prima dell'installazione non c'è alcun trasporto nativo nell'host Node.
  assert.equal(hasNativeTransport(), false, 'trasporto nativo già attivo prima dell\'install');

  const client = new CoreRpcClient({ binPath: BIN });
  client.on('error', () => {});
  t.after(() => client.dispose());
  const bridge = new CoreBridge(client);
  client.start();

  installOrchestration({
    invoke: (name, args) => bridge.invoke(name, args),
    listen: (event, handler) => bridge.listen(event, handler),
    keyValueStore: inMemoryStore(),
  });

  assert.equal(hasNativeTransport(), true, 'adattatore nativo non installato');

  // `getHardwareSpecs` di `tauriBridge.ts` (invariato) chiama
  // `invoke('get_hardware_specs')` perché ora crede di essere in runtime nativo.
  const specs = await getHardwareSpecs();
  assert.equal(typeof specs.os, 'string');
  assert.equal(typeof specs.cpuModel, 'string');
  assert.ok(specs.cpuCores >= 1, `cpuCores inatteso: ${specs.cpuCores}`);
});

test('startAppRuntime: cabla il runtime dell\'host e ritorna il cleanup', async (t) => {
  assert.ok(fs.existsSync(BIN), `binario non trovato: ${BIN} (esegui \`cargo build\` in core/)`);

  const client = new CoreRpcClient({ binPath: BIN });
  client.on('error', () => {});
  const bridge = new CoreBridge(client);
  client.start();
  t.after(() => client.dispose());

  installOrchestration({
    invoke: (name, args) => bridge.invoke(name, args),
    listen: (event, handler) => bridge.listen(event, handler),
    keyValueStore: inMemoryStore(),
  });

  // Nessun nodo registrato: `sendWorkerHello` esce prima di toccare la WebSocket
  // (assente in Node < 22), così il test resta su un percorso puro/RPC.
  useAppStore.setState({ nodeId: '', authToken: '' });

  // `startAppRuntime` (affondo 2.6) sottoscrive gli eventi push, avvia il polling
  // host-side e inizializza l'app: deve ritornare la funzione di arresto.
  const stop = startAppRuntime();
  assert.equal(typeof stop, 'function', 'startAppRuntime deve ritornare il cleanup');

  // Il cleanup rimuove timer e sottoscrizioni (nessun leak tra i test).
  stop();
});

test('syndNetworkClient.connect è host-safe senza WebSocket (affondo 2.7)', async () => {
  // Simula l'extension host Node < 22 (WebSocket assente): `connect` non deve
  // toccare `window` né lanciare; ritorna il cleanup (no-op) senza watchdog.
  const hadWebSocket = 'WebSocket' in globalThis;
  const original = globalThis.WebSocket;
  delete globalThis.WebSocket;
  try {
    const stop = await applyHostCall('syndNetworkClient', 'connect', ['http://127.0.0.1:9', {}]);
    assert.equal(typeof stop, 'function', 'connect deve ritornare la funzione di arresto');
    stop();
  } finally {
    if (hadWebSocket) {
      globalThis.WebSocket = original;
    }
  }
});
