import { AuthSessionEntity, TenantEntity } from "@regops/db";
import { TenantStatus } from "@regops/shared";
import { IdentityConfig } from "./identity.config";
import { IdentitySessionService } from "./identity-session.service";
import { OidcClient } from "./oidc.client";
import { encryptSecret } from "./secret-box";

const key = Buffer.alloc(32, 7);
const cfg = { encryptionKey: key, idleMs: 3_600_000, maxAgeMs: 86_400_000, platformOrgId: "orgn_platform" } as IdentityConfig;

function row(overrides: Partial<AuthSessionEntity>): AuthSessionEntity {
  return {
    id: "s1",
    userId: "u1",
    tenantId: "t1",
    identitySub: "user_1",
    identityOrgId: "orgn_bank",
    email: "a@bank.test",
    role: "TENANT_ADMIN",
    accessTokenEnc: encryptSecret(key, "access"),
    refreshTokenEnc: encryptSecret(key, "refresh"),
    idTokenEnc: null,
    accessExpiresAt: new Date(Date.now() + 300_000),
    lastUsedAt: new Date(),
    createdAt: new Date(),
    ...overrides,
  } as AuthSessionEntity;
}

function setup(stored: AuthSessionEntity, refreshedRoles: string[] = []) {
  const repo = { findOne: jest.fn().mockResolvedValue(stored), delete: jest.fn(), update: jest.fn() };
  const manager = {
    findOne: jest.fn(async (entity: unknown) => (entity === TenantEntity ? { id: "t1", status: TenantStatus.ACTIVE } : stored)),
    delete: jest.fn(),
    save: jest.fn(),
    query: jest.fn(),
  };
  const dataSource = {
    getRepository: () => repo,
    transaction: (fn: (m: typeof manager) => unknown) => fn(manager),
  };
  const oidc = {
    primeKeys: jest.fn(),
    refresh: jest.fn().mockResolvedValue({ accessToken: "a2", refreshToken: "r2", idToken: null, expiresIn: 300 }),
    verifyAccessToken: jest.fn().mockReturnValue({ sub: "user_1", org_id: stored.identityOrgId, roles: refreshedRoles }),
  };
  const service = new IdentitySessionService(cfg, dataSource as never, oidc as unknown as OidcClient);
  return { service, repo, manager };
}

describe("IdentitySessionService: SUPER_ADMIN scoping", () => {
  it("serves a Super Admin session from the platform organization", async () => {
    const { service } = setup(row({ role: "SUPER_ADMIN", identityOrgId: "orgn_platform" }));
    await expect(service.resolve("cookie")).resolves.toMatchObject({ role: "SUPER_ADMIN" });
  });

  it("kills a Super Admin session that belongs to a customer organization", async () => {
    const { service, repo } = setup(row({ role: "SUPER_ADMIN" }));
    await expect(service.resolve("cookie")).resolves.toBeNull();
    expect(repo.delete).toHaveBeenCalledWith({ id: "s1" });
  });

  it("ends the session when a customer user is promoted to SUPER_ADMIN at refresh", async () => {
    const { service, manager } = setup(row({ accessExpiresAt: new Date() }), ["SUPER_ADMIN"]);
    await expect(service.resolve("cookie")).resolves.toBeNull();
    expect(manager.delete).toHaveBeenCalledWith(AuthSessionEntity, { id: "s1" });
    expect(manager.save).not.toHaveBeenCalled();
  });

  it("still refreshes an ordinary customer role", async () => {
    const { service } = setup(row({ accessExpiresAt: new Date() }), ["COMPLIANCE_OFFICER"]);
    await expect(service.resolve("cookie")).resolves.toMatchObject({ role: "COMPLIANCE_OFFICER" });
  });
});