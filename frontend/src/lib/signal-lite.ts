import type { WsClient } from './ws';

type BundleResult = {
  found: boolean;
  bundle?: {
    userId: string;
    deviceId: string;
    userCode: string;
    identityKey: string;
    signedPreKey: { keyId: number; publicKey: string; signature: string };
    oneTimePreKey?: { keyId: number; publicKey: string } | null;
  };
};

type LocalIdentity = {
  identityKey: string;
  signedPreKey: { keyId: number; publicKey: string; signature: string };
  oneTimePreKeys: Array<{ keyId: number; publicKey: string }>;
};

const localIdentityKey = 'signal.local.identity';
const sessionsStorageKey = 'signal.local.sessions';

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(value: string): Uint8Array {
  const text = atob(value);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    bytes[i] = text.charCodeAt(i);
  }
  return bytes;
}

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(out).set(bytes);
  return out;
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

function loadOrCreateIdentity(): LocalIdentity {
  const existing = localStorage.getItem(localIdentityKey);
  if (existing) {
    return JSON.parse(existing) as LocalIdentity;
  }

  const identity: LocalIdentity = {
    identityKey: toBase64(randomBytes(32)),
    signedPreKey: {
      keyId: 1,
      publicKey: toBase64(randomBytes(32)),
      signature: toBase64(randomBytes(64))
    },
    oneTimePreKeys: Array.from({ length: 30 }).map((_, index) => ({
      keyId: index + 1,
      publicKey: toBase64(randomBytes(32))
    }))
  };

  localStorage.setItem(localIdentityKey, JSON.stringify(identity));
  return identity;
}

function loadSessions(): Record<string, string> {
  const raw = localStorage.getItem(sessionsStorageKey);
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, string>;
}

function persistSessions(sessions: Record<string, string>): void {
  localStorage.setItem(sessionsStorageKey, JSON.stringify(sessions));
}

async function importAesKey(base64: string): Promise<CryptoKey> {
  const raw = bytesToArrayBuffer(fromBase64(base64));
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function publishPreKeys(ws: WsClient): Promise<void> {
  const identity = loadOrCreateIdentity();
  ws.send('signal:prekey_bundle:publish', identity, crypto.randomUUID());
}

export async function ensureSessionWithUser(
  ws: WsClient,
  senderUserId: string,
  targetUserCode: string,
  onBundleRequest: (requestId: string) => Promise<BundleResult>
): Promise<{ userId: string; sessionKey: string; peerDeviceId: string }> {
  const sessions = loadSessions();
  const requestId = crypto.randomUUID();
  ws.send('signal:prekey_bundle:get', { userCode: targetUserCode }, requestId);
  const result = await onBundleRequest(requestId);

  if (!result.found || !result.bundle) {
    throw new Error('bundle_not_found');
  }

  const existing = sessions[result.bundle.userId];
  if (existing) {
    return {
      userId: result.bundle.userId,
      sessionKey: existing,
      peerDeviceId: result.bundle.deviceId
    };
  }

  const sessionKey = toBase64(randomBytes(32));
  sessions[result.bundle.userId] = sessionKey;
  persistSessions(sessions);

  ws.send(
    'signal:session:init',
    {
      senderUserId,
      peerDeviceId: result.bundle.deviceId,
      sessionData: sessionKey
    },
    crypto.randomUUID()
  );

  return {
    userId: result.bundle.userId,
    sessionKey,
    peerDeviceId: result.bundle.deviceId
  };
}

export function acceptIncomingSession(senderUserId: string, sessionData: string): void {
  const sessions = loadSessions();
  sessions[senderUserId] = sessionData;
  persistSessions(sessions);
}

export function hasSessionForUser(userId: string): boolean {
  return Boolean(loadSessions()[userId]);
}

export async function encryptForUser(userId: string, plaintext: string): Promise<string> {
  const keyMaterial = loadSessions()[userId];
  if (!keyMaterial) {
    throw new Error('session_missing');
  }

  const key = await importAesKey(keyMaterial);
  const iv = randomBytes(12);
  const encoded = new TextEncoder().encode(plaintext);
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: bytesToArrayBuffer(iv) }, key, encoded)
  );

  return JSON.stringify({
    v: 1,
    iv: toBase64(iv),
    data: toBase64(encrypted)
  });
}

export async function decryptFromUser(userId: string, ciphertext: string): Promise<string> {
  const keyMaterial = loadSessions()[userId];
  if (!keyMaterial) {
    throw new Error('session_missing');
  }

  const payload = JSON.parse(ciphertext) as { iv: string; data: string };
  const key = await importAesKey(keyMaterial);
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytesToArrayBuffer(fromBase64(payload.iv)) },
    key,
    bytesToArrayBuffer(fromBase64(payload.data))
  );

  return new TextDecoder().decode(decrypted);
}
