const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const bytesA = textEncoder.encode(a);
  const bytesB = textEncoder.encode(b);
  if (bytesA.length !== bytesB.length) {
    let dummy = 1;
    for (let i = 0; i < bytesA.length; i += 1) {
      dummy |= bytesA[i] ^ bytesA[i];
    }
    return dummy === 0;
  }
  return timingSafeEqual(bytesA, bytesB);
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  return base64ToBytes(padded);
}

export function generateSecureStateToken(byteLength = 32): string {
  const random = new Uint8Array(byteLength);
  crypto.getRandomValues(random);
  return bytesToBase64Url(random);
}

export async function sha256Hex(rawBody: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', rawBody);
  return bytesToHex(new Uint8Array(digest));
}

export async function computeHmacSha256Bytes(rawBody: Uint8Array, secret: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, rawBody);
  return new Uint8Array(signature);
}

export async function computeHmacSha256Hex(rawBody: Uint8Array, secret: string): Promise<string> {
  const bytes = await computeHmacSha256Bytes(rawBody, secret);
  return bytesToHex(bytes);
}

export async function verifyMetaWebhookSignature(
  rawBody: Uint8Array,
  signatureHeader: string | null,
  appSecret: string
): Promise<boolean> {
  if (!signatureHeader || !appSecret) {
    return false;
  }
  const prefix = 'sha256=';
  if (!signatureHeader.startsWith(prefix)) {
    return false;
  }
  const providedHex = signatureHeader.slice(prefix.length).trim();
  const providedBytes = hexToBytes(providedHex);
  if (!providedBytes || providedBytes.length !== 32) {
    return false;
  }
  const expectedBytes = await computeHmacSha256Bytes(rawBody, appSecret);
  return timingSafeEqual(expectedBytes, providedBytes);
}

export async function verifyMetaSignedRequest(
  signedRequest: string,
  appSecret: string
): Promise<Record<string, unknown> | null> {
  const parts = signedRequest.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const [encodedSig, encodedPayload] = parts;
  if (!encodedSig || !encodedPayload) {
    return null;
  }
  const providedSig = base64UrlToBytes(encodedSig);
  const expectedSig = await computeHmacSha256Bytes(textEncoder.encode(encodedPayload), appSecret);
  if (!timingSafeEqual(expectedSig, providedSig)) {
    return null;
  }
  const payloadBytes = base64UrlToBytes(encodedPayload);
  const parsed = JSON.parse(textDecoder.decode(payloadBytes)) as Record<string, unknown>;
  return parsed;
}

async function deriveAesKey(masterKey: string): Promise<CryptoKey> {
  const rawMaterial = await crypto.subtle.digest('SHA-256', textEncoder.encode(masterKey));
  return crypto.subtle.importKey('raw', rawMaterial, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(
  plaintext: string,
  masterKey: string
): Promise<{ ciphertext: string; iv: string }> {
  if (!masterKey || masterKey.length < 16) {
    throw new Error('TOKEN_ENCRYPTION_KEY must be configured with at least 16 characters');
  }
  const key = await deriveAesKey(masterKey);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    textEncoder.encode(plaintext)
  );
  return {
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
    iv: bytesToBase64(iv),
  };
}

export async function decryptSecret(
  ciphertext: string,
  iv: string,
  masterKey: string
): Promise<string> {
  const key = await deriveAesKey(masterKey);
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(iv) },
    key,
    base64ToBytes(ciphertext)
  );
  return textDecoder.decode(new Uint8Array(decrypted));
}
