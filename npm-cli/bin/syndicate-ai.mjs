#!/usr/bin/env node
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PKG_PATH = path.resolve(__dirname, '..', 'package.json');
const REPO_URL = 'https://github.com/willmartAQE/SyndicateAI.git';

const args = process.argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
  console.log(`Syndicate AI — Decentralized Vibe Coding Installer

Usage:
  npx syndicate-ai [directory] [options]

Options:
  [directory]   Target folder name (default: ./SyndicateAI)
  --build       Also compile the native release desktop app after setup
  -v, --version Show CLI version
  -h, --help    Show this help message
`);
  process.exit(0);
}

if (args.includes('--version') || args.includes('-v')) {
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));
  console.log(pkg.version || '0.1.3');
  process.exit(0);
}

const shouldBuild = args.includes('--build');
const dirArg = args.find((a) => !a.startsWith('-')) || 'SyndicateAI';
const targetDir = path.resolve(process.cwd(), dirArg);
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

try {
  execFileSync('git', ['--version'], { stdio: 'ignore' });
} catch {
  console.error('[Syndicate AI] Error: git is required. Install Git and try again.');
  process.exit(1);
}

console.log('[Syndicate AI] One Machine is a Tool. The Syndicate is a Weapon.');

if (!fs.existsSync(targetDir)) {
  console.log(`[Syndicate AI] Cloning ${REPO_URL} into ${targetDir}...`);
  execFileSync('git', ['clone', REPO_URL, targetDir], { stdio: 'inherit' });
} else if (fs.existsSync(path.join(targetDir, '.git'))) {
  console.log(`[Syndicate AI] Updating existing repository in ${targetDir}...`);
  execFileSync('git', ['pull', '--ff-only'], { cwd: targetDir, stdio: 'inherit' });
} else {
  console.error(
    `[Syndicate AI] Directory "${dirArg}" already exists and is not a SyndicateAI git clone. Pick another folder name.`
  );
  process.exit(1);
}

console.log('[Syndicate AI] Installing dependencies & Desktop shortcut...');
execSync(`${npmCmd} run install:all`, { cwd: targetDir, stdio: 'inherit' });

if (shouldBuild) {
  console.log('[Syndicate AI] Building native release desktop app...');
  execSync(`${npmCmd} run install:desktop -- --build`, { cwd: targetDir, stdio: 'inherit' });
}

console.log('');
console.log('[Syndicate AI] Setup complete!');
console.log('  - Open the "Syndicate AI" shortcut on your Desktop, or run:');
console.log(`    cd ${dirArg} && npm run tauri:dev`);
