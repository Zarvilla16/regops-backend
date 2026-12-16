import { ConfigService } from "@nestjs/config";

export interface IdentityConfig {
  enabled: boolean;
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  postLogoutUri: string;
  audience: string;
  /** The platform operator's Identity organization: the only one whose tokens may carry SUPER_ADMIN. */
  platformOrgId: string;
  encryptionKey: Buffer;
  sameSite: "lax" | "strict" | "none";
  secureCookies: boolean;
  idleMs: number;
  /** Hard cap on a session's life regardless of activity. */
  maxAgeMs: number;
  allowedOrigins: string[];
}

export const IDENTITY_CONFIG = Symbol("IDENTITY_CONFIG");

/** Identity is optional: with no OIDC_ISSUER the API runs on the legacy password login only. */
export function loadIdentityConfig(config: ConfigService): IdentityConfig {
  const issuer = (config.get<string>("identity.issuer") ?? "").replace(/\/+$/, "");
  const frontendUrl = config.get<string>("frontendUrl") ?? "";
  const key = config.get<string>("identity.sessionEncryptionKey");
  return {
    enabled: issuer.length > 0,
    issuer,
    clientId: config.get<string>("identity.clientId") ?? "",
    clientSecret: config.get<string>("identity.clientSecret") ?? "",
    redirectUri: config.get<string>("identity.redirectUri") || `${frontendUrl}/auth/callback`,
    postLogoutUri: config.get<string>("identity.postLogoutUri") || `${frontendUrl}/signed-out`,
    audience: config.get<string>("identity.audience") ?? "",
    platformOrgId: config.get<string>("identity.platformOrgId") ?? "",
    encryptionKey: key ? Buffer.from(key, "base64") : Buffer.alloc(32),
    sameSite: (config.get<string>("identity.cookieSameSite") as IdentityConfig["sameSite"]) ?? "lax",
    secureCookies: config.get<string>("nodeEnv") !== "development",
    idleMs: (config.get<number>("identity.idleMinutes") ?? 480) * 60_000,
    maxAgeMs: 24 * 60 * 60_000,
    allowedOrigins: config.get<string[]>("corsOrigins") ?? [],
  };
}
