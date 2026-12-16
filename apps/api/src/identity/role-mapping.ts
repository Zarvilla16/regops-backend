import { UserRole } from "@regops/shared";

/** Highest first. A user holds one role per application; if several arrive we use the highest. */
const PRECEDENCE: readonly UserRole[] = [
  UserRole.SUPER_ADMIN,
  UserRole.TENANT_ADMIN,
  UserRole.COMPLIANCE_OFFICER,
  UserRole.INVESTIGATOR,
  UserRole.VIEWER,
];

/**
 * SUPER_ADMIN can act as any tenant, but roles are granted in Identity by each organization's own admins. It is
 * therefore honoured only for the platform operator's organization. No platform organization configured means no
 * Identity user is a Super Admin (fail closed).
 */
export function roleAllowedForOrg(role: UserRole, orgId: string, platformOrgId: string): boolean {
  return role !== UserRole.SUPER_ADMIN || (platformOrgId.length > 0 && orgId === platformOrgId);
}

/**
 * Maps the token's `roles` claim, for a token issued for `orgId`, to a RegOps role. Unknown values are ignored; if nothing known remains the result
 * is null and the caller must refuse access (never fall back to a default role).
 */
export function pickRole(roles: unknown, orgId: string, platformOrgId: string): UserRole | null {
  if (!Array.isArray(roles)) return null;
  const known = new Set<string>(roles.filter((r): r is string => typeof r === "string"));
  return PRECEDENCE.find((role) => known.has(role) && roleAllowedForOrg(role, orgId, platformOrgId)) ?? null;
}
