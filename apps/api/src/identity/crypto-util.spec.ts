import { keyedDigest, pkceChallenge, safeEqual } from "./crypto-util";

describe("crypto-util", () => {
  it("computes the PKCE S256 challenge (RFC 7636 appendix B vector)", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("keyed digests differ by key and are stable for the same key", () => {
    const a = Buffer.alloc(32, 1);
    const b = Buffer.alloc(32, 2);
    expect(keyedDigest(a, "cookie")).toBe(keyedDigest(a, "cookie"));
    expect(keyedDigest(a, "cookie")).not.toBe(keyedDigest(b, "cookie"));
  });

  it("safeEqual compares without throwing on different lengths", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});