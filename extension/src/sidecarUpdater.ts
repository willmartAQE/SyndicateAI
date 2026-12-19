// Updater del sidecar `syndicate-core` (Fase 3, affondo 3.3).
//
// L'estensione rileva una nuova versione del binario da un **manifest JSON**
// configurabile (`syndicate.sidecarUpdateUrl`), la scarica, verifica lo `sha256`
// e **sostituisce il binario con swap atomico** (`rename`), indipendentemente
// dall'aggiornamento dell'estensione. È **disattivato** finché l'URL è vuoto.
//
// Modulo **puro Node** (nessuna dipendenza `vscode`): la rete e il download sono
// iniettabili, così la logica è testabile senza toccare la rete reale.
//
// Formato del manifest atteso:
// ```json
// {
//   "version": "0.0.2",
//   "assets": {
//     "darwin-arm64": { "url": "https://…/syndicate-core", "sha256": "…" },
//     "linux-x64":    { "url": "https://…/syndicate-core", "sha256": "…" }
//   }
// }
// ```
// Le chiavi di `assets` sono i **target** OS/arch di packaging (vedi
// `scripts/package-extension.mjs`): `darwin-{x64,arm64}`, `linux-{x64,arm64,armhf}`,
// `win32-{x64,arm64}`.

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import { URL } from 'node:url';

/** Asset di un target nel manifest: URL di download + sha256 atteso (hex). */
export interface SidecarAsset {
  url: string;
  sha256: string;
}

/** Manifest di aggiornamento del sidecar. */
export interface SidecarManifest {
  version: string;
  assets: Record<string, SidecarAsset>;
}

/** Motivo dell'esito di un controllo aggiornamenti. */
export type SidecarUpdateReason =
  | 'ok'
  | 'not-configured'
  | 'no-asset-for-platform'
  | 'up-to-date'
  | 'error';

/** Esito del controllo aggiornamenti del sidecar. */
export interface SidecarUpdateCheck {
  updateAvailable: boolean;
  remoteVersion: string | null;
  asset: SidecarAsset | null;
  reason: SidecarUpdateReason;
  error?: string;
}

// Mappa `{platform}-{arch}` → chiave target usata nel manifest (allineata a
// `TARGETS` di `scripts/package-extension.mjs`; `linux-arm` → `linux-armhf`).
const TARGET_KEYS: Record<string, string> = {
  'darwin-x64': 'darwin-x64',
  'darwin-arm64': 'darwin-arm64',
  'linux-x64': 'linux-x64',
  'linux-arm64': 'linux-arm64',
  'linux-arm': 'linux-armhf',
  'win32-x64': 'win32-x64',
  'win32-arm64': 'win32-arm64',
};

/** Risolve la chiave target (`darwin-arm64`, `linux-armhf`, …) per la piattaforma. */
export function resolveTargetKey(platform: string, arch: string): string | undefined {
  return TARGET_KEYS[`${platform}-${arch}`];
}

/** Normalizza un digest sha256 (trim + lowercase) per il confronto. */
export function normalizeSha256(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Parsa una versione semver minimale (`v1.2` → `[1,2,0]`); `undefined` se invalida. */
export function parseSemver(raw: string): [number, number, number] | undefined {
  const cleaned = raw.trim().replace(/^[vV]/, '');
  const core = cleaned.split(/[-+]/)[0]?.trim();
  if (!core) return undefined;
  const parts = core.split('.');
  const nums = [parts[0], parts[1] ?? '0', parts[2] ?? '0'].map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => Number.isNaN(n))) return undefined;
  return [nums[0], nums[1], nums[2]];
}

/** `true` se `remote` è una versione semver più nuova di `local`. */
export function isNewerSemver(remote: string, local: string): boolean {
  const r = parseSemver(remote);
  const l = parseSemver(local);
  if (!r || !l) return false;
  for (let i = 0; i < 3; i += 1) {
    if (r[i] > l[i]) return true;
    if (r[i] < l[i]) return false;
  }
  return false;
}

/** Valida e normalizza un manifest (stringa JSON o oggetto già parsato). */
export function parseManifest(raw: unknown): SidecarManifest {
  const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!obj || typeof obj !== 'object') {
    throw new Error('Manifest non valido: atteso un oggetto JSON.');
  }
  const record = obj as Record<string, unknown>;
  const version = record.version;
  if (typeof version !== 'string' || version.trim() === '') {
    throw new Error('Manifest non valido: campo "version" mancante.');
  }
  const assetsRaw = record.assets;
  if (!assetsRaw || typeof assetsRaw !== 'object') {
    throw new Error('Manifest non valido: campo "assets" mancante.');
  }
  const assets: Record<string, SidecarAsset> = {};
  for (const [key, value] of Object.entries(assetsRaw as Record<string, unknown>)) {
    const entry = value as Record<string, unknown> | null;
    const url = entry?.url;
    const sha256 = entry?.sha256;
    if (typeof url !== 'string' || url.trim() === '') {
      throw new Error(`Manifest non valido: asset "${key}" senza "url".`);
    }
    if (typeof sha256 !== 'string' || sha256.trim() === '') {
      throw new Error(`Manifest non valido: asset "${key}" senza "sha256".`);
    }
    assets[key] = { url: url.trim(), sha256: normalizeSha256(sha256) };
  }
  return { version: version.trim(), assets };
}

