import { Inject, Injectable, Logger } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";
import { AuthSessionEntity, TenantEntity } from "@regops/db";
import { AuthUserContext, TenantStatus, UserRole } from "@regops/shared";
import { keyedDigest, randomToken } from "./crypto-util";
import { IDENTITY_CONFIG, IdentityConfig } from "./identity.config";
import { OidcClient, OidcRejectedError, OidcUnavailableError, TokenSet } from "./oidc.client";
import { pickRole, roleAllowedForOrg } from "./role-mapping";
import { decryptSecret, encryptSecret } from "./secret-box";

/** Identity is unreachable: the session is kept, the request is refused with 503. */
export class IdentityUnavailableError extends Error {}

/** A token is "fresh" when it has more than this much life left; otherwise we refresh before serving. */
const FRESH_MS = 30_000;
const TOUCH_INTERVAL_MS = 60_000;

export interface NewSessionInput {
  userId: string;
  tenantId: string;
  sub: string;
  orgId: string;
  sid: string | null;
  email: string;
  role: UserRole;
  tokens: TokenSet;
}

@Injectable()
export class IdentitySessionService {
  private readonly logger = new Logger(IdentitySessionService.name);

  constructor(
    @Inject(IDENTITY_CONFIG) private readonly cfg: IdentityConfig,
    private readonly dataSource: DataSource,
    private readonly oidc: OidcClient,
  ) {}

  digest(raw: string): string {
    return keyedDigest(this.cfg.encryptionKey, raw);
  }

  /** Creates the session and returns the raw cookie value (only its keyed digest is stored). */
  async create(input: NewSessionInput, manager?: EntityManager): Promise<string> {
    const raw = randomToken(32);
    const repo = (manager ?? this.dataSource.manager).getRepository(AuthSessionEntity);
    await repo.insert({
      sessionHash: this.digest(raw),
      userId: input.userId,
      tenantId: input.tenantId,
      identitySub: input.sub,
      identityOrgId: input.orgId,
      identitySid: input.sid,
      email: input.email,
      role: input.role,
      accessTokenEnc: encryptSecret(this.cfg.encryptionKey, input.tokens.accessToken),
      refreshTokenEnc: encryptSecret(this.cfg.encryptionKey, input.tokens.refreshToken),
      idTokenEnc: input.tokens.idToken ? encryptSecret(this.cfg.encryptionKey, input.tokens.idToken) : null,
      accessExpiresAt: new Date(Date.now() + input.tokens.expiresIn * 1000),
      lastUsedAt: new Date(),
    });
    return raw;
  }

  /**
   * Resolves a session cookie to the same user context a legacy Bearer token produces, so every existing guard and
   * tenant-isolation rule keeps working unchanged. Returns null when the session is unknown, idle, expired, or Identity
   * ended access. Throws IdentityUnavailableError when a refresh was needed and Identity could not be reached.
   */
  async resolve(rawCookie: string): Promise<AuthUserContext | null> {
    const repo = this.dataSource.getRepository(AuthSessionEntity);
    let row = await repo.findOne({ where: { sessionHash: this.digest(rawCookie) } });
    if (!row) return null;

    // Re-checked on every request, so a Super Admin session dies at once if the platform organization changes.
    if (!roleAllowedForOrg(row.role as UserRole, row.identityOrgId, this.cfg.platformOrgId)) {
      await repo.delete({ id: row.id });
      return null;
    }

    const now = Date.now();
    if (now - row.lastUsedAt.getTime() > this.cfg.idleMs || now - row.createdAt.getTime() > this.cfg.maxAgeMs) {
      await repo.delete({ id: row.id });
      return null;
    }

    if (row.accessExpiresAt.getTime() - now <= FRESH_MS) {
      row = await this.refreshLocked(row.id);
      if (!row) return null;
    }

    const accessToken = decryptSecret(this.cfg.encryptionKey, row.accessTokenEnc);
    try {
      await this.oidc.primeKeys(accessToken);
      this.oidc.verifyAccessToken(accessToken);
    } catch (err) {
      if (err instanceof OidcUnavailableError) throw new IdentityUnavailableError(err.message);
      return null;
    }

    if (now - row.lastUsedAt.getTime() > TOUCH_INTERVAL_MS) {
      await repo.update({ id: row.id }, { lastUsedAt: new Date(now) });
    }

    return { sub: row.userId, tenantId: row.tenantId, role: row.role as UserRole, email: row.email };
  }

