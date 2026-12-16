import { UserRole } from "@regops/shared";
import { pickRole, roleAllowedForOrg } from "./role-mapping";

const PLATFORM = "orgn_platform";
const BANK = "orgn_bank";
const pick = (roles: unknown, org = BANK) => pickRole(roles, org, PLATFORM);

describe("pickRole", () => {
  it("maps each known role", () => {
    expect(pick(["VIEWER"])).toBe(UserRole.VIEWER);
    expect(pick(["COMPLIANCE_OFFICER"])).toBe(UserRole.COMPLIANCE_OFFICER);
  });

  it("uses the highest when several arrive", () => {
    expect(pick(["VIEWER", "TENANT_ADMIN", "INVESTIGATOR"])).toBe(UserRole.TENANT_ADMIN);
  });

  it("ignores unknown roles and refuses when none are known", () => {
    expect(pick(["member", "owner"])).toBeNull();
    expect(pick(["member", "VIEWER"])).toBe(UserRole.VIEWER);
  });

  it("is case-sensitive: Identity's codes are uppercase", () => {
    expect(pick(["viewer"])).toBeNull();
  });

  it("refuses a missing or non-array claim", () => {
    expect(pick(undefined)).toBeNull();
    expect(pick("VIEWER")).toBeNull();
    expect(pick([])).toBeNull();
    expect(pick([1, null])).toBeNull();
  });
});

describe("SUPER_ADMIN scoping", () => {
  it("is granted to the platform organization", () => {
    expect(pick(["SUPER_ADMIN"], PLATFORM)).toBe(UserRole.SUPER_ADMIN);
  });

  it("is refused from a customer organization", () => {
    expect(pick(["SUPER_ADMIN"], BANK)).toBeNull();
  });

  it("does not lift a customer's user above their other roles", () => {
    expect(pick(["SUPER_ADMIN", "VIEWER"], BANK)).toBe(UserRole.VIEWER);
  });

  it("is refused from everyone when no platform organization is configured", () => {
    expect(pickRole(["SUPER_ADMIN"], PLATFORM, "")).toBeNull();
    expect(pickRole(["SUPER_ADMIN"], "", "")).toBeNull();
  });

  it("leaves the other roles unaffected by the platform setting", () => {
    expect(pickRole(["TENANT_ADMIN"], BANK, "")).toBe(UserRole.TENANT_ADMIN);
    expect(roleAllowedForOrg(UserRole.TENANT_ADMIN, BANK, "")).toBe(true);
  });
});