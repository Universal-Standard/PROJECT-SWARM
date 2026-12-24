import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/logger", () => ({ logger: { warn: vi.fn() } }));

const KEY = "stable previously configured test key";
const SALT = "stable previously configured test salt";

describe("credential encryption", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ENCRYPTION_KEY", KEY);
    vi.stubEnv("ENCRYPTION_SALT", SALT);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    undefined,
    "",
    "  ",
    "dev-only-key-not-for-production",
    "dev-encryption-key",
    "your-encryption-key-here",
    "  CHANGEME  ",
  ])("rejects missing or placeholder production keys (%s)", async (value) => {
    vi.stubEnv("ENCRYPTION_KEY", value);
    await expect(import("../encryption")).rejects.toThrow(/ENCRYPTION_KEY must be configured/);
  });

  it.each([
    undefined,
    "",
    "  ",
    "dev-only-salt-not-for-production",
    "dev-encryption-salt",
    "your-encryption-salt-here",
    "replace-me",
  ])("rejects missing or placeholder production salts (%s)", async (value) => {
    vi.stubEnv("ENCRYPTION_SALT", value);
    await expect(import("../encryption")).rejects.toThrow(/ENCRYPTION_SALT must be configured/);
  });

  it("encrypts and decrypts with configured production secrets and randomized IVs", async () => {
    const { encrypt, decrypt } = await import("../encryption");
    const first = encrypt("credential");
    const second = encrypt("credential");
    expect(first).not.toBe(second);
    expect(decrypt(first)).toBe("credential");
    expect(decrypt(second)).toBe("credential");

    const tampered = Buffer.from(first, "base64");
    tampered[tampered.length - 1] ^= 1;
    expect(() => decrypt(tampered.toString("base64"))).toThrow();
  });

  it("preserves compatibility with existing ciphertext and exact configured secret bytes", async () => {
    const keyWithWhitespace = "  legacy configured key  ";
    const saltWithWhitespace = " legacy configured salt ";
    vi.stubEnv("ENCRYPTION_KEY", keyWithWhitespace);
    vi.stubEnv("ENCRYPTION_SALT", saltWithWhitespace);
    const key = crypto.scryptSync(keyWithWhitespace, saltWithWhitespace, 32);
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const legacyCiphertext = Buffer.concat([
      cipher.update("previously stored credential", "utf8"),
      cipher.final(),
    ]);
    const stored = Buffer.concat([iv, cipher.getAuthTag(), legacyCiphertext]).toString("base64");
    const { decrypt } = await import("../encryption");
    expect(decrypt(stored)).toBe("previously stored credential");
  });

  it.each(["development", "test"] as const)(
    "retains local fallback behavior in %s",
    async (mode) => {
      vi.stubEnv("NODE_ENV", mode);
      vi.stubEnv("ENCRYPTION_KEY", undefined);
      vi.stubEnv("ENCRYPTION_SALT", undefined);
      const { encrypt, decrypt } = await import("../encryption");
      expect(decrypt(encrypt("local credential"))).toBe("local credential");
    }
  );
});
