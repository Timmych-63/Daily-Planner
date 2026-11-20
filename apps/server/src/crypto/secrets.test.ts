import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  hashPassword,
  isEncryptedValue,
  isPasswordHash,
  tokenEncryptionKey,
  verifyPassword,
} from "./secrets.js";

const key = Buffer.alloc(32, 7); // test key, never used for real data

describe("AES-256-GCM token encryption", () => {
  it("round-trips a secret", () => {
    const stored = encryptSecret("1//refresh-token", key);
    expect(isEncryptedValue(stored)).toBe(true);
    expect(decryptSecret(stored, key)).toBe("1//refresh-token");
  });

  it("a wrong key decrypts to null (GCM auth fails)", () => {
    const stored = encryptSecret("1//refresh-token", key);
    expect(decryptSecret(stored, Buffer.alloc(32, 9))).toBeNull();
  });

  it("corrupted ciphertext decrypts to null", () => {
    const stored = encryptSecret("1//refresh-token", key);
    expect(decryptSecret(`${stored.slice(0, -4)}AAAA`, key)).toBeNull();
  });

  it("plaintext values are not mistaken for encrypted ones", () => {
    expect(isEncryptedValue("1//legacy-plaintext-token")).toBe(false);
    expect(decryptSecret("1//legacy-plaintext-token", key)).toBeNull();
  });

  it("every encryption uses a fresh IV", () => {
    expect(encryptSecret("same", key)).not.toBe(encryptSecret("same", key));
  });
});

describe("scrypt password hashing", () => {
  const password = "правильный-пароль-123";

  it("verifies the right password and rejects the wrong one", () => {
    const stored = hashPassword(password);
    expect(isPasswordHash(stored)).toBe(true);
    expect(verifyPassword(password, stored)).toBe(true);
    expect(verifyPassword(`${password}x`, stored)).toBe(false);
  });

  it("legacy plaintext is not treated as a hash", () => {
    expect(isPasswordHash(password)).toBe(false);
    expect(verifyPassword(password, password)).toBe(false);
  });

  it("salts are random, so equal passwords produce different hashes", () => {
    expect(hashPassword(password)).not.toBe(hashPassword(password));
  });
});

describe("tokenEncryptionKey", () => {
  it("accepts 64 hex chars and gives 32 bytes", () => {
    process.env.TOKEN_ENCRYPTION_KEY = "a".repeat(64);
    expect(tokenEncryptionKey()).toHaveLength(32);
    delete process.env.TOKEN_ENCRYPTION_KEY;
  });

  it("rejects absent, short or non-hex values", () => {
    expect(tokenEncryptionKey()).toBeNull();
    process.env.TOKEN_ENCRYPTION_KEY = "zz-not-hex";
    expect(tokenEncryptionKey()).toBeNull();
    delete process.env.TOKEN_ENCRYPTION_KEY;
  });
});
