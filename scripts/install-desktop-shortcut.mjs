import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_DIR = path.resolve(__dirname, '..');
const DESKTOP_DIR = path.join(os.homedir(), 'Desktop');
const NODE_BIN = process.execPath;
const NODE_BIN_DIR = path.dirname(NODE_BIN);

// Se passato `--build`, compila prima il binario nativo release di Tauri
if (process.argv.includes('--build')) {
  console.log('[Synd AI] Compilazione bundle nativo in corso...');
  if (process.platform === 'darwin') {
    execSync('npx tauri build --bundles app', { cwd: PROJECT_DIR, stdio: 'inherit' });
  } else {
    execSync('npm run tauri:build', { cwd: PROJECT_DIR, stdio: 'inherit' });
  }
}

function installMacShortcut() {
  const appPath = path.join(DESKTOP_DIR, 'Synd AI.app');
  const contentsDir = path.join(appPath, 'Contents');
  const macosDir = path.join(contentsDir, 'MacOS');
  const resourcesDir = path.join(contentsDir, 'Resources');

  fs.mkdirSync(macosDir, { recursive: true });
  fs.mkdirSync(resourcesDir, { recursive: true });

  // Copia l'icona .icns nel bundle launcher sul Desktop
  const icnsSource = path.join(PROJECT_DIR, 'src-tauri', 'icons', 'icon.icns');
  const icnsDest = path.join(resourcesDir, 'icon.icns');
  if (fs.existsSync(icnsSource)) {
    fs.copyFileSync(icnsSource, icnsDest);
  } else {
    console.warn('[Synd AI] Attenzione: icon.icns non trovato in src-tauri/icons/');
  }

  // Info.plist valido per macOS Finder & LaunchServices
  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Synd AI</string>
  <key>CFBundleDisplayName</key>
  <string>Synd AI</string>
  <key>CFBundleIdentifier</key>
  <string>com.syndai.launcher</string>
  <key>CFBundleVersion</key>
  <string>0.1.0</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleExecutable</key>
  <string>synd-ai-launcher</string>
  <key>CFBundleIconFile</key>
  <string>icon</string>
  <key>LSMinimumSystemVersion</key>
  <string>10.15</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;
  fs.writeFileSync(path.join(contentsDir, 'Info.plist'), infoPlist, 'utf8');

  // Script eseguibile: avvia il server di coordinamento se la porta 3001 e' libera, poi lancia l'app
  const releaseBin = path.join(
    PROJECT_DIR,
    'src-tauri',
    'target',
    'release',
    'bundle',
    'macos',
    'Synd AI.app',
    'Contents',
    'MacOS',
    'synd-ai'
  );
  const directCargoBin = path.join(PROJECT_DIR, 'src-tauri', 'target', 'release', 'synd-ai');

  const launcherScript = `#!/bin/zsh
export PATH="${NODE_BIN_DIR}:/opt/homebrew/bin:/usr/local/bin:$HOME/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

PROJECT_DIR="${PROJECT_DIR}"
NODE_BIN="${NODE_BIN}"
RELEASE_BIN="${releaseBin}"
DIRECT_BIN="${directCargoBin}"

# Avvia il server di coordinamento in background se la porta 3001 non e' gia' attiva
if ! /usr/sbin/lsof -iTCP:3001 -sTCP:LISTEN -t >/dev/null 2>&1; then
  nohup "$NODE_BIN" "$PROJECT_DIR/server/index.js" >/tmp/synd-ai-server.log 2>&1 &
  sleep 0.6
fi

if [ -x "$RELEASE_BIN" ]; then
  exec "$RELEASE_BIN"
elif [ -x "$DIRECT_BIN" ]; then
  exec "$DIRECT_BIN"
else
  cd "$PROJECT_DIR" && exec npm run tauri:dev
fi
`;

  const launcherPath = path.join(macosDir, 'synd-ai-launcher');
  fs.writeFileSync(launcherPath, launcherScript, { mode: 0o755 });
  fs.chmodSync(launcherPath, 0o755);

  // Forza il refresh della cache icone di Finder per il bundle .app
  try {
    execFileSync('touch', [appPath]);
  } catch {
    // Ignora eventuali errori non bloccanti
  }

  console.log(`[Synd AI] Icona Desktop macOS creata: ${appPath}`);
}

