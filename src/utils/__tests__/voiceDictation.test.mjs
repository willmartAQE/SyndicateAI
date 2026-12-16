import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const ts = require('typescript');

function loadTsModule(relPathFromSrc) {
  const fullPath = path.resolve(__dirname, '../../', relPathFromSrc);
  const src = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;

  const module = { exports: {} };
  const sandbox = {
    module,
    exports: module.exports,
    require,
    console,
    Uint8Array,
    Float32Array,
    ArrayBuffer,
    DataView,
    window: undefined,
    navigator: undefined,
    WebSocket: undefined,
  };
  vm.runInNewContext(transpiled, sandbox, { filename: fullPath });
  return module.exports;
}

const {
  TARGET_VOICE_SAMPLE_RATE,
  downsampleFloat32To16kHz,
  encodeSherpaOfflineFrame,
  parseSherpaTranscriptPayload,
} = loadTsModule('utils/voiceDictation.ts');

test('downsampleFloat32To16kHz resamples 48kHz audio cleanly by 3x ratio', () => {
  const input = new Float32Array(480);
  for (let i = 0; i < input.length; i += 1) {
    input[i] = i / 480;
  }
  const out = downsampleFloat32To16kHz(input, 48000);
  assert.equal(out.length, 160);
  assert.ok(Math.abs(out[0] - 0) < 1e-6);
  assert.ok(Math.abs(out[80] - 0.5) < 0.01);
});

test('encodeSherpaOfflineFrame writes little-endian rate, byte size, and float32 PCM', () => {
  const samples = new Float32Array([0.25, -0.5, 0.75]);
  const frame = encodeSherpaOfflineFrame(samples, TARGET_VOICE_SAMPLE_RATE);
  assert.equal(frame.byteLength, 8 + 12);

  const view = new DataView(frame.buffer);
  assert.equal(view.getInt32(0, true), 16000);
  assert.equal(view.getInt32(4, true), 12);
  assert.ok(Math.abs(view.getFloat32(8, true) - 0.25) < 1e-6);
  assert.ok(Math.abs(view.getFloat32(12, true) - -0.5) < 1e-6);
  assert.ok(Math.abs(view.getFloat32(16, true) - 0.75) < 1e-6);
});

test('parseSherpaTranscriptPayload extracts and trims text field from sherpa JSON', () => {
  assert.equal(
    parseSherpaTranscriptPayload('{"text": " Ciao Syndicate, crea un endpoint FastAPI. "}'),
    'Ciao Syndicate, crea un endpoint FastAPI.'
  );
  assert.equal(parseSherpaTranscriptPayload('   '), '');
});

