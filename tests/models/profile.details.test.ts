jest.mock("~/utils/db.server", () => ({
  db: {
    user: { findUnique: jest.fn() },
    userMembership: { findFirst: jest.fn() },
    userPaymentInformation: { findFirst: jest.fn() },
  },
}));
jest.mock("~/utils/session.server", () => ({ getUserId: jest.fn() }));

import { db } from "~/utils/db.server";
import { getUserId } from "~/utils/session.server";
import { getProfileDetails } from "~/models/profile.server";

const mockDb = db as any;
const request = new Request("http://localhost:5173/dashboard/profile");

const user = (overrides: Record<string, unknown> = {}) => ({
  firstName: "Ada",
  lastName: "Lovelace",
  avatarUrl: null,
  email: "ada@example.com",
  phone: "867-555-0100",
  emergencyContactName: "Charles",
  emergencyContactPhone: "867-555-0199",
  emergencyContactEmail: "charles@example.com",
  waiverSignature: "U2FsdGVkX1" + "x".repeat(5000),
  allowLevel4: false,
  membershipStatus: "active",
  userMembershipForms: [],
  ...overrides,
});

// The profile page only needs to know whether to offer a download; the
// encrypted PDFs themselves are hundreds of KB and must not reach the browser.
describe("getProfileDetails document flags", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getUserId as jest.Mock).mockResolvedValue("1");
    mockDb.userMembership.findFirst.mockResolvedValue(null);
    mockDb.userPaymentInformation.findFirst.mockResolvedValue(null);
  });

  it("flags a real waiver as downloadable without returning it", async () => {
    mockDb.user.findUnique.mockResolvedValue(user());

    const profile = await getProfileDetails(request);

    expect(profile!.hasDownloadableWaiver).toBe(true);
    expect(JSON.stringify(profile)).not.toContain("U2FsdGVkX1");
    expect(profile).not.toHaveProperty("waiverSignature");
  });

  it.each([
    ["missing", null],
    ["the seeded placeholder", "Placeholder waiver"],
  ])("does not offer a download when the waiver is %s", async (_label, waiverSignature) => {
    mockDb.user.findUnique.mockResolvedValue(user({ waiverSignature }));
    expect((await getProfileDetails(request))!.hasDownloadableWaiver).toBe(false);
  });

  it("replaces each agreement document with a flag", async () => {
    mockDb.user.findUnique.mockResolvedValue(
      user({
        userMembershipForms: [
          { id: 1, status: "active", agreementSignature: "U2FsdGVkX1abc", membershipPlan: { id: 2, title: "Member", needAdminPermission: false } },
          { id: 2, status: "active", agreementSignature: null, membershipPlan: { id: 3, title: "24/7", needAdminPermission: true } },
        ],
      })
    );

    const forms = (await getProfileDetails(request))!.userMembershipForms!;

    expect(forms.map((f) => f.hasAgreement)).toEqual([true, false]);
    expect(forms[0]).not.toHaveProperty("agreementSignature");
    expect(forms[0].membershipPlan.title).toBe("Member");
  });

  it("still returns the fields the page shows", async () => {
    mockDb.user.findUnique.mockResolvedValue(user());
    expect(await getProfileDetails(request)).toEqual(
      expect.objectContaining({
        name: "Ada Lovelace",
        email: "ada@example.com",
        emergencyContactName: "Charles",
        emergencyContactPhone: "867-555-0199",
        emergencyContactEmail: "charles@example.com",
      })
    );
  });
});
