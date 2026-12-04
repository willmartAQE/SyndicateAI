import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_DIR = path.resolve(__dirname, '..');
const HOME_DIR = os.homedir();
const HELPER_DIR = path.join(HOME_DIR, '.synd-ai');
const NODE_BIN_DIR = path.dirname(process.execPath);
const IS_OPTIONAL = process.argv.includes('--optional');
const APP_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_DIR, 'package.json'), 'utf8'));
    return String(pkg.version || '0.1.0').trim() || '0.1.0';
  } catch {
    return '0.1.0';
  }
})();

// Se passato `--build`, compila prima il binario nativo release di Tauri
if (process.argv.includes('--build')) {
  console.log('[Syndicate AI] Compilazione bundle nativo in corso...');
  if (process.platform === 'darwin') {
    execSync('npx tauri build --bundles app', { cwd: PROJECT_DIR, stdio: 'inherit' });
  } else if (process.platform === 'linux' || process.platform === 'win32') {
    execSync('npx tauri build --no-bundle', { cwd: PROJECT_DIR, stdio: 'inherit' });
  } else {
    execSync('npm run tauri:build', { cwd: PROJECT_DIR, stdio: 'inherit' });
  }
}

/**
 * Risolve in modo affidabile la cartella Desktop dell'utente su macOS, Linux (XDG) e Windows (incluso OneDrive).
 */
function resolveDesktopDir() {
  if (process.platform === 'linux') {
    try {
      const xdg = execFileSync('xdg-user-dir', ['DESKTOP'], { encoding: 'utf8' }).trim();
      if (xdg && fs.existsSync(xdg)) return xdg;
    } catch {
      // Fallback standard ~/Desktop
    }
  } else if (process.platform === 'win32') {
    try {
      const winDesktop = execFileSync(
        'powershell',
        ['-NoProfile', '-Command', "[Environment]::GetFolderPath('Desktop')"],
        { encoding: 'utf8' }
      ).trim();
      if (winDesktop && fs.existsSync(winDesktop)) return winDesktop;
    } catch {
      // Fallback standard ~/Desktop
    }
  }
  return path.join(HOME_DIR, 'Desktop');
}

function installMacShortcut(desktopDir) {
  const appPath = path.join(desktopDir, 'Syndicate AI.app');
  const contentsDir = path.join(appPath, 'Contents');
  const macosDir = path.join(contentsDir, 'MacOS');
  const resourcesDir = path.join(contentsDir, 'Resources');

  fs.mkdirSync(macosDir, { recursive: true });
  fs.mkdirSync(resourcesDir, { recursive: true });

  const icnsSource = path.join(PROJECT_DIR, 'src-tauri', 'icons', 'icon.icns');
  const icnsDest = path.join(resourcesDir, 'icon.icns');
  if (fs.existsSync(icnsSource)) {
    fs.copyFileSync(icnsSource, icnsDest);
  }

  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Syndicate AI</string>
  <key>CFBundleDisplayName</key>
  <string>Syndicate AI</string>
  <key>CFBundleIdentifier</key>
  <string>com.syndai.launcher</string>
  <key>CFBundleVersion</key>
  <string>${APP_VERSION}</string>
  <key>CFBundleShortVersionString</key>
  <string>${APP_VERSION}</string>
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
  <key>NSMicrophoneUsageDescription</key>
  <string>Syndicate AI usa il microfono in locale per trascrivere i tuoi prompt vocali con Whisper offline. Nessun audio viene inviato a server esterni.</string>
</dict>
</plist>
`;
  fs.writeFileSync(path.join(contentsDir, 'Info.plist'), infoPlist, 'utf8');

  const releaseBin = path.join(
    PROJECT_DIR,
    'src-tauri',
    'target',
    'release',
    'bundle',
    'macos',
    'Syndicate AI.app',
    'Contents',
    'MacOS',
    'synd-ai'
  );
  const directCargoBin = path.join(PROJECT_DIR, 'src-tauri', 'target', 'release', 'synd-ai');

  const launcherScript = `#!/bin/zsh
export PATH="${NODE_BIN_DIR}:/opt/homebrew/bin:/usr/local/bin:$HOME/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
export SYNDICATE_PROJECT_DIR="${PROJECT_DIR}"
export SYNDICATE_NODE_DIR="${NODE_BIN_DIR}"

PROJECT_DIR="${PROJECT_DIR}"
RELEASE_BIN="${releaseBin}"
DIRECT_BIN="${directCargoBin}"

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

  try {
    execFileSync('touch', [appPath]);
  } catch {
    // Ignora errori non bloccanti
  }

  console.log(`[Syndicate AI] Icona Desktop macOS creata: ${appPath}`);
}

