import { ForbiddenException, Inject, Injectable, Logger, ServiceUnavailableException, BadRequestException } from "@nestjs/common";
import * as argon2 from "argon2";
import { DataSource } from "typeorm";
import { AuthLoginRequestEntity, TenantEntity, UserEntity } from "@regops/db";
import { TenantStatus, UserRole, UserStatus } from "@regops/shared";
import { AuditService } from "../audit/audit.service";
import { randomToken, safeEqual, sha256Hex } from "./crypto-util";
import { IDENTITY_CONFIG, IdentityConfig } from "./identity.config";
import { IdentitySessionService } from "./identity-session.service";
import { OidcClient, OidcRejectedError, OidcUnavailableError } from "./oidc.client";
import { TokenVerificationError } from "./jwt-verify";
import { pickRole } from "./role-mapping";

const LOGIN_REQUEST_TTL_MS = 10 * 60_000;

export interface RequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

function fail(Exception: typeof BadRequestException | typeof ForbiddenException, code: string, message: string): never {
  throw new Exception({ code, message });
}

@Injectable()
export class IdentityAuthService {
  private readonly logger = new Logger(IdentityAuthService.name);

  constructor(
    @Inject(IDENTITY_CONFIG) private readonly cfg: IdentityConfig,
    private readonly dataSource: DataSource,
    private readonly oidc: OidcClient,
    private readonly sessions: IdentitySessionService,
    private readonly audit: AuditService,
  ) {}

  /** Step 1: remember state, nonce and the PKCE verifier server-side; hand back the Identity URL and the login cookie. */
  async startLogin(): Promise<{ authorizeUrl: string; loginCookie: string }> {
    const state = randomToken(32);
    const nonce = randomToken(32);
    const verifier = randomToken(48);
    const loginCookie = randomToken(32);

    const repo = this.dataSource.getRepository(AuthLoginRequestEntity);
    await repo.createQueryBuilder().delete().where("expires_at < now()").execute(); // opportunistic cleanup
    await repo.insert({
      cookieHash: this.sessions.digest(loginCookie),
      stateHash: sha256Hex(state),
      nonce,
      codeVerifier: verifier,
      expiresAt: new Date(Date.now() + LOGIN_REQUEST_TTL_MS),
    });

    return { authorizeUrl: this.oidc.buildAuthorizeUrl({ state, nonce, verifier }), loginCookie };
  }

