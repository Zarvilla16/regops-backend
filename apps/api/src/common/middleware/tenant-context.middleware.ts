import { Inject, Injectable, Logger, NestMiddleware } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { NextFunction, Request, Response } from "express";
import { DataSource } from "typeorm";
import { AuthUserContext, UserRole } from "@regops/shared";
import { IDENTITY_CONFIG, IdentityConfig } from "../../identity/identity.config";
import { IdentitySessionService, IdentityUnavailableError } from "../../identity/identity-session.service";
import { SESSION_COOKIE, assertTrustedRequest, readCookie } from "../../identity/http-util";

const TENANT_OVERRIDE_HEADER = "x-tenant-override";
const TENANT_ID_HEADER = "x-tenant-id";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Routes an external caller can reach with no JWT at all (Backend Prompt
 * 4's webhook ingestion) â€” the only paths where this middleware trusts a
 * caller-supplied X-Tenant-Id header just enough to open a tenant-scoped
 * QueryRunner. See the docblock on `use()` for why this is safe.
 */
const UNAUTHENTICATED_TENANT_HEADER_ROUTES = ["/transactions/ingest"];

/**
 * Central multi-tenancy enforcement point. For every request:
 *  1. Decodes the access JWT (if present) to populate `req.user`.
 *
 *     NOTE: Nest's request pipeline runs middleware BEFORE guards, so
 *     `req.user` is not yet set by Passport/JwtAuthGuard at this point. This
 *     middleware performs its own (lightweight) verification so RLS context
 *     can be established up front; JwtAuthGuard still independently
 *     verifies the token again in the guard phase and is the one that
 *     actually rejects unauthenticated requests with 401. Verifying twice is
 *     redundant but keeps the two concerns (RLS context vs. route
 *     protection) cleanly separated.
 *  2. Resolves the "effective" tenant id for the request: normally the
 *     caller's own tenantId, unless the caller is SUPER_ADMIN and supplied
 *     X-Tenant-Override â€” this is the only path that may cross tenants.
 *  3. Opens one dedicated Postgres connection (QueryRunner) for the request,
 *     stamps `app.current_tenant_id` / `app.bypass_rls` via `set_config(..., true)`
 *     (transaction-local), and stores it on `req.queryRunner`. Every
 *     tenant-scoped repository call for this request MUST reuse this
 *     connection â€” pulling a fresh connection from the pool would carry no
 *     RLS context.
 *
 *     `set_config`'s third argument (`is_local`) only survives for the
 *     lifetime of an actual transaction â€” outside of one, Postgres commits
 *     and discards it as soon as that single statement finishes, so a later
 *     query on the very same connection would see it unset again. This
 *     middleware therefore opens the request's transaction here; services
 *     that open their own nested `startTransaction()`/`commitTransaction()`
 *     for atomic writes (see UsersService) safely become SAVEPOINTs within it
 *     (TypeORM tracks transaction depth), so this doesn't change their
 *     behavior. Session-level (`is_local = false`) was deliberately avoided:
 *     `release()` returns the underlying connection to the pg pool for reuse
 *     by a future, unrelated request, and a session-level setting would leak
 *     this request's tenant context into whatever picks up that connection
 *     next.
 *
 *     The transaction is committed by TransactionInterceptor, not here â€”
 *     that runs inside the interceptor chain, before Nest hands the response
 *     to Express, so a client never sees a success response for a write that
 *     hasn't actually committed. The `res.on("finish")` handler below is only
 *     a safety net for requests that never reach an interceptor at all (e.g.
 *     a path Express itself 404s with no matching controller): if the
 *     transaction is still open by the time the response finishes, something
 *     skipped it, so we roll back and release rather than leak the connection.
 */
@Injectable()
export class TenantContextMiddleware implements NestMiddleware {
  private readonly logger = new Logger(TenantContextMiddleware.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly identitySessions: IdentitySessionService,
    @Inject(IDENTITY_CONFIG) private readonly identityConfig: IdentityConfig,
  ) {}

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    let user = this.decodeUser(req);

    // No (valid) Bearer token: try the Obligrid Identity session cookie. It resolves to the same AuthUserContext, so
    // everything downstream (guards, roles, tenant isolation) is unchanged.
    if (!user && this.identityConfig.enabled) {
      const sessionCookie = readCookie(req, SESSION_COOKIE);
      if (sessionCookie) {
        try {
          // Cookie-authenticated writes must prove they came from our frontend (custom header + allowed Origin).
          if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) assertTrustedRequest(req, this.identityConfig.allowedOrigins);
          user = await this.identitySessions.resolve(sessionCookie);
          if (user) (req as any).authSource = "session";
        } catch (err) {
          if (err instanceof IdentityUnavailableError) {
            res.status(503).json({
              success: false,
              error: { code: "IDENTITY_UNAVAILABLE", message: "Sign-in service is unavailable. Try again shortly." },
            });
            return;
          }
          const status = (err as { getStatus?: () => number }).getStatus?.() ?? 500;
          res.status(status).json({ success: false, error: (err as { getResponse?: () => unknown }).getResponse?.() });
          return;
        }
      }
    }

    // Webhook ingestion (Backend Prompt 4) carries no JWT â€” the caller
    // authenticates via HMAC signature instead (WebhookSignatureGuard), which
    // runs in the guard phase, AFTER this middleware. Opening a queryRunner
    // here on the strength of an unverified X-Tenant-Id header grants no
    // access by itself: `req.user` stays unset (so JwtAuthGuard/RolesGuard
    // still reject anything requiring a real identity), and the guard that
    // actually protects this route re-derives the same tenant's stored
    // secret and 401s before the handler runs if the signature doesn't
    // match â€” exactly the same "middleware trusts a claim, the guard phase
    // verifies it" split already used for the JWT path above. Restricted to
    // an explicit route allowlist so an arbitrary request elsewhere can't
    // force a tenant-scoped DB connection open for free.
    //
    // req.originalUrl, not req.path: this middleware is mounted via
    // `forRoutes('*')`, which Express treats as a wildcard MOUNT PATH â€” like
    // any app.use(mountPath, fn), that makes req.path/req.url relative to the
    // (fully-matching) mount point, i.e. always "/" here. originalUrl is the
    // one property Express guarantees stays absolute regardless of mounting.
    const requestPath = req.originalUrl.split("?")[0];
    if (!user && UNAUTHENTICATED_TENANT_HEADER_ROUTES.includes(requestPath)) {
      const claimedTenantId = req.header(TENANT_ID_HEADER);
      if (claimedTenantId) {
        await this.openTenantScopedConnection(req, res, claimedTenantId, false);
      }
      next();
      return;
    }

    if (!user) {
      next();
      return;
    }

    (req as any).user = user;

    const overrideHeader = req.header(TENANT_OVERRIDE_HEADER);
    if (overrideHeader && !UUID_PATTERN.test(overrideHeader)) {
      res.status(400).json({
        success: false,
        error: { code: "INVALID_TENANT_OVERRIDE", message: `${TENANT_OVERRIDE_HEADER} must be a tenant UUID.` },
      });
      return;
    }
    const isSuperAdmin = user.role === UserRole.SUPER_ADMIN;
    const effectiveTenantId = isSuperAdmin && overrideHeader ? overrideHeader : user.tenantId;
    const bypassRls = isSuperAdmin && Boolean(overrideHeader);

    await this.openTenantScopedConnection(req, res, effectiveTenantId, bypassRls);
    next();
  }

  /**
   * Extracted so the webhook path (no JWT, no bypass) and the normal
   * authenticated path share the exact same connection-opening/rollback-net
   * logic rather than two copies drifting apart.
   */
  private async openTenantScopedConnection(
    req: Request,
    res: Response,
    effectiveTenantId: string,
    bypassRls: boolean,
  ): Promise<void> {
    (req as any).effectiveTenantId = effectiveTenantId;

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    await queryRunner.query(
      `SELECT set_config('app.current_tenant_id', $1, true), set_config('app.bypass_rls', $2, true)`,
      [effectiveTenantId, bypassRls ? "true" : "false"],
    );

    (req as any).queryRunner = queryRunner;
    res.on("finish", () => {
      void (async () => {
        try {
          if (queryRunner.isTransactionActive) {
            await queryRunner.rollbackTransaction();
          }
        } catch (err) {
          this.logger.error("Failed to roll back an unclaimed request transaction", err as Error);
        } finally {
          if (!queryRunner.isReleased) {
            await queryRunner.release();
          }
        }
      })();
    });
  }

  private decodeUser(req: Request): AuthUserContext | null {
    const header = req.header("authorization");
    if (!header?.startsWith("Bearer ")) {
      return null;
    }

    const token = header.slice("Bearer ".length);
    try {
      return this.jwtService.verify<AuthUserContext>(token, {
        secret: this.configService.get<string>("jwt.accessSecret"),
      });
    } catch {
      return null;
    }
  }
}
