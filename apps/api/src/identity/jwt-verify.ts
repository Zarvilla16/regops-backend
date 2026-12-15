import { createPublicKey, createVerify } from "crypto";

/** The subset of a JSON Web Key we need (RSA public keys only). */
export interface Jwk {
  kty: string;
  kid?: string;
  n?: string;
  e?: string;
  alg?: string;
  use?: string;
}

export class TokenVerificationError extends Error {
  constructor(public readonly reason: string) {
    super(`Token verification failed: ${reason}`);
  }
}

export interface VerifyOptions {
  issuer: string;
  /** Accepted `aud` value (our API audience for access tokens, the client id for ID tokens). */
  audience: string;
  /** Required JOSE `typ` (case-insensitive, an optional `application/` prefix is ignored). Access tokens: `at+jwt`. */
  typ?: string;
  /** Test seam. */
  nowMs?: number;
  clockSkewSec?: number;
}

export interface DecodedJwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signingInput: string;
  signature: Buffer;
}

function b64urlToBuffer(value: string): Buffer {
  return Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

export function decodeJwt(token: string): DecodedJwt {
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
    throw new TokenVerificationError("malformed");
  }
  try {
    return {
      header: JSON.parse(b64urlToBuffer(parts[0]).toString("utf8")),
      payload: JSON.parse(b64urlToBuffer(parts[1]).toString("utf8")),
      signingInput: `${parts[0]}.${parts[1]}`,
      signature: b64urlToBuffer(parts[2]),
    };
  } catch {
    throw new TokenVerificationError("malformed");
  }
}

/** Reads the `kid` without trusting anything else in the token (used to pick the key to fetch). */
export function peekKid(token: string): string | undefined {
  const { header } = decodeJwt(token);
  return typeof header.kid === "string" ? header.kid : undefined;
}

/**
 * Verifies an RS256 JWT: algorithm (RS256 only), optional typ, signature, iss, aud and exp (with clock skew).
 * Never accepts a token it cannot verify. Returns the claims.
 */
export function verifyJwt(
  token: string,
  resolveKey: (kid: string | undefined) => Jwk | undefined,
  options: VerifyOptions,
): Record<string, unknown> {
  const { header, payload, signingInput, signature } = decodeJwt(token);

  if (header.alg !== "RS256") throw new TokenVerificationError("alg");

  if (options.typ) {
    const typ = typeof header.typ === "string" ? header.typ.toLowerCase().replace(/^application\//, "") : "";
    if (typ !== options.typ.toLowerCase()) throw new TokenVerificationError("typ");
  }

  const jwk = resolveKey(typeof header.kid === "string" ? header.kid : undefined);
  if (!jwk || jwk.kty !== "RSA" || !jwk.n || !jwk.e) throw new TokenVerificationError("unknown-key");

  let valid = false;
  try {
    const key = createPublicKey({ key: { kty: "RSA", n: jwk.n, e: jwk.e }, format: "jwk" });
    valid = createVerify("RSA-SHA256").update(signingInput).verify(key, signature);
  } catch {
    valid = false;
  }
  if (!valid) throw new TokenVerificationError("signature");

  if (payload.iss !== options.issuer) throw new TokenVerificationError("iss");

  const aud = payload.aud;
  const audiences = Array.isArray(aud) ? aud : [aud];
  if (!audiences.includes(options.audience)) throw new TokenVerificationError("aud");

  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const skew = options.clockSkewSec ?? 60;
  if (typeof payload.exp !== "number" || payload.exp + skew < nowSec) throw new TokenVerificationError("exp");
  if (typeof payload.nbf === "number" && payload.nbf - skew > nowSec) throw new TokenVerificationError("nbf");

  return payload;
}
