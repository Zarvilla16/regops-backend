import { Inject, Injectable, Logger } from "@nestjs/common";
import { IDENTITY_CONFIG, IdentityConfig } from "./identity.config";
import { Jwk, TokenVerificationError, peekKid, verifyJwt } from "./jwt-verify";
import { pkceChallenge } from "./crypto-util";

export interface TokenSet {
  accessToken: string;
  refreshToken: string;
  idToken: string | null;
  expiresIn: number;
}

/** Identity answered and said no (bad/expired/reused code or refresh token). Access has ended. */
export class OidcRejectedError extends Error {}
/** Identity could not be reached or answered 5xx. Say nothing about the user; fail closed but keep the session. */
export class OidcUnavailableError extends Error {}

const JWKS_MIN_REFETCH_MS = 30_000;

@Injectable()
export class OidcClient {
  private readonly logger = new Logger(OidcClient.name);
  private keys = new Map<string, Jwk>();
  private lastJwksFetch = 0;

  constructor(@Inject(IDENTITY_CONFIG) private readonly cfg: IdentityConfig) {}

  buildAuthorizeUrl(params: { state: string; nonce: string; verifier: string }): string {
    const url = new URL(`${this.cfg.issuer}/oauth/authorize`);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: this.cfg.clientId,
      redirect_uri: this.cfg.redirectUri,
      scope: "openid profile email",
      state: params.state,
      nonce: params.nonce,
      code_challenge: pkceChallenge(params.verifier),
      code_challenge_method: "S256",
      resource: this.cfg.audience,
    }).toString();
    return url.toString();
  }

  buildLogoutUrl(idToken: string | null, state: string): string {
    const url = new URL(`${this.cfg.issuer}/oauth/logout`);
    const query = new URLSearchParams({
      client_id: this.cfg.clientId,
      post_logout_redirect_uri: this.cfg.postLogoutUri,
      state,
    });
    if (idToken) query.set("id_token_hint", idToken);
    url.search = query.toString();
    return url.toString();
  }

  exchangeCode(code: string, codeVerifier: string): Promise<TokenSet> {
    return this.tokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: this.cfg.redirectUri,
      code_verifier: codeVerifier,
      resource: this.cfg.audience,
    });
  }

  refresh(refreshToken: string): Promise<TokenSet> {
    return this.tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken, resource: this.cfg.audience });
  }

  /** Best effort: a failed revocation must never block sign-out. */
  async revoke(refreshToken: string): Promise<void> {
    try {
      await fetch(`${this.cfg.issuer}/oauth/revoke`, {
        method: "POST",
        headers: this.formHeaders(),
        body: new URLSearchParams({ token: refreshToken, token_type_hint: "refresh_token" }),
        signal: AbortSignal.timeout(5000),
      });
    } catch (err) {
      this.logger.warn(`Token revocation failed (ignored): ${(err as Error).message}`);
    }
  }

  async userInfo(accessToken: string): Promise<{ email?: string; name?: string }> {
    const res = await this.fetchOrUnavailable(`${this.cfg.issuer}/oauth/userinfo`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) throw new OidcRejectedError(`userinfo ${res.status}`);
    return (await res.json()) as { email?: string; name?: string };
  }

  verifyAccessToken(token: string): Record<string, unknown> {
    return verifyJwt(token, (kid) => this.keyFor(kid), {
      issuer: this.cfg.issuer,
      audience: this.cfg.audience,
      typ: "at+jwt",
    });
  }

  verifyIdToken(token: string, nonce: string): Record<string, unknown> {
    const claims = verifyJwt(token, (kid) => this.keyFor(kid), { issuer: this.cfg.issuer, audience: this.cfg.clientId });
    if (claims.nonce !== nonce) throw new TokenVerificationError("nonce");
    return claims;
  }

  /** Ensures the signing keys for these tokens are cached. Call before the synchronous verify methods. */
  async primeKeys(...tokens: string[]): Promise<void> {
    const needed = tokens.map((t) => peekKid(t));
    if (this.keys.size === 0 || needed.some((kid) => kid && !this.keys.has(kid))) {
      await this.fetchJwks();
    }
  }

  private keyFor(kid: string | undefined): Jwk | undefined {
    if (kid) return this.keys.get(kid);
    return this.keys.size === 1 ? [...this.keys.values()][0] : undefined;
  }

  private async fetchJwks(): Promise<void> {
    // Unknown kids can be attacker-supplied: never refetch more than once per interval.
    if (this.keys.size > 0 && Date.now() - this.lastJwksFetch < JWKS_MIN_REFETCH_MS) return;
    this.lastJwksFetch = Date.now();
    const res = await this.fetchOrUnavailable(`${this.cfg.issuer}/oauth/jwks`, {});
    if (!res.ok) throw new OidcUnavailableError(`jwks ${res.status}`);
    const body = (await res.json()) as { keys?: Jwk[] };
    const next = new Map<string, Jwk>();
    for (const key of body.keys ?? []) {
      if (key.kty === "RSA" && key.kid && (!key.use || key.use === "sig")) next.set(key.kid, key);
    }
    this.keys = next;
  }

  private formHeaders(): Record<string, string> {
    const basic = Buffer.from(`${encodeURIComponent(this.cfg.clientId)}:${encodeURIComponent(this.cfg.clientSecret)}`).toString("base64");
    return { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${basic}` };
  }

  private async tokenRequest(form: Record<string, string>): Promise<TokenSet> {
    const res = await this.fetchOrUnavailable(`${this.cfg.issuer}/oauth/token`, {
      method: "POST",
      headers: this.formHeaders(),
      body: new URLSearchParams(form),
    });
    if (res.status >= 500) throw new OidcUnavailableError(`token ${res.status}`);
    if (!res.ok) {
      const detail = await res.json().catch(() => ({}) as { error?: string });
      throw new OidcRejectedError(`token ${res.status} ${(detail as { error?: string }).error ?? ""}`.trim());
    }
    const body = (await res.json()) as { access_token?: string; refresh_token?: string; id_token?: string; expires_in?: number };
    if (!body.access_token || !body.refresh_token) throw new OidcRejectedError("token response incomplete");
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token,
      idToken: body.id_token ?? null,
      expiresIn: body.expires_in ?? 300,
    };
  }

  private async fetchOrUnavailable(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(8000) });
    } catch (err) {
      throw new OidcUnavailableError((err as Error).message);
    }
  }
}
