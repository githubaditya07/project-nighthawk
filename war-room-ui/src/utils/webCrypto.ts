// True Browser-Side Zero-Knowledge Encryption (Web Crypto API: PBKDF2 + AES-256-GCM)
// Format: [16-byte random salt][12-byte random IV][AES-256-GCM ciphertext + auth tag]

const PBKDF2_ITERATIONS = 100_000;

async function deriveAesKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await window.crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return window.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt.buffer as ArrayBuffer,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptFileClientSide(
  plainBytes: ArrayBuffer,
  passphrase: string
): Promise<Uint8Array> {
  const salt = window.crypto.getRandomValues(new Uint8Array(16));
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt);

  const cipherBuf = await window.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer },
    key,
    plainBytes
  );

  const cipherBytes = new Uint8Array(cipherBuf);
  const packed = new Uint8Array(16 + 12 + cipherBytes.length);
  packed.set(salt, 0);
  packed.set(iv, 16);
  packed.set(cipherBytes, 28);
  return packed;
}

export async function decryptFileClientSide(
  packedBytes: ArrayBuffer,
  passphrase: string
): Promise<Uint8Array> {
  const view = new Uint8Array(packedBytes);
  if (view.length < 29) {
    throw new Error('Encrypted payload too short');
  }
  const salt = view.slice(0, 16);
  const iv = view.slice(16, 28);
  const cipher = view.slice(28);
  const key = await deriveAesKey(passphrase, salt);

  const plainBuf = await window.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv.buffer as ArrayBuffer },
    key,
    cipher.buffer as ArrayBuffer
  );
  return new Uint8Array(plainBuf);
}
