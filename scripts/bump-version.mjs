import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function readRootVersion() {
  const pkgPath = path.join(ROOT_DIR, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  return String(pkg.version || '').trim();
}

function computeNextVersion(current, spec) {
  const match = current.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) {
    throw new Error(`Versione corrente non valida in package.json: "${current}"`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);

  const mode = (spec || 'patch').trim();
  if (mode === 'patch') return `${major}.${minor}.${patch + 1}`;
  if (mode === 'minor') return `${major}.${minor + 1}.0`;
  if (mode === 'major') return `${major + 1}.0.0`;
  if (/^\d+\.\d+\.\d+$/.test(mode)) return mode;

  throw new Error(
    `Argomento non valido: "${mode}". Usa patch, minor, major oppure una versione X.Y.Z.`
  );
}

function formatLocalIsoDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function updateJsonVersion(relPath, nextVersion, extraFields) {
  const absPath = path.join(ROOT_DIR, relPath);
  const data = JSON.parse(fs.readFileSync(absPath, 'utf8'));
  data.version = nextVersion;
  if (extraFields) {
    Object.assign(data, extraFields);
  }
  fs.writeFileSync(absPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function updateCargoTomlVersion(relPath, nextVersion) {
  const absPath = path.join(ROOT_DIR, relPath);
  const raw = fs.readFileSync(absPath, 'utf8');
  const updated = raw.replace(
    /(\[package\][\s\S]*?^version\s*=\s*")\d+\.\d+\.\d+(")/m,
    `$1${nextVersion}$2`
  );
  if (updated === raw && !raw.includes(`version = "${nextVersion}"`)) {
    throw new Error(`Campo [package] version non trovato in ${relPath}`);
  }
  fs.writeFileSync(absPath, updated, 'utf8');
}

function updateDocsIndexVersion(relPath, nextVersion) {
  const absPath = path.join(ROOT_DIR, relPath);
  const raw = fs.readFileSync(absPath, 'utf8');
  const updated = raw
    .replace(
      /("softwareVersion":\s*")\d+\.\d+\.\d+(")/g,
      `$1${nextVersion}$2`
    )
    .replace(
      /(Syndicate AI v)\d+\.\d+\.\d+( · Live Desktop Preview)/g,
      `$1${nextVersion}$2`
    )
    .replace(
      /(Release v)\d+\.\d+\.\d+/g,
      `$1${nextVersion}`
    );
  fs.writeFileSync(absPath, updated, 'utf8');
}

function updateReadmeVersion(relPath, nextVersion) {
  const absPath = path.join(ROOT_DIR, relPath);
  if (!fs.existsSync(absPath)) return;
  const raw = fs.readFileSync(absPath, 'utf8');
  const updated = raw
    .replace(
      /(Latest official release:[^\n]*\(current version \*\*`v)\d+\.\d+\.\d+(`\*\*\))/g,
      `$1${nextVersion}$2`
    )
    .replace(
      /(### Known gaps \(honest, current as of v)\d+\.\d+\.\d+(\))/g,
      `$1${nextVersion}$2`
    );
  fs.writeFileSync(absPath, updated, 'utf8');
}

function updateSocialPreviewVersion(relPath, nextVersion) {
  const absPath = path.join(ROOT_DIR, relPath);
  const raw = fs.readFileSync(absPath, 'utf8');
  const updated = raw.replace(
    /(<span class="version-badge">v)\d+\.\d+\.\d+(<\/span>)/g,
    `$1${nextVersion}$2`
  );
  fs.writeFileSync(absPath, updated, 'utf8');
}

function updateNpmCliReadmeVersion(relPath, nextVersion) {
  const absPath = path.join(ROOT_DIR, relPath);
  if (!fs.existsSync(absPath)) return;
  const raw = fs.readFileSync(absPath, 'utf8');
  const digits = nextVersion.replace(/\./g, '');
  const updated = raw
    .replace(/(\*\*Syndicate AI\*\* \(`v)\d+\.\d+\.\d+(`\))/g, `$1${nextVersion}$2`)
    .replace(/(## Key Features \(`v)\d+\.\d+\.\d+(`\))/g, `$1${nextVersion}$2`)
    .replace(/(\[Key Features \(`v)\d+\.\d+\.\d+(`\)\]\(#key-features-v)\d+(\))/g, `$1${nextVersion}$2${digits}$3`);
  fs.writeFileSync(absPath, updated, 'utf8');
}

const currentVersion = readRootVersion();
const nextVersion = computeNextVersion(currentVersion, process.argv[2]);

const releaseDate = formatLocalIsoDate();
updateJsonVersion('package.json', nextVersion, { releaseDate });
updateJsonVersion('server/package.json', nextVersion);
if (fs.existsSync(path.join(ROOT_DIR, 'npm-cli', 'package.json'))) {
  updateJsonVersion('npm-cli/package.json', nextVersion);
}
updateJsonVersion('src-tauri/tauri.conf.json', nextVersion);
updateCargoTomlVersion('src-tauri/Cargo.toml', nextVersion);
if (fs.existsSync(path.join(ROOT_DIR, 'core', 'Cargo.toml'))) {
  updateCargoTomlVersion('core/Cargo.toml', nextVersion);
}
if (fs.existsSync(path.join(ROOT_DIR, 'extension', 'package.json'))) {
  updateJsonVersion('extension/package.json', nextVersion);
}
updateDocsIndexVersion('docs/index.html', nextVersion);
updateSocialPreviewVersion('docs/social-preview-template.html', nextVersion);
updateReadmeVersion('README.md', nextVersion);
updateNpmCliReadmeVersion('npm-cli/README.md', nextVersion);

console.log(`[Syndicate AI] Versione aggiornata: ${currentVersion} -> ${nextVersion}`);
console.log(
  '[Syndicate AI] File aggiornati: package.json, server/package.json, npm-cli/package.json, src-tauri/tauri.conf.json, src-tauri/Cargo.toml, README.md, docs/index.html, docs/social-preview-template.html'
);

