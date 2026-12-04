import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SOURCE_DIR = path.join(ROOT_DIR, 'node_modules', 'onnxruntime-web', 'dist');
const TARGET_DIR = path.join(ROOT_DIR, 'public', 'ort');

const WASM_FILES = [
  'ort-wasm.wasm',
  'ort-wasm-simd.wasm',
  'ort-wasm-threaded.wasm',
  'ort-wasm-simd-threaded.wasm',
];

if (!fs.existsSync(SOURCE_DIR)) {
  console.warn('[Syndicate AI] onnxruntime-web/dist non trovata; sync WASM saltato.');
  process.exit(0);
}

fs.mkdirSync(TARGET_DIR, { recursive: true });

let copied = 0;
for (const filename of WASM_FILES) {
  const src = path.join(SOURCE_DIR, filename);
  if (!fs.existsSync(src)) continue;

  const dest = path.join(TARGET_DIR, filename);
  const srcSize = fs.statSync(src).size;
  if (fs.existsSync(dest) && fs.statSync(dest).size === srcSize) {
    continue;
  }
  fs.copyFileSync(src, dest);
  copied += 1;
}

if (copied > 0) {
  console.log(`[Syndicate AI] Sincronizzati ${copied} file ONNX WASM in public/ort/.`);
}

