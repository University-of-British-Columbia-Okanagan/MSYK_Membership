import {
  deriveRoleLevel,
  ROLE_LEVEL_USER_SELECT,
  ROLE_LEVEL_MEMBERSHIP_STATUSES,
} from "~/utils/role-level-rules";

const plan = (needAdminPermission = false) => ({ membershipPlan: { needAdminPermission } });

describe("deriveRoleLevel", () => {
  it.each([
    ["registered only", { allowLevel4: false, userWorkshops: [], userMemberships: [] }, 1],
    ["membership without orientation stays 1", { allowLevel4: true, userWorkshops: [], userMemberships: [plan(true)] }, 1],
    ["passed orientation", { allowLevel4: false, userWorkshops: [{}], userMemberships: [] }, 2],
    ["orientation + membership", { allowLevel4: false, userWorkshops: [{}], userMemberships: [plan()] }, 3],
    ["admin-permission plan without allowLevel4", { allowLevel4: false, userWorkshops: [{}], userMemberships: [plan(true)] }, 3],
    ["allowLevel4 without an admin-permission plan", { allowLevel4: true, userWorkshops: [{}], userMemberships: [plan()] }, 3],
    ["orientation + admin-permission plan + allowLevel4", { allowLevel4: true, userWorkshops: [{}], userMemberships: [plan(), plan(true)] }, 4],
  ])("%s", (_label, user, expected) => {
    expect(deriveRoleLevel(user)).toBe(expected);
  });
});

describe("ROLE_LEVEL_USER_SELECT", () => {
  it("counts only passed orientations, case-insensitively", () => {
    expect(ROLE_LEVEL_USER_SELECT.userWorkshops.where).toEqual({
      result: { equals: "passed", mode: "insensitive" },
      workshop: { type: { equals: "orientation", mode: "insensitive" } },
    });
  });

  it("counts memberships still in their paid term, never inactive or revoked ones", () => {
    expect(ROLE_LEVEL_MEMBERSHIP_STATUSES).toEqual(["active", "ending", "cancelled"]);
    expect(ROLE_LEVEL_MEMBERSHIP_STATUSES).not.toContain("inactive");
    expect(ROLE_LEVEL_MEMBERSHIP_STATUSES).not.toContain("revoked");
  });

  it("never selects the waiver or password", () => {
    expect(ROLE_LEVEL_USER_SELECT).not.toHaveProperty("waiverSignature");
    expect(ROLE_LEVEL_USER_SELECT).not.toHaveProperty("password");
  });
});
