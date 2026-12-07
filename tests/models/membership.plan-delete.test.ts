import "tests/fixtures/membership/setup";

import { getMembershipMocks, resetMembershipMocks } from "tests/fixtures/membership/setup";
import type { MembershipDbMock } from "tests/fixtures/membership/setup";
import { clearAllMocks } from "tests/helpers/test-utils";
import {
  deleteMembershipPlan,
  getMembershipPlanMemberCount,
  MembershipPlanInUseError,
} from "~/models/membership.server";

// Deleting a plan cascades to every UserMembership and UserMembershipForm on it,
// erasing billing history and signed agreements, so any usage blocks it.
describe("deleteMembershipPlan", () => {
  let db: MembershipDbMock;

  beforeEach(() => {
    clearAllMocks();
    resetMembershipMocks();
    db = getMembershipMocks().db;
    db.userMembership.findMany.mockResolvedValue([]);
    db.userMembershipForm.findMany.mockResolvedValue([]);
    db.membershipPlan.findUnique.mockResolvedValue({ id: 7, stripeProductId: null });
    db.membershipPlan.delete.mockResolvedValue({ id: 7 });
  });

  it("deletes a plan nobody has ever held", async () => {
    await expect(deleteMembershipPlan(7)).resolves.toEqual({ success: true });
    expect(db.membershipPlan.delete).toHaveBeenCalledWith({ where: { id: 7 } });
  });

  it("refuses while members hold it, without deleting anything", async () => {
    db.userMembership.findMany.mockResolvedValue([{ userId: 1 }, { userId: 2 }]);

    const err = await deleteMembershipPlan(7).catch((e) => e);

    expect(err).toBeInstanceOf(MembershipPlanInUseError);
    expect(err.memberCount).toBe(2);
    expect(err.message).toContain("2 members have held it");
    expect(db.membershipPlan.delete).not.toHaveBeenCalled();
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("refuses when only past (inactive) memberships remain, since history would be lost", async () => {
    db.userMembership.findMany.mockResolvedValue([{ userId: 1 }]);
    await expect(deleteMembershipPlan(7)).rejects.toThrow("1 member has held it");
    expect(db.userMembership.findMany.mock.calls[0][0].where).toEqual({ membershipPlanId: 7 });
  });

  it("refuses when only signed agreement forms exist", async () => {
    db.userMembershipForm.findMany.mockResolvedValue([{ userId: 4 }]);
    await expect(deleteMembershipPlan(7)).rejects.toBeInstanceOf(MembershipPlanInUseError);
    expect(db.membershipPlan.delete).not.toHaveBeenCalled();
  });

  it("counts a member once across memberships and forms", async () => {
    db.userMembership.findMany.mockResolvedValue([{ userId: 1 }]);
    db.userMembershipForm.findMany.mockResolvedValue([{ userId: 1 }, { userId: 2 }]);
    expect(await getMembershipPlanMemberCount(7)).toBe(2);
  });
});