function installLinuxShortcut(desktopDir) {
  fs.mkdirSync(HELPER_DIR, { recursive: true });
  const launcherPath = path.join(HELPER_DIR, 'synd-ai-launch.sh');
  const releaseBin = path.join(PROJECT_DIR, 'src-tauri', 'target', 'release', 'synd-ai');

  // Salva il launcher in ~/.synd-ai per non sporcare il repository git locale
  const scriptBody = `#!/usr/bin/env bash
export PATH="${NODE_BIN_DIR}:$HOME/.local/bin:$HOME/.cargo/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
export WEBKIT_DISABLE_DMABUF_RENDERER="\${WEBKIT_DISABLE_DMABUF_RENDERER:-1}"
export SYNDICATE_PROJECT_DIR="${PROJECT_DIR}"
export SYNDICATE_NODE_DIR="${NODE_BIN_DIR}"
PROJECT_DIR="${PROJECT_DIR}"
RELEASE_BIN="${releaseBin}"

if [ ! -t 1 ]; then
  exec >>/tmp/syndicate-ai-launch.log 2>&1
fi

cd "$PROJECT_DIR" || exit 1
if [ -x "$RELEASE_BIN" ]; then
  exec "$RELEASE_BIN"
else
  exec npm run tauri:dev
fi
`;
  fs.writeFileSync(launcherPath, scriptBody, { mode: 0o755 });
  fs.chmodSync(launcherPath, 0o755);

  const iconPath = path.join(PROJECT_DIR, 'public', 'logo.png');
  const desktopEntry = `[Desktop Entry]
Version=1.0
Type=Application
Name=Syndicate AI
GenericName=Decentralized AI Coding Assistant
Comment=SYND: The Alliance They Can't Control
Exec="${launcherPath}"
Path=${PROJECT_DIR}
Icon=${iconPath}
Terminal=false
StartupNotify=true
Categories=Development;IDE;Utility;
`;

  // Installa sia sul Desktop sia nel menu applicazioni (~/.local/share/applications)
  const desktopFile = path.join(desktopDir, 'synd-ai.desktop');
  fs.writeFileSync(desktopFile, desktopEntry, { mode: 0o755 });
  fs.chmodSync(desktopFile, 0o755);

  // Marca come trusted su GNOME/Ubuntu se `gio` e' disponibile
  try {
    execFileSync('gio', ['set', desktopFile, 'metadata::trusted', 'true'], { stdio: 'ignore' });
  } catch {
    // Non bloccante su altri Desktop Environment (KDE, XFCE, ecc.)
  }

  const appsDir = path.join(HOME_DIR, '.local', 'share', 'applications');
  fs.mkdirSync(appsDir, { recursive: true });
  const appMenuFile = path.join(appsDir, 'synd-ai.desktop');
  fs.writeFileSync(appMenuFile, desktopEntry, { mode: 0o755 });
  fs.chmodSync(appMenuFile, 0o755);

  console.log(`[Syndicate AI] Icona Desktop Linux creata: ${desktopFile}`);
  console.log(`[Syndicate AI] Voce menu applicazioni Linux creata: ${appMenuFile}`);
}

function installWindowsShortcut(desktopDir) {
  fs.mkdirSync(HELPER_DIR, { recursive: true });
  const psLauncherPath = path.join(HELPER_DIR, 'synd-ai-launch.ps1');
  const vbsLauncherPath = path.join(HELPER_DIR, 'synd-ai-launch.vbs');
  const releaseExe = path.join(PROJECT_DIR, 'src-tauri', 'target', 'release', 'synd-ai.exe');

  const psScript = `$ErrorActionPreference = 'SilentlyContinue'
$env:SYNDICATE_PROJECT_DIR = '${PROJECT_DIR.replace(/'/g, "''")}'
$env:SYNDICATE_NODE_DIR = '${NODE_BIN_DIR.replace(/'/g, "''")}'
if (Test-Path '${releaseExe.replace(/'/g, "''")}') {
  Start-Process -FilePath '${releaseExe.replace(/'/g, "''")}'
} else {
  Set-Location '${PROJECT_DIR.replace(/'/g, "''")}'
  Start-Process -FilePath 'cmd.exe' -ArgumentList '/c npm run tauri:dev' -WindowStyle Hidden
}
`;
  fs.writeFileSync(psLauncherPath, psScript, 'utf8');

  // Wrapper VBS per evitare flash della finestra PowerShell al doppio clic
  const vbsScript = `Set shell = CreateObject("WScript.Shell")
shell.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""${psLauncherPath}""", 0, False
`;
  fs.writeFileSync(vbsLauncherPath, vbsScript, 'utf8');

  const icoPath = path.join(PROJECT_DIR, 'src-tauri', 'icons', 'icon.ico');
  const targets = [path.join(desktopDir, 'Syndicate AI.lnk')];

  if (process.env.APPDATA) {
    const startMenuDir = path.join(
      process.env.APPDATA,
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs'
    );
    if (fs.existsSync(startMenuDir)) {
      targets.push(path.join(startMenuDir, 'Syndicate AI.lnk'));
    }
  }

  for (const lnkPath of targets) {
    const psShortcut = `$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut('${lnkPath.replace(/'/g, "''")}'); $s.TargetPath = 'wscript.exe'; $s.Arguments = '"${vbsLauncherPath.replace(/'/g, "''")}"'; $s.WorkingDirectory = '${PROJECT_DIR.replace(/'/g, "''")}'; $s.IconLocation = '${icoPath.replace(/'/g, "''")}'; $s.Description = 'Syndicate AI — Decentralized Vibe Coding'; $s.Save()`;
    execFileSync('powershell', ['-NoProfile', '-Command', psShortcut], { stdio: 'inherit' });
    console.log(`[Syndicate AI] Collegamento Windows creato: ${lnkPath}`);
  }
}

const desktopDir = resolveDesktopDir();
if (!fs.existsSync(desktopDir)) {
  if (IS_OPTIONAL) {
    console.warn(`[Syndicate AI] Cartella Desktop non trovata (${desktopDir}): shortcut saltato.`);
    process.exit(0);
  }
  console.error(`[Syndicate AI] Cartella Desktop non trovata: ${desktopDir}`);
  process.exit(1);
}

if (process.platform === 'darwin') {
  installMacShortcut(desktopDir);
} else if (process.platform === 'linux') {
  installLinuxShortcut(desktopDir);
} else if (process.platform === 'win32') {
  installWindowsShortcut(desktopDir);
} else {
  console.error(`[Syndicate AI] Piattaforma non supportata per lo shortcut: ${process.platform}`);
  process.exit(IS_OPTIONAL ? 0 : 1);
}
