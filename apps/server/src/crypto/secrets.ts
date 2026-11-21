import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

// Secrets at rest (SECURITY_AUDIT.md C-1): Google refresh tokens are encrypted
// with AES-256-GCM using a key that lives only in the environment, never in the
// database it protects. The web password is stored as a scrypt hash; legacy
// plaintext values keep working and are re-hashed after a successful login.

const ENC_PREFIX = "enc:v1:";

/**
 * 32-byte key from TOKEN_ENCRYPTION_KEY (64 hex chars, generate with
 * `openssl rand -hex 32`). null when absent or malformed — callers then fall
 * back to legacy behavior with a warning instead of refusing to boot.
 */
export function tokenEncryptionKey(): Buffer | null {
  const raw = process.env.TOKEN_ENCRYPTION_KEY ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) return null;
  return Buffer.from(raw, "hex");
}

export function isEncryptedValue(value: string): boolean {
  return value.startsWith(ENC_PREFIX);
}

/** Format: enc:v1:<iv b64>:<ciphertext b64>:<auth tag b64> (a fresh IV every time). */
export function encryptSecret(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `${ENC_PREFIX}${iv.toString("base64")}:${ciphertext.toString("base64")}:${cipher.getAuthTag().toString("base64")}`;
}

/** null on a wrong key or corrupted data: treat as "this token is unusable". */
export function decryptSecret(stored: string, key: Buffer): string | null {
  if (!isEncryptedValue(stored)) return null;
  const [iv, ciphertext, tag] = stored.slice(ENC_PREFIX.length).split(":");
  if (!iv || !ciphertext || !tag) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}

const SCRYPT_PREFIX = "scrypt:v1:";

export function isPasswordHash(stored: string): boolean {
  return stored.startsWith(SCRYPT_PREFIX);
}

/** scrypt:v1:<N>:<r>:<p>:<salt b64>:<hash b64> — params are kept per-hash so a
 * future cost bump re-verifies old hashes untouched. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
  return `${SCRYPT_PREFIX}16384:8:1:${salt.toString("base64")}:${hash.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  if (!isPasswordHash(stored)) return false;
  const [n, r, p, salt, hash] = stored.slice(SCRYPT_PREFIX.length).split(":");
  if (!n || !r || !p || !salt || !hash) return false;
  try {
    const expected = Buffer.from(hash, "base64");
    const actual = scryptSync(password, Buffer.from(salt, "base64"), expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: 128 * 1024 * 1024,
    });
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}
