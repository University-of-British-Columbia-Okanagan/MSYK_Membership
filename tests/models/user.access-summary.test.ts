import "tests/fixtures/user/setup";
import { db } from "~/utils/db.server";
import { getUserAccessSummary } from "~/models/user.server";

// memberships.tsx and membershipdetails.tsx return this to the browser; they
// used getUserById, which sent the password hash and the encrypted waiver PDF.
describe("getUserAccessSummary", () => {
  beforeEach(() => jest.clearAllMocks());

  it("selects only the level and revocation fields the membership pages read", async () => {
    (db.user.findUnique as jest.Mock).mockResolvedValue({ id: 1, roleLevel: 3 });

    await getUserAccessSummary(1);

    const { where, select } = (db.user.findUnique as jest.Mock).mock.calls[0][0];
    expect(where).toEqual({ id: 1 });
    expect(Object.keys(select).sort()).toEqual(
      [
        "allowLevel4",
        "id",
        "membershipRevokedAt",
        "membershipRevokedReason",
        "membershipStatus",
        "roleLevel",
      ].sort()
    );
    expect(select).not.toHaveProperty("password");
    expect(select).not.toHaveProperty("waiverSignature");
  });
});
