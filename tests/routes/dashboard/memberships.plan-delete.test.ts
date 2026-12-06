import {
  getRoleUserAdminFixture,
  getRoleUserFixture,
} from "tests/fixtures/session/getRoleUser";

jest.mock("~/utils/session.server");
jest.mock("~/utils/email.server");
jest.mock("~/models/user.server");
jest.mock("~/logging/logger");
jest.mock("~/models/membership.server", () => {
  class MembershipPlanInUseError extends Error {
    constructor(public memberCount: number) {
      super(`This plan cannot be deleted because ${memberCount} members have held it.`);
    }
  }
  return {
    MembershipPlanInUseError,
    deleteMembershipPlan: jest.fn(),
    getMembershipPlans: jest.fn(),
    getUserMemberships: jest.fn(),
    cancelMembership: jest.fn(),
    getMembershipPlanById: jest.fn(),
  };
});

import { getRoleUser } from "~/utils/session.server";
import {
  deleteMembershipPlan,
  MembershipPlanInUseError,
} from "~/models/membership.server";
import { action } from "~/routes/dashboard/memberships";

const mockRoleUser = getRoleUser as jest.Mock;
const mockDelete = deleteMembershipPlan as jest.Mock;

const post = (fields: Record<string, string>) => {
  const body = new FormData();
  Object.entries(fields).forEach(([k, v]) => body.append(k, v));
  return action({
    request: new Request("http://localhost:5173/dashboard/memberships", { method: "POST", body }),
  } as any) as Promise<any>;
};

describe("memberships action: delete plan", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRoleUser.mockResolvedValue(getRoleUserAdminFixture);
  });

  // The card's hidden field says "pending"; a dismissed confirm dialog used to
  // post that and the plan was deleted before the value was checked.
  it.each([["pending"], [""]])(
    "deletes nothing when the confirmation is %p",
    async (confirmationDelete) => {
      const res = await post({ action: "delete", planId: "7", confirmationDelete });
      expect(mockDelete).not.toHaveBeenCalled();
      expect(res).toEqual({ error: "Deletion was not confirmed." });
    }
  );

  it("deletes a confirmed, unused plan and returns to the list", async () => {
    mockDelete.mockResolvedValue({ success: true });

    const res = (await post({ action: "delete", planId: "7", confirmationDelete: "confirmed" })) as Response;

    expect(mockDelete).toHaveBeenCalledWith(7);
    expect(res.headers.get("Location")).toBe("/dashboard/memberships");
  });

  it("explains why a plan with members cannot be deleted", async () => {
    mockDelete.mockRejectedValue(new MembershipPlanInUseError(3));

    const res = await post({ action: "delete", planId: "7", confirmationDelete: "confirmed" });

    expect(res).toEqual({ error: "This plan cannot be deleted because 3 members have held it." });
  });

  it("reports an unexpected failure", async () => {
    mockDelete.mockRejectedValue(new Error("db down"));
    const res = await post({ action: "delete", planId: "7", confirmationDelete: "confirmed" });
    expect(res).toEqual({ error: "Failed to delete membership plan." });
  });

  it("refuses non-admins without deleting", async () => {
    mockRoleUser.mockResolvedValue(getRoleUserFixture);

    const thrown = await post({ action: "delete", planId: "7", confirmationDelete: "confirmed" }).catch(
      (e) => e
    );

    expect(thrown).toBeInstanceOf(Response);
    expect((thrown as Response).status).toBe(419);
    expect(mockDelete).not.toHaveBeenCalled();
  });
});