  /**
   * Refreshes at Identity under a row lock. Refresh tokens rotate, so two concurrent refreshes would replay the old
   * token and get the whole session family revoked: the lock serialises them, and the re-read lets the second request
   * reuse the first one's result.
   */
  private async refreshLocked(id: string): Promise<AuthSessionEntity | null> {
    return this.dataSource.transaction(async (manager) => {
      const row = await manager.findOne(AuthSessionEntity, { where: { id }, lock: { mode: "pessimistic_write" } });
      if (!row) return null;
      if (row.accessExpiresAt.getTime() - Date.now() > FRESH_MS) return row; // someone else already refreshed

      let tokens: TokenSet;
      try {
        tokens = await this.oidc.refresh(decryptSecret(this.cfg.encryptionKey, row.refreshTokenEnc));
      } catch (err) {
        if (err instanceof OidcRejectedError) {
          this.logger.log(`Session ${row.id} ended at Identity (${err.message})`);
          await manager.delete(AuthSessionEntity, { id });
          return null;
        }
        throw new IdentityUnavailableError((err as Error).message);
      }

      let claims: Record<string, unknown>;
      try {
        await this.oidc.primeKeys(tokens.accessToken);
        claims = this.oidc.verifyAccessToken(tokens.accessToken);
      } catch (err) {
        if (err instanceof OidcUnavailableError) throw new IdentityUnavailableError(err.message);
        await manager.delete(AuthSessionEntity, { id });
        return null;
      }

      // The token must still be for the same organization and person, with a role we know.
      const role = pickRole(claims.roles, row.identityOrgId, this.cfg.platformOrgId);
      const tenant = await manager.findOne(TenantEntity, { where: { id: row.tenantId } });
      if (
        claims.org_id !== row.identityOrgId ||
        claims.sub !== row.identitySub ||
        !role ||
        !tenant ||
        tenant.status === TenantStatus.SUSPENDED
      ) {
        await manager.delete(AuthSessionEntity, { id });
        return null;
      }

      row.role = role;
      row.accessTokenEnc = encryptSecret(this.cfg.encryptionKey, tokens.accessToken);
      row.refreshTokenEnc = encryptSecret(this.cfg.encryptionKey, tokens.refreshToken);
      if (tokens.idToken) row.idTokenEnc = encryptSecret(this.cfg.encryptionKey, tokens.idToken);
      row.accessExpiresAt = new Date(Date.now() + tokens.expiresIn * 1000);
      await manager.save(row);

      // Keep the local copy of the role in step (the "user" table is row-level secured, so set the tenant first).
      await manager.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [row.tenantId]);
      await manager.query(`UPDATE "user" SET role = $1 WHERE id = $2`, [role, row.userId]);
      return row;
    });
  }

  /** Deletes the session and hands back what sign-out needs (refresh token to revoke, ID token for the logout hint). */
  async destroy(rawCookie: string): Promise<{ refreshToken: string | null; idToken: string | null }> {
    const repo = this.dataSource.getRepository(AuthSessionEntity);
    const row = await repo.findOne({ where: { sessionHash: this.digest(rawCookie) } });
    if (!row) return { refreshToken: null, idToken: null };
    await repo.delete({ id: row.id });
    return {
      refreshToken: decryptSecret(this.cfg.encryptionKey, row.refreshTokenEnc),
      idToken: row.idTokenEnc ? decryptSecret(this.cfg.encryptionKey, row.idTokenEnc) : null,
    };
  }
}
