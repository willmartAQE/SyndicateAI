import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Verifica che gli util runtime siano host-agnostici (Fase 2, affondo 2.3a):
// carica `runtimeEnv.ts` in un contesto VM controllato per simulare host diversi
// (extension host Node senza `window`/`localStorage`; host con crypto/storage).

const require = createRequire(import.meta.url);
const ts = require('typescript');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(__dirname, '..', '..');

function loadRuntimeEnv(sandboxGlobals) {
  const absPath = path.join(SRC_ROOT, 'utils', 'runtimeEnv.ts');
  const source = fs.readFileSync(absPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: absPath,
  });

  const mod = { exports: {} };
  vm.runInNewContext(transpiled.outputText, {
    module: mod,
    exports: mod.exports,
    require,
    console,
    ...sandboxGlobals,
  });
  return mod.exports;
}

function makeStore() {
  const backing = new Map();
  return {
    backing,
    store: {
      getItem: (key) => (backing.has(key) ? backing.get(key) : null),
      setItem: (key, value) => backing.set(key, value),
      removeItem: (key) => backing.delete(key),
    },
  };
}

test('host senza window/localStorage: WebCrypto assente e storage in-memory', () => {
  const env = loadRuntimeEnv({});

  assert.equal(env.getWebCrypto(), undefined);
  assert.equal(env.hasWebCrypto(), false);

  const store = env.getKeyValueStore();
  store.setItem('k', 'v');
  assert.equal(store.getItem('k'), 'v');
  store.removeItem('k');
  assert.equal(store.getItem('k'), null);
});

test('host con WebCrypto: getWebCrypto/hasWebCrypto disponibili', () => {
  const env = loadRuntimeEnv({ crypto: globalThis.crypto });

  assert.ok(env.getWebCrypto());
  assert.equal(env.hasWebCrypto(), true);
});

test('storage iniettato (globalState) ha la precedenza sul fallback', () => {
  const env = loadRuntimeEnv({});
  const { backing, store } = makeStore();

  env.setKeyValueStore(store);
  env.getKeyValueStore().setItem('a', '1');
  assert.equal(backing.get('a'), '1');
  assert.equal(env.getKeyValueStore().getItem('a'), '1');
});

test('host con localStorage: lo storage chiave-valore lo usa', () => {
  const { backing, store } = makeStore();
  const env = loadRuntimeEnv({ localStorage: store });

  env.getKeyValueStore().setItem('x', 'y');
  assert.equal(backing.get('x'), 'y');
});

test('host senza WebSocket (extension host Node < 22): getWebSocketCtor è undefined', () => {
  const env = loadRuntimeEnv({});
  assert.equal(env.getWebSocketCtor(), undefined);
});

test('host con WebSocket (browser/Node >= 22): getWebSocketCtor lo espone', () => {
  class FakeWebSocket {}
  const env = loadRuntimeEnv({ WebSocket: FakeWebSocket });
  assert.equal(env.getWebSocketCtor(), FakeWebSocket);
});