/** Seleziona l'asset per il target dato, se presente nel manifest. */
export function selectAsset(manifest: SidecarManifest, target: string): SidecarAsset | undefined {
  return manifest.assets[target];
}

/** Calcola lo sha256 (hex) di un file su disco. */
export function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Verifica se esiste un aggiornamento del sidecar. Non lancia: gli errori di rete
 * o di parsing sono riportati in `reason: 'error'` + `error`.
 */
export async function checkSidecarUpdate(opts: {
  manifestUrl: string;
  currentVersion: string;
  target: string;
  fetchText: (url: string) => Promise<string>;
}): Promise<SidecarUpdateCheck> {
  const manifestUrl = opts.manifestUrl.trim();
  if (manifestUrl === '') {
    return { updateAvailable: false, remoteVersion: null, asset: null, reason: 'not-configured' };
  }
  try {
    const text = await opts.fetchText(manifestUrl);
    const manifest = parseManifest(text);
    const asset = selectAsset(manifest, opts.target);
    if (!asset) {
      return {
        updateAvailable: false,
        remoteVersion: manifest.version,
        asset: null,
        reason: 'no-asset-for-platform',
      };
    }
    if (!isNewerSemver(manifest.version, opts.currentVersion)) {
      return {
        updateAvailable: false,
        remoteVersion: manifest.version,
        asset,
        reason: 'up-to-date',
      };
    }
    return { updateAvailable: true, remoteVersion: manifest.version, asset, reason: 'ok' };
  } catch (error) {
    return {
      updateAvailable: false,
      remoteVersion: null,
      asset: null,
      reason: 'error',
      error: (error as Error).message,
    };
  }
}

/**
 * Scarica l'asset, verifica lo sha256 e sostituisce il binario di destinazione con
 * uno **swap atomico** (`rename`). Il download avviene su un file temporaneo
 * `‹dest›.download`, così un fallimento lascia il binario corrente intatto.
 */
export async function applySidecarUpdate(opts: {
  asset: SidecarAsset;
  destPath: string;
  download: (url: string, destPath: string) => Promise<void>;
}): Promise<void> {
  const { asset, destPath } = opts;
  await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.download`;
  await fs.promises.rm(tmpPath, { force: true });
  try {
    await opts.download(asset.url, tmpPath);
    const actual = await sha256File(tmpPath);
    if (normalizeSha256(actual) !== normalizeSha256(asset.sha256)) {
      throw new Error(
        `sha256 non corrispondente: atteso ${normalizeSha256(asset.sha256)}, ottenuto ${normalizeSha256(actual)}.`
      );
    }
    if (process.platform !== 'win32') {
      await fs.promises.chmod(tmpPath, 0o755);
    } else {
      // Su Windows `rename` non sovrascrive un file esistente.
      await fs.promises.rm(destPath, { force: true });
    }
    await fs.promises.rename(tmpPath, destPath);
  } finally {
    await fs.promises.rm(tmpPath, { force: true });
  }
}

// --- Trasporto HTTP di default (iniettabile nei test) ---

function httpGet(url: string, redirects = 5): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const mod = parsed.protocol === 'http:' ? http : https;
    const req = mod.get(
      url,
      { headers: { 'User-Agent': 'SyndicateAI-Extension-Updater' } },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        if (status >= 300 && status < 400 && typeof location === 'string') {
          res.resume();
          if (redirects <= 0) {
            reject(new Error(`Troppi redirect per ${url}.`));
            return;
          }
          resolve(httpGet(new URL(location, url).toString(), redirects - 1));
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new Error(`Risposta HTTP ${status} per ${url}.`));
          return;
        }
        resolve(res);
      }
    );
    req.on('error', reject);
  });
}

/** Scarica il testo di un URL (segue i redirect), trasporto di default. */
export async function defaultFetchText(url: string): Promise<string> {
  const res = await httpGet(url);
  const chunks: Buffer[] = [];
  for await (const chunk of res) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Scarica un URL su file (segue i redirect), trasporto di default. */
export async function defaultDownload(url: string, destPath: string): Promise<void> {
  const res = await httpGet(url);
  await new Promise<void>((resolve, reject) => {
    const out = fs.createWriteStream(destPath);
    res.pipe(out);
    out.on('finish', () => resolve());
    out.on('error', reject);
    res.on('error', reject);
  });
}
