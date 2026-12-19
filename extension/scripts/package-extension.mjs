// Packaging dell'estensione (Fase 3): produce un `.vsix` installabile che
// include il binario `syndicate-core` per la piattaforma richiesta (nativa o
// **cross-arch**).
//
// Passi:
//   1. compila l'estensione (`npm run compile`: tsc + bundle orchestrazione/webview);
//   2. compila il sidecar Rust in release per la tripla del target
//      (`cargo build --release --bin syndicate-core [--target <tripla>]`);
//   3. copia il binario in `bin/` col nome atteso a runtime (`syndicate-core[.exe]`);
//   4. invoca `vsce package --target <piattaforma>` → `.vsix` per OS/arch del target.
//
// Il `.vsix` resta in `extension/dist/`: **nessuna pubblicazione** (Open VSX/Marketplace).
//
// Cross-arch: se il `--target` differisce dalla piattaforma dell'host, il sidecar
// è compilato con `--target <tripla Rust>` e letto da `core/target/<tripla>/release`.
// La tripla può essere forzata con `--rust-target <tripla>`; il binario cargo può
// essere sostituito (es. `cross` per il cross Linux) via env `SYNDICATE_CARGO`.
//
// Flag: `--skip-compile`, `--skip-core`, `--target <t>`, `--rust-target <tripla>`, `--out <file>`.

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.join(here, '..');
const repoRoot = path.join(extRoot, '..');

const args = process.argv.slice(2);
const hasFlag = (flag) => args.includes(flag);
const flagValue = (flag) => {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
};

// Piattaforma Node → target VS Code (`--target`). Il target marca il `.vsix`
// come specifico per OS/arch, così non viene installato su piattaforme diverse.
const TARGETS = {
  'darwin-x64': 'darwin-x64',
  'darwin-arm64': 'darwin-arm64',
  'linux-x64': 'linux-x64',
  'linux-arm64': 'linux-arm64',
  'linux-arm': 'linux-armhf',
  'win32-x64': 'win32-x64',
  'win32-arm64': 'win32-arm64',
};

// Target VS Code → tripla Rust (per la compilazione cross-arch).
const RUST_TRIPLES = {
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'linux-armhf': 'armv7-unknown-linux-gnueabihf',
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc',
};

const hostTarget = TARGETS[`${process.platform}-${process.arch}`];
const target = flagValue('--target') ?? hostTarget;
if (!target) {
  console.error(`Piattaforma non supportata: ${process.platform}-${process.arch}. Usa --target.`);
  process.exit(1);
}

// Cross-arch: il target richiesto non è quello dell'host → serve `--target <tripla>`.
const isCross = target !== hostTarget;
const rustTriple = flagValue('--rust-target') ?? RUST_TRIPLES[target];
if (isCross && !rustTriple) {
  console.error(`Nessuna tripla Rust nota per il target "${target}". Usa --rust-target.`);
  process.exit(1);
}

// Nome del binario in base al target (non all'host): Windows usa `.exe`.
const isWindowsTarget = target.startsWith('win32');
const binName = isWindowsTarget ? 'syndicate-core.exe' : 'syndicate-core';

// Su Windows `npm`/`npx` sono shim `.cmd`: `spawnSync` senza shell non li risolve.
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx';

function run(command, argv, cwd) {
  const shown = path.relative(repoRoot, cwd) || '.';
  console.log(`\n$ ${command} ${argv.join(' ')}   (cwd: ${shown})`);
  // Su Windows gli shim `npm.cmd`/`npx.cmd` richiedono una shell: da Node 24
  // `spawnSync` di un `.cmd` senza `shell: true` fallisce (status null).
  const result = spawnSync(command, argv, {
    cwd,
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    console.error(`\nComando fallito (exit ${result.status ?? 'n/d'}): ${command}`);
    process.exit(result.status ?? 1);
  }
}

// 1. Compila l'estensione (out/extension.js + orchestration.js + webview).
if (hasFlag('--skip-compile')) {
  console.log('· compile saltato (--skip-compile)');
} else {
  run(NPM, ['run', 'compile'], extRoot);
}

// 2. Compila il sidecar in release per il target (nativo o cross).
//    `SYNDICATE_CARGO` permette di usare `cross` (es. cross Linux arm64).
const cargo = process.env.SYNDICATE_CARGO || 'cargo';
const coreDir = path.join(repoRoot, 'core');
const releaseBin = isCross
  ? path.join(coreDir, 'target', rustTriple, 'release', binName)
  : path.join(coreDir, 'target', 'release', binName);
if (hasFlag('--skip-core')) {
  console.log('· cargo build saltato (--skip-core)');
} else {
  const cargoArgs = ['build', '--release', '--bin', 'syndicate-core'];
  if (isCross) cargoArgs.push('--target', rustTriple);
  run(cargo, cargoArgs, coreDir);
}
if (!fs.existsSync(releaseBin)) {
  console.error(`Binario non trovato: ${releaseBin}`);
  process.exit(1);
}

// 3. Copia il binario in `bin/` (dove `resolveCoreBinary` lo cerca a runtime).
const binDir = path.join(extRoot, 'bin');
fs.mkdirSync(binDir, { recursive: true });
const stagedBin = path.join(binDir, binName);
fs.copyFileSync(releaseBin, stagedBin);
if (!isWindowsTarget) fs.chmodSync(stagedBin, 0o755);
const sizeMb = (fs.statSync(stagedBin).size / 1e6).toFixed(1);
console.log(`· sidecar impacchettato: bin/${binName} (${sizeMb} MB)`);

// 4. `vsce package` col target della piattaforma (nessuna pubblicazione).
const distDir = path.join(extRoot, 'dist');
fs.mkdirSync(distDir, { recursive: true });
const extPkg = JSON.parse(fs.readFileSync(path.join(extRoot, 'package.json'), 'utf8'));
const outArg = flagValue('--out') ?? `${extPkg.name}-${extPkg.version}-${target}.vsix`;
const outPath = path.isAbsolute(outArg) ? outArg : path.join(distDir, outArg);

run(NPX, ['--no-install', '@vscode/vsce', 'package', '--target', target, '--out', outPath], extRoot);

console.log(`\n✓ .vsix prodotto: ${outPath}`);
