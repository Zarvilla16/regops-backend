import { randomBytes } from "crypto";
import { decryptSecret, encryptSecret } from "./secret-box";

describe("secret-box", () => {
  const key = randomBytes(32);

  it("round-trips and never stores plaintext", () => {
    const enc = encryptSecret(key, "refresh-token-value");
    expect(enc).not.toContain("refresh-token-value");
    expect(decryptSecret(key, enc)).toBe("refresh-token-value");
  });

  it("uses a fresh IV each time", () => {
    expect(encryptSecret(key, "x")).not.toBe(encryptSecret(key, "x"));
  });

  it("fails with the wrong key or a tampered value", () => {
    const enc = encryptSecret(key, "secret");
    expect(() => decryptSecret(randomBytes(32), enc)).toThrow();
    const parts = enc.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptSecret(key, parts.join("."))).toThrow();
  });
});