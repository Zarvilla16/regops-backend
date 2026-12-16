import { z } from "zod";

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),

  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  DATABASE_ADMIN_URL: z.string().min(1, "DATABASE_ADMIN_URL is required"),
  REDIS_URL: z.string().min(1, "REDIS_URL is required"),

  JWT_ACCESS_SECRET: z.string().min(64, "JWT_ACCESS_SECRET must be at least 64 characters"),
  JWT_ACCESS_TTL: z.string().default("15m"),
  JWT_REFRESH_SECRET: z.string().min(64, "JWT_REFRESH_SECRET must be at least 64 characters"),
  JWT_REFRESH_TTL: z.string().default("30d"),

  CORS_ORIGINS: z.string().default("http://localhost:3000"),
  MFA_ISSUER: z.string().default("RegOps"),

  /** Public base URL of the console; used to build the links in invite / password-reset e-mails. */
  FRONTEND_URL: z.string().url().optional(),
  /** Resend API key. Unset = no mail is sent (logged in development, warned in production). */
  RESEND_API_KEY: z.string().min(1).optional(),
  /**
   * Obligrid Identity (OpenID Connect). Leave OIDC_ISSUER unset to run on the legacy password login only.
   * When set, the rest are required (see validateEnv).
   */
  OIDC_ISSUER: z.string().url().optional(),
  OIDC_CLIENT_ID: z.string().min(1).optional(),
  /** Backend only. Never ship to a browser, never commit. */
  OIDC_CLIENT_SECRET: z.string().min(1).optional(),
  /** Defaults to {FRONTEND_URL}/auth/callback. Must match what Identity has registered exactly. */
  OIDC_REDIRECT_URI: z.string().url().optional(),
  /** Defaults to {FRONTEND_URL}/signed-out. Must be registered at Identity. */
  OIDC_POST_LOGOUT_URI: z.string().url().optional(),
  /** The API audience, e.g. urn:obligrid:monitoring-api. */
  OIDC_AUDIENCE: z.string().min(1).optional(),
  /** The platform operator's Identity organization (orgn_...). Only its tokens may carry SUPER_ADMIN; unset = nobody. */
  OIDC_PLATFORM_ORG_ID: z.string().regex(/^orgn_/, "must start with orgn_").optional(),
  /** 32 random bytes, base64. Encrypts stored tokens and keys the cookie digests. Generate: openssl rand -base64 32 */
  SESSION_ENCRYPTION_KEY: z.string().optional(),
  SESSION_COOKIE_SAMESITE: z.enum(["lax", "strict", "none"]).default("lax"),
  SESSION_IDLE_MINUTES: z.coerce.number().int().positive().default(480),
  MAIL_FROM: z.string().min(3).default("RegOps <no-reply@regops.local>"),
});

export type EnvConfig = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): EnvConfig {
  const parsed = envSchema.safeParse(config);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${details}`);
  }

  if (parsed.data.OIDC_ISSUER) {
    const missing = (["OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_AUDIENCE", "SESSION_ENCRYPTION_KEY"] as const).filter(
      (key) => !parsed.data[key],
    );
    if (missing.length > 0) {
      throw new Error(`Invalid environment configuration:\nOIDC_ISSUER is set, so these are required too: ${missing.join(", ")}`);
    }
    if (Buffer.from(parsed.data.SESSION_ENCRYPTION_KEY as string, "base64").length !== 32) {
      throw new Error("Invalid environment configuration:\nSESSION_ENCRYPTION_KEY must be 32 bytes, base64-encoded");
    }
  }

  if (parsed.data.JWT_ACCESS_SECRET === parsed.data.JWT_REFRESH_SECRET) {
    throw new Error(
      "Invalid environment configuration:\nJWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET",
    );
  }

  return parsed.data;
}
