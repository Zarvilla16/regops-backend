import { createSign, generateKeyPairSync } from "crypto";
import { Jwk, TokenVerificationError, verifyJwt } from "./jwt-verify";

const ISSUER = "https://id.example.test";
const AUD = "urn:obligrid:monitoring-api";

function makeKey(kid: string) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" }) as { n: string; e: string };
  return { kid, privateKey, jwk: { kty: "RSA", kid, n: jwk.n, e: jwk.e, use: "sig" } as Jwk };
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

function sign(key: ReturnType<typeof makeKey>, claims: Record<string, unknown>, header: Record<string, unknown> = {}) {
  const head = { alg: "RS256", typ: "at+jwt", kid: key.kid, ...header };
  const input = `${b64(head)}.${b64(claims)}`;
  const sig = createSign("RSA-SHA256").update(input).sign(key.privateKey).toString("base64url");
  return `${input}.${sig}`;
}

const NOW = 1_800_000_000_000;
const good = { iss: ISSUER, aud: AUD, sub: "user_1", exp: Math.floor(NOW / 1000) + 300 };
const opts = { issuer: ISSUER, audience: AUD, typ: "at+jwt", nowMs: NOW };

describe("verifyJwt", () => {
  const key = makeKey("k1");
  const other = makeKey("k1"); // same kid, different key material
  const resolve = (kid: string | undefined) => (kid === "k1" ? key.jwk : undefined);

  it("accepts a valid token and returns its claims", () => {
    expect(verifyJwt(sign(key, good), resolve, opts).sub).toBe("user_1");
  });

  it("accepts aud given as an array", () => {
    expect(verifyJwt(sign(key, { ...good, aud: ["x", AUD] }), resolve, opts).sub).toBe("user_1");
  });

  it.each([
    ["wrong audience (another app's token)", { ...good, aud: "urn:obligrid:reggraph-api" }, "aud"],
    ["wrong issuer", { ...good, iss: "https://evil.example" }, "iss"],
    ["expired", { ...good, exp: Math.floor(NOW / 1000) - 3600 }, "exp"],
    ["no exp", { iss: ISSUER, aud: AUD }, "exp"],
  ])("rejects %s", (_name, claims, reason) => {
    expect(() => verifyJwt(sign(key, claims), resolve, opts)).toThrow(new TokenVerificationError(reason));
  });

  it("allows 60s of clock skew on exp", () => {
    const justExpired = { ...good, exp: Math.floor(NOW / 1000) - 30 };
    expect(verifyJwt(sign(key, justExpired), resolve, opts).sub).toBe("user_1");
  });

  it("rejects a token signed by a different key with the same kid", () => {
    expect(() => verifyJwt(sign(other, good), resolve, opts)).toThrow(new TokenVerificationError("signature"));
  });

  it("rejects an unknown kid", () => {
    expect(() => verifyJwt(sign(makeKey("zzz"), good), resolve, opts)).toThrow(new TokenVerificationError("unknown-key"));
  });

  it("rejects algorithms other than RS256 (alg=none, HS256)", () => {
    const none = `${b64({ alg: "none", typ: "at+jwt" })}.${b64(good)}.`;
    expect(() => verifyJwt(none, resolve, opts)).toThrow(TokenVerificationError);
    expect(() => verifyJwt(sign(key, good, { alg: "HS256" }), resolve, opts)).toThrow(new TokenVerificationError("alg"));
  });

  it("rejects a token whose typ is not at+jwt (e.g. an ID token used as an access token)", () => {
    expect(() => verifyJwt(sign(key, good, { typ: "JWT" }), resolve, opts)).toThrow(new TokenVerificationError("typ"));
    expect(verifyJwt(sign(key, good, { typ: "application/at+jwt" }), resolve, opts).sub).toBe("user_1");
  });

  it("rejects malformed input", () => {
    expect(() => verifyJwt("not-a-jwt", resolve, opts)).toThrow(new TokenVerificationError("malformed"));
  });
});