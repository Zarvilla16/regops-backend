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
 * Maps the token's `roles` claim to a RegOps role. Unknown values are ignored; if nothing known remains the result
 * is null and the caller must refuse access (never fall back to a default role).
 */
export function pickRole(roles: unknown): UserRole | null {
  if (!Array.isArray(roles)) return null;
  const known = new Set<string>(roles.filter((r): r is string => typeof r === "string"));
  return PRECEDENCE.find((role) => known.has(role)) ?? null;
}
