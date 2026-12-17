import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_DIR = path.resolve(__dirname, '..');

const pkgJson = JSON.parse(fs.readFileSync(path.join(PROJECT_DIR, 'package.json'), 'utf8'));
const APP_VERSION = String(pkgJson.version || '0.1.0').trim() || '0.1.0';

function parseArgValue(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  const eqPrefix = `${flag}=`;
  const eqMatch = process.argv.find((arg) => arg.startsWith(eqPrefix));
  return eqMatch ? eqMatch.slice(eqPrefix.length) : null;
}

const targetTriple = parseArgValue('--target');
const targetArgs = targetTriple ? ` --target ${targetTriple}` : '';

console.log(`[Syndicate AI] Compilazione installer nativi v${APP_VERSION}...`);

if (process.platform === 'darwin') {
  execSync(`npx tauri build${targetArgs} --bundles app`, {
    cwd: PROJECT_DIR,
    stdio: 'inherit',
  });

  const targetBaseDir = targetTriple
    ? path.join(PROJECT_DIR, 'src-tauri', 'target', targetTriple, 'release', 'bundle')
    : path.join(PROJECT_DIR, 'src-tauri', 'target', 'release', 'bundle');
  const appBundle = path.join(targetBaseDir, 'macos', 'Syndicate AI.app');
  const dmgDir = path.join(targetBaseDir, 'dmg');
  const pkgDir = path.join(targetBaseDir, 'pkg');

  if (fs.existsSync(appBundle)) {
    const archSuffix = targetTriple
      ? targetTriple.startsWith('aarch64')
        ? 'aarch64'
        : targetTriple.startsWith('x86_64')
          ? 'x64'
          : targetTriple
      : process.arch === 'arm64'
        ? 'aarch64'
        : process.arch;

    // Ri-applica firma ad-hoc deep coerente quando non è presente un certificato Developer ID Apple
    if (!process.env.APPLE_SIGNING_IDENTITY) {
      execFileSync('codesign', ['--force', '--deep', '--sign', '-', appBundle], {
        stdio: 'inherit',
      });
    }

    fs.mkdirSync(dmgDir, { recursive: true });
    const dmgOut = path.join(dmgDir, `Syndicate.AI_${APP_VERSION}_${archSuffix}.dmg`);
    const dmgStage = path.join(targetBaseDir, '_dmg_stage');
    fs.rmSync(dmgStage, { recursive: true, force: true });
    fs.mkdirSync(dmgStage, { recursive: true });
    execFileSync('cp', ['-R', appBundle, path.join(dmgStage, 'Syndicate AI.app')], {
      stdio: 'inherit',
    });
    fs.symlinkSync('/Applications', path.join(dmgStage, 'Applications'));
    fs.rmSync(dmgOut, { force: true });
    execFileSync(
      'hdiutil',
      ['create', '-volname', 'Syndicate AI', '-srcfolder', dmgStage, '-ov', '-format', 'UDZO', dmgOut],
      { stdio: 'inherit' }
    );
    fs.rmSync(dmgStage, { recursive: true, force: true });
    console.log(`[Syndicate AI] Pacchetto .dmg creato: ${dmgOut}`);

    fs.mkdirSync(pkgDir, { recursive: true });
    const pkgOut = path.join(pkgDir, `Syndicate.AI_${APP_VERSION}_${archSuffix}.pkg`);

    execFileSync(
      'pkgbuild',
      [
        '--component',
        appBundle,
        '--install-location',
        '/Applications',
        '--identifier',
        'com.syndai.app',
        '--version',
        APP_VERSION,
        pkgOut,
      ],
      { stdio: 'inherit' }
    );
    console.log(`[Syndicate AI] Pacchetto .pkg creato: ${pkgOut}`);
  }
} else if (process.platform === 'win32') {
  execSync(`npx tauri build${targetArgs} --bundles nsis,msi`, {
    cwd: PROJECT_DIR,
    stdio: 'inherit',
  });
} else if (process.platform === 'linux') {
  execSync(`npx tauri build${targetArgs} --bundles deb,rpm,appimage`, {
    cwd: PROJECT_DIR,
    stdio: 'inherit',
  });
} else {
  execSync(`npx tauri build${targetArgs}`, {
    cwd: PROJECT_DIR,
    stdio: 'inherit',
  });
}

const bundleRoot = targetTriple
  ? path.join(PROJECT_DIR, 'src-tauri', 'target', targetTriple, 'release', 'bundle')
  : path.join(PROJECT_DIR, 'src-tauri', 'target', 'release', 'bundle');

if (fs.existsSync(bundleRoot)) {
  console.log('\n[Syndicate AI] Installer generati:');
  for (const sub of fs.readdirSync(bundleRoot)) {
    const subDir = path.join(bundleRoot, sub);
    if (!fs.statSync(subDir).isDirectory()) continue;
    for (const file of fs.readdirSync(subDir)) {
      const fullPath = path.join(subDir, file);
      const stat = fs.statSync(fullPath);
      const sizeMb = (stat.size / (1024 * 1024)).toFixed(2);
      console.log(`  - ${sub}/${file} (${sizeMb} MiB)`);
    }
  }
}

