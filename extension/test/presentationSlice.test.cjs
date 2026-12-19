'use strict';
// Test della slice di presentazione (Fase 2, affondi 2.4b/2.4c): proiezione
// **serializzabile** host → webview, con eliminazione delle funzioni e redazione
// dei segreti.

const test = require('node:test');
const assert = require('node:assert/strict');
const { snapshotPresentation, REDACTED_STORE_FIELDS } = require('../out/presentationSlice.js');

test('snapshotPresentation: elimina le funzioni e mantiene i dati serializzabili', () => {
  const snapshot = snapshotPresentation({
    theme: 'dark',
    language: 'it',
    messages: [{ text: 'ciao' }],
    setTheme: () => {},
    initializeApp: async () => {},
  });
  assert.deepEqual(snapshot, { theme: 'dark', language: 'it', messages: [{ text: 'ciao' }] });
  assert.equal('setTheme' in snapshot, false);
  assert.equal('initializeApp' in snapshot, false);
});

test('snapshotPresentation: redige i campi segreti', () => {
  const snapshot = snapshotPresentation({ authToken: 'segreto', nodeId: 'n1' });
  assert.equal('authToken' in snapshot, false);
  assert.equal(snapshot.nodeId, 'n1');
  assert.deepEqual(REDACTED_STORE_FIELDS, ['authToken']);
});
