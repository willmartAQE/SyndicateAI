import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(__dirname, '..');

/**
 * Garantisce un heap Node sufficiente per Vite/Rollup su macOS CI e Windows a bassa RAM.
 */
function buildNodeEnv() {
  const env = { ...process.env };
  const currentOpts = env.NODE_OPTIONS || '';
  const match = currentOpts.match(/--max-old-space-size=(\d+)/);
  const targetMb = 4096;

  if (!match) {
    env.NODE_OPTIONS = `${currentOpts} --max-old-space-size=${targetMb}`.trim();
  } else if (Number(match[1]) < targetMb) {
    env.NODE_OPTIONS = currentOpts.replace(/--max-old-space-size=\d+/, `--max-old-space-size=${targetMb}`);
  }
  return env;
}

function runLocalBin(binName, args, env) {
  const ext = process.platform === 'win32' ? '.cmd' : '';
  const localBin = path.join(PROJECT_DIR, 'node_modules', '.bin', `${binName}${ext}`);

  const useShell = process.platform === 'win32';
  const executable = fs.existsSync(localBin) ? localBin : `${binName}${ext}`;
  const res = spawnSync(executable, args, {
    cwd: PROJECT_DIR,
    env,
    stdio: 'inherit',
    shell: useShell,
  });

  if (res.error) {
    console.error(`[build] Errore esecuzione ${binName}:`, res.error.message);
    process.exit(1);
  }
  if (typeof res.status === 'number' && res.status !== 0) {
    process.exit(res.status);
  }
}

const env = buildNodeEnv();
runLocalBin('tsc', [], env);
runLocalBin('vite', ['build'], env);

