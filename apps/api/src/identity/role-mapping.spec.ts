import { UserRole } from "@regops/shared";
import { pickRole } from "./role-mapping";

describe("pickRole", () => {
  it("maps each known role", () => {
    expect(pickRole(["VIEWER"])).toBe(UserRole.VIEWER);
    expect(pickRole(["COMPLIANCE_OFFICER"])).toBe(UserRole.COMPLIANCE_OFFICER);
  });

  it("uses the highest when several arrive", () => {
    expect(pickRole(["VIEWER", "TENANT_ADMIN", "INVESTIGATOR"])).toBe(UserRole.TENANT_ADMIN);
  });

  it("ignores unknown roles and refuses when none are known", () => {
    expect(pickRole(["member", "owner"])).toBeNull();
    expect(pickRole(["member", "VIEWER"])).toBe(UserRole.VIEWER);
  });

  it("is case-sensitive: Identity's codes are uppercase", () => {
    expect(pickRole(["viewer"])).toBeNull();
  });

  it("refuses a missing or non-array claim", () => {
    expect(pickRole(undefined)).toBeNull();
    expect(pickRole("VIEWER")).toBeNull();
    expect(pickRole([])).toBeNull();
    expect(pickRole([1, null])).toBeNull();
  });
});