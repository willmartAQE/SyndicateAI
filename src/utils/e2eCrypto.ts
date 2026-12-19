// Crittografia End-to-End (ECDH P-256 + HKDF-SHA256 + AES-256-GCM) via WebCrypto nativo.
// Il server di coordinamento instrada esclusivamente ciphertext opachi e non vede mai prompt o codice.

import { getWebCrypto, hasWebCrypto } from './runtimeEnv';

export interface EncryptedEnvelope {
  iv: string;
  ciphertext: string;
}

export interface E2eKeyPair {
  publicKeyB64: string;
  privateKey: CryptoKey;
}

const E2E_SALT_PREFIX = 'synd-e2e-v1:';
const E2E_HKDF_INFO = 'aes-256-gcm';

let cachedWorkerKeyPairPromise: Promise<E2eKeyPair | null> | null = null;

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

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
}

/** WebCrypto obbligatorio: i chiamanti verificano prima `isE2eCryptoAvailable()`. */
function requireWebCrypto(): Crypto {
  const webCrypto = getWebCrypto();
  if (!webCrypto) {
    throw new Error('WebCrypto non disponibile');
  }
  return webCrypto;
}

export function isE2eCryptoAvailable(): boolean {
  return hasWebCrypto();
}

export async function generateEphemeralE2eKeyPair(): Promise<E2eKeyPair> {
  const subtle = requireWebCrypto().subtle;
  const keyPair = await subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const spki = await subtle.exportKey('spki', keyPair.publicKey);
  return {
    publicKeyB64: bytesToBase64(new Uint8Array(spki)),
    privateKey: keyPair.privateKey,
  };
}

export async function getOrCreateWorkerE2eKeyPair(): Promise<E2eKeyPair | null> {
  if (!isE2eCryptoAvailable()) {
    return null;
  }
  if (cachedWorkerKeyPairPromise) {
    return cachedWorkerKeyPairPromise;
  }
  cachedWorkerKeyPairPromise = generateEphemeralE2eKeyPair().catch(() => null);
  return cachedWorkerKeyPairPromise;
}

export async function deriveJobAesKey(
  privateKey: CryptoKey,
  peerPublicKeyB64: string,
  jobId: string
): Promise<CryptoKey> {
  const subtle = requireWebCrypto().subtle;
  const peerSpki = base64ToBytes(peerPublicKeyB64);
  const peerPublicKey = await subtle.importKey(
    'spki',
    toArrayBuffer(peerSpki),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const sharedBits = await subtle.deriveBits(
    { name: 'ECDH', public: peerPublicKey },
    privateKey,
    256
  );

  const hkdfKey = await subtle.importKey('raw', sharedBits, 'HKDF', false, [
    'deriveKey',
  ]);

  const encoder = new TextEncoder();
  return subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(encoder.encode(`${E2E_SALT_PREFIX}${jobId}`)),
      info: toArrayBuffer(encoder.encode(E2E_HKDF_INFO)),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptJsonPayload<T>(
  aesKey: CryptoKey,
  jobId: string,
  data: T
): Promise<EncryptedEnvelope> {
  const subtle = requireWebCrypto().subtle;
  const encoder = new TextEncoder();
  const iv = requireWebCrypto().getRandomValues(new Uint8Array(12));
  const plaintext = encoder.encode(JSON.stringify(data));
  const aad = encoder.encode(jobId);

  const encrypted = await subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    aesKey,
    toArrayBuffer(plaintext)
  );

  return {
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
  };
}

export async function decryptJsonPayload<T>(
  aesKey: CryptoKey,
  jobId: string,
  envelope: EncryptedEnvelope
): Promise<T> {
  const subtle = requireWebCrypto().subtle;
  const encoder = new TextEncoder();
  const iv = base64ToBytes(envelope.iv);
  const ciphertext = base64ToBytes(envelope.ciphertext);
  const aad = encoder.encode(jobId);

  const decrypted = await subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    aesKey,
    toArrayBuffer(ciphertext)
  );

  const json = new TextDecoder().decode(decrypted);
  return JSON.parse(json) as T;
}