function installLinuxShortcut() {
  const launcherPath = path.join(PROJECT_DIR, 'scripts', 'synd-ai-launch.sh');
  const releaseBin = path.join(PROJECT_DIR, 'src-tauri', 'target', 'release', 'synd-ai');

  const scriptBody = `#!/usr/bin/env bash
export PATH="${NODE_BIN_DIR}:$HOME/.cargo/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
PROJECT_DIR="${PROJECT_DIR}"
NODE_BIN="${NODE_BIN}"
RELEASE_BIN="${releaseBin}"

if ! ss -ltn 2>/dev/null | grep -q ':3001 '; then
  nohup "$NODE_BIN" "$PROJECT_DIR/server/index.js" >/tmp/synd-ai-server.log 2>&1 &
  sleep 0.6
fi

if [ -x "$RELEASE_BIN" ]; then
  exec "$RELEASE_BIN"
else
  cd "$PROJECT_DIR" && exec npm run tauri:dev
fi
`;
  fs.writeFileSync(launcherPath, scriptBody, { mode: 0o755 });
  fs.chmodSync(launcherPath, 0o755);

  const desktopFile = path.join(DESKTOP_DIR, 'synd-ai.desktop');
  const iconPath = path.join(PROJECT_DIR, 'public', 'logo.png');
  const desktopEntry = `[Desktop Entry]
Version=1.0
Type=Application
Name=Synd AI
Comment=Decentralized Vibe Coding
Exec="${launcherPath}"
Icon=${iconPath}
Terminal=false
Categories=Development;Utility;
`;
  fs.writeFileSync(desktopFile, desktopEntry, { mode: 0o755 });
  fs.chmodSync(desktopFile, 0o755);
  console.log(`[Synd AI] Icona Desktop Linux creata: ${desktopFile}`);
}

function installWindowsShortcut() {
  const batPath = path.join(PROJECT_DIR, 'scripts', 'synd-ai-launch.bat');
  const releaseExe = path.join(PROJECT_DIR, 'src-tauri', 'target', 'release', 'synd-ai.exe');
  const batBody = `@echo off
setlocal
start "" /b "${NODE_BIN}" "${path.join(PROJECT_DIR, 'server', 'index.js')}"
timeout /t 1 /nobreak >nul
if exist "${releaseExe}" (
  start "" "${releaseExe}"
) else (
  cd /d "${PROJECT_DIR}"
  npm run tauri:dev
)
`;
  fs.writeFileSync(batPath, batBody, 'utf8');

  const lnkPath = path.join(DESKTOP_DIR, 'Synd AI.lnk');
  const icoPath = path.join(PROJECT_DIR, 'src-tauri', 'icons', 'icon.ico');
  const psCommand = `$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut('${lnkPath}'); $s.TargetPath = '${batPath}'; $s.WorkingDirectory = '${PROJECT_DIR}'; $s.IconLocation = '${icoPath}'; $s.Save()`;
  execFileSync('powershell', ['-NoProfile', '-Command', psCommand], { stdio: 'inherit' });
  console.log(`[Synd AI] Collegamento Desktop Windows creato: ${lnkPath}`);
}

if (!fs.existsSync(DESKTOP_DIR)) {
  console.error(`[Synd AI] Cartella Desktop non trovata: ${DESKTOP_DIR}`);
  process.exit(1);
}

if (process.platform === 'darwin') {
  installMacShortcut();
} else if (process.platform === 'linux') {
  installLinuxShortcut();
} else if (process.platform === 'win32') {
  installWindowsShortcut();
} else {
  console.error(`[Synd AI] Piattaforma non supportata per lo shortcut: ${process.platform}`);
  process.exit(1);
}

