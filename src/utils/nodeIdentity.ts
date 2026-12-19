// Gestione identità crittografica anonima ECDSA P-256 lato client (zero dati personali).
// La chiave privata resta esclusivamente nello storage locale del dispositivo
// (`localStorage` nella webview, `globalState` iniettato nell'extension host).

import { getWebCrypto, getKeyValueStore } from './runtimeEnv';

const PUB_KEY_STORAGE = 'synd_ai_identity_pub';
const PRIV_KEY_STORAGE = 'synd_ai_identity_priv';

export interface SignedRegisterAuth {
  publicKey: string;
  authTimestamp: number;
  signature: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

let cachedIdentityPromise: Promise<{ publicKey: string; privateKey: CryptoKey } | null> | null =
  null;

/**
 * Carica o genera una coppia di chiavi ECDSA P-256 anonima via WebCrypto.
 * Ritorna `null` se WebCrypto non e' disponibile (es. contesto HTTP non sicuro diverso da localhost).
 */
export async function getOrCreateNodeIdentity(): Promise<{
  publicKey: string;
  privateKey: CryptoKey;
} | null> {
  const webCrypto = getWebCrypto();
  if (!webCrypto) {
    return null;
  }

  if (cachedIdentityPromise) {
    return cachedIdentityPromise;
  }

  cachedIdentityPromise = (async () => {
    try {
      const savedPub = getKeyValueStore().getItem(PUB_KEY_STORAGE);
      const savedPriv = getKeyValueStore().getItem(PRIV_KEY_STORAGE);

      if (savedPub && savedPriv) {
        const privBytes = base64ToBytes(savedPriv);
        const privateKey = await webCrypto.subtle.importKey(
          'pkcs8',
          privBytes.buffer as ArrayBuffer,
          { name: 'ECDSA', namedCurve: 'P-256' },
          false,
          ['sign']
        );
        return { publicKey: savedPub, privateKey };
      }

      const keyPair = await webCrypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify']
      );

      const spki = await webCrypto.subtle.exportKey('spki', keyPair.publicKey);
      const pkcs8 = await webCrypto.subtle.exportKey('pkcs8', keyPair.privateKey);
      const publicKeyB64 = bytesToBase64(new Uint8Array(spki));
      const privateKeyB64 = bytesToBase64(new Uint8Array(pkcs8));

      getKeyValueStore().setItem(PUB_KEY_STORAGE, publicKeyB64);
      getKeyValueStore().setItem(PRIV_KEY_STORAGE, privateKeyB64);

      return { publicKey: publicKeyB64, privateKey: keyPair.privateKey };
    } catch {
      return null;
    }
  })();

  return cachedIdentityPromise;
}

/**
 * Firma il payload `register:<nodeId|new>:<timestamp>` con ECDSA P-256 / SHA-256.
 */
export async function signRegisterRequest(
  nodeId: string | null
): Promise<SignedRegisterAuth | null> {
  const identity = await getOrCreateNodeIdentity();
  const webCrypto = getWebCrypto();
  if (!identity || !webCrypto) return null;

  try {
    const authTimestamp = Date.now();
    const message = `register:${nodeId && nodeId.trim() ? nodeId.trim() : 'new'}:${authTimestamp}`;
    const encoded = new TextEncoder().encode(message);

    const sigBuffer = await webCrypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      identity.privateKey,
      encoded
    );

    return {
      publicKey: identity.publicKey,
      authTimestamp,
      signature: bytesToBase64(new Uint8Array(sigBuffer)),
    };
  } catch {
    return null;
  }
}