  /** Step 2: validate the return, exchange the code, bind the organization, create the session. Returns the session cookie. */
  async completeLogin(
    input: { code: string; state: string; iss: string },
    loginCookie: string | undefined,
    meta: RequestMeta,
  ): Promise<string> {
    if (!loginCookie) fail(BadRequestException, "LOGIN_NOT_STARTED", "Sign-in was not started in this browser. Start again.");
    if (input.iss !== this.cfg.issuer) fail(BadRequestException, "INVALID_ISSUER", "Sign-in response came from an unexpected issuer.");

    // Single use: the record is deleted in the same statement that reads it.
    const taken: Array<{ state_hash: string; nonce: string; code_verifier: string; expires_at: Date }> = await this.dataSource.query(
      `DELETE FROM auth_login_request WHERE cookie_hash = $1 RETURNING state_hash, nonce, code_verifier, expires_at`,
      [this.sessions.digest(loginCookie!)],
    );
    const pending = taken[0];
    if (!pending || new Date(pending.expires_at).getTime() < Date.now() || !safeEqual(pending.state_hash, sha256Hex(input.state))) {
      fail(BadRequestException, "INVALID_LOGIN_STATE", "Sign-in expired or did not match. Start again.");
    }

    let tokens;
    try {
      tokens = await this.oidc.exchangeCode(input.code, pending.code_verifier);
    } catch (err) {
      if (err instanceof OidcRejectedError) fail(BadRequestException, "CODE_REJECTED", "Identity did not accept the sign-in. Start again.");
      throw new ServiceUnavailableException({ code: "IDENTITY_UNAVAILABLE", message: "Identity is unavailable. Try again shortly." });
    }

    let access: Record<string, unknown>;
    let idClaims: Record<string, unknown> | null = null;
    try {
      await this.oidc.primeKeys(tokens.accessToken, ...(tokens.idToken ? [tokens.idToken] : []));
      access = this.oidc.verifyAccessToken(tokens.accessToken);
      if (tokens.idToken) idClaims = this.oidc.verifyIdToken(tokens.idToken, pending.nonce);
    } catch (err) {
      if (err instanceof OidcUnavailableError) {
        throw new ServiceUnavailableException({ code: "IDENTITY_UNAVAILABLE", message: "Identity is unavailable. Try again shortly." });
      }
      this.logger.warn(`Token rejected at sign-in: ${err instanceof TokenVerificationError ? err.reason : (err as Error).message}`);
      fail(BadRequestException, "INVALID_TOKEN", "Identity returned a token we could not verify.");
    }

    const sub = String(access.sub ?? "");
    const orgId = String(access.org_id ?? "");
    if (!sub || !orgId || (idClaims && idClaims.sub !== sub)) fail(BadRequestException, "INVALID_TOKEN", "Identity token is missing required claims.");

    // Organization -> tenant: an explicit binding only. Checked before any tenant database context is opened.
    const tenant = await this.dataSource.getRepository(TenantEntity).findOne({ where: { identityOrgId: orgId } });
    if (!tenant) fail(ForbiddenException, "ORG_NOT_BOUND", "Your organization is not set up for this platform. Contact your administrator.");
    if (tenant!.status === TenantStatus.SUSPENDED) fail(ForbiddenException, "TENANT_SUSPENDED", "This organization is suspended.");

    const role = pickRole(access.roles, orgId, this.cfg.platformOrgId);
    if (!role) fail(ForbiddenException, "NO_ROLE", "You do not have a role in this application.");

    let email = typeof idClaims?.email === "string" ? idClaims.email : undefined;
    let name = typeof idClaims?.name === "string" ? idClaims.name : undefined;
    if (!email) {
      try {
        const info = await this.oidc.userInfo(tokens.accessToken);
        email = info.email;
        name = name ?? info.name;
      } catch {
        /* handled below */
      }
    }
    if (!email) fail(BadRequestException, "NO_EMAIL", "Identity did not provide an email address for this account.");
    const sid = typeof access.sid === "string" ? access.sid : null;

    const qr = this.dataSource.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      await qr.query(`SELECT set_config('app.current_tenant_id', $1, true), set_config('app.bypass_rls', 'false', true)`, [tenant!.id]);

      const user = await this.upsertUser(qr.manager, {
        tenantId: tenant!.id,
        sub,
        email: email!.toLowerCase(),
        name: name ?? email!,
        role: role!,
        emailVerified: idClaims?.email_verified !== false,
      });

      const sessionCookie = await this.sessions.create(
        { userId: user.id, tenantId: tenant!.id, sub, orgId, sid, email: user.email, role: role!, tokens },
        qr.manager,
      );

      await this.audit.record(qr, {
        tenantId: tenant!.id,
        userId: user.id,
        action: "SSO_LOGIN",
        entityType: "user",
        entityId: user.id,
        afterState: { role, identityOrgId: orgId },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });

      await qr.commitTransaction();
      return sessionCookie;
    } catch (err) {
      if (qr.isTransactionActive) await qr.rollbackTransaction();
      throw err;
    } finally {
      await qr.release();
    }
  }

  async logout(sessionCookie: string | undefined): Promise<{ logoutUrl: string }> {
    let idToken: string | null = null;
    if (sessionCookie) {
      const gone = await this.sessions.destroy(sessionCookie);
      idToken = gone.idToken;
      if (gone.refreshToken) await this.oidc.revoke(gone.refreshToken);
    }
    return { logoutUrl: this.oidc.buildLogoutUrl(idToken, randomToken(16)) };
  }

  /**
   * Finds the tenant's local row for this Identity user (by sub), or adopts an existing legacy row with the same
   * email, or creates one. Role and name follow Identity on every sign-in. A person suspended locally stays out.
   */
  private async upsertUser(
    manager: import("typeorm").EntityManager,
    p: { tenantId: string; sub: string; email: string; name: string; role: UserRole; emailVerified: boolean },
  ): Promise<UserEntity> {
    const repo = manager.getRepository(UserEntity);
    let user = await repo.findOne({ where: { tenantId: p.tenantId, identitySub: p.sub } });

    if (!user && p.emailVerified) {
      const legacy = await repo
        .createQueryBuilder("u")
        .where("u.tenant_id = :t AND lower(u.email) = :e AND u.identity_sub IS NULL", { t: p.tenantId, e: p.email })
        .getOne();
      if (legacy) user = legacy;
    }

    if (user) {
      if (user.status === UserStatus.SUSPENDED) fail(ForbiddenException, "USER_SUSPENDED", "Your account is suspended in this organization.");
      user.identitySub = p.sub;
      user.email = p.email;
      user.fullName = p.name;
      user.role = p.role;
      user.status = UserStatus.ACTIVE;
      user.mustChangePassword = false;
      user.lastLoginAt = new Date();
      return repo.save(user);
    }

    return repo.save(
      repo.create({
        tenantId: p.tenantId,
        identitySub: p.sub,
        email: p.email,
        // Identity owns credentials. A random, never-disclosed hash keeps the legacy login from ever matching.
        passwordHash: await argon2.hash(randomToken(32)),
        fullName: p.name,
        role: p.role,
        status: UserStatus.ACTIVE,
        mfaEnabled: false,
        mustChangePassword: false,
        lastLoginAt: new Date(),
      }),
    );
  }
}
