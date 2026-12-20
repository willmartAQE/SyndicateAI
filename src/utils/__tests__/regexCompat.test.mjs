import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_ROOT = path.resolve(__dirname, '..', '..');

// Costruita senza lookbehind nel sorgente: e' proprio il costrutto che la webview
// (WebKit su macOS datati) non sa parsare, quindi il file di test non deve contenerlo
// letteralmente, altrimenti farebbe fallire la guardia su se stesso.
const LOOKBEHIND_RE = new RegExp('\\(\\?<[=!]');

const SCANNABLE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;

function collectSourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSourceFiles(abs));
    } else if (SCANNABLE_EXT.test(entry.name)) {
      out.push(abs);
    }
  }
  return out;
}

test('src/ non contiene lookbehind RegExp (compatibilita WebKit/macOS datati)', () => {
  const offenders = [];
  for (const file of collectSourceFiles(SRC_ROOT)) {
    if (LOOKBEHIND_RE.test(fs.readFileSync(file, 'utf8'))) {
      offenders.push(path.relative(SRC_ROOT, file));
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `Lookbehind RegExp non supportata da WebKit su macOS datati (richiede Safari 16.4+). File da correggere: ${offenders.join(', ')}`
  );
});
