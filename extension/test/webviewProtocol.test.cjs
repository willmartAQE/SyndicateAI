'use strict';
// Test del contratto messaggi webview ↔ host (Fase 2, affondi 2.4a/2.4c):
// validazione e instradamento dei messaggi puri, senza dipendere da `vscode`.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  dispatchWebviewMessage,
  isWebviewAction,
  isHostToWebviewMessage,
} = require('../out/webviewProtocol.js');

test('dispatchWebviewMessage: `ready` invoca onReady', () => {
  const calls = [];
  const handled = dispatchWebviewMessage({ kind: 'ready' }, { onReady: () => calls.push('ready') });
  assert.equal(handled, true);
  assert.deepEqual(calls, ['ready']);
});

test('dispatchWebviewMessage: `action` dello store propaga l\'azione', () => {
  const seen = [];
  const handled = dispatchWebviewMessage(
    { kind: 'action', id: 1, name: 'setTheme', args: ['light'] },
    { onAction: (action) => seen.push(action) }
  );
  assert.equal(handled, true);
  assert.deepEqual(seen, [{ kind: 'action', id: 1, name: 'setTheme', args: ['light'] }]);
});

test('dispatchWebviewMessage: `action` con target (host-call) è accettata', () => {
  const seen = [];
  const handled = dispatchWebviewMessage(
    { kind: 'action', id: 2, target: 'tauriBridge', name: 'openExternalUrl', args: ['https://x'] },
    { onAction: (action) => seen.push(action) }
  );
  assert.equal(handled, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].target, 'tauriBridge');
});

test('isWebviewAction: rifiuta azioni malformate', () => {
  assert.equal(isWebviewAction({ kind: 'action', id: 1, name: 'x', args: [] }), true);
  assert.equal(isWebviewAction({ kind: 'action', id: 1, name: '', args: [] }), false);
  assert.equal(isWebviewAction({ kind: 'action', id: '1', name: 'x', args: [] }), false);
  assert.equal(isWebviewAction({ kind: 'action', id: 1, name: 'x', args: 'no' }), false);
  assert.equal(isWebviewAction({ kind: 'action', id: 1, name: 'x', args: [], target: 5 }), false);
  assert.equal(isWebviewAction({ kind: 'ready' }), false);
});

test('dispatchWebviewMessage: kind sconosciuto o non-oggetto è rifiutato', () => {
  assert.equal(dispatchWebviewMessage({ kind: 'boh' }, {}), false);
  assert.equal(dispatchWebviewMessage(null, {}), false);
  assert.equal(dispatchWebviewMessage('ready', {}), false);
  assert.equal(dispatchWebviewMessage(42, {}), false);
});

test('isHostToWebviewMessage: valida `state`, `event` e `action-result`', () => {
  assert.equal(
    isHostToWebviewMessage({ kind: 'state', state: { theme: 'dark' }, actions: ['setTheme'] }),
    true
  );
  assert.equal(isHostToWebviewMessage({ kind: 'event', channel: 'core-status', payload: {} }), true);
  assert.equal(isHostToWebviewMessage({ kind: 'action-result', id: 1, ok: true }), true);
});

test('isHostToWebviewMessage: rifiuta payload malformati', () => {
  assert.equal(isHostToWebviewMessage({ kind: 'state', state: null, actions: [] }), false);
  assert.equal(isHostToWebviewMessage({ kind: 'state', state: { theme: 'dark' } }), false);
  assert.equal(isHostToWebviewMessage({ kind: 'event' }), false);
  assert.equal(isHostToWebviewMessage({ kind: 'action-result', ok: true }), false);
  assert.equal(isHostToWebviewMessage({ kind: 'ready' }), false);
  assert.equal(isHostToWebviewMessage(undefined), false);
});
