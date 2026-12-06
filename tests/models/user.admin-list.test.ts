import "tests/fixtures/user/setup";
import { db } from "~/utils/db.server";
import { getAllUsersWithVolunteerStatus, getUserIdsWithWaiver } from "~/models/user.server";

const mockDb = db as any;

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 7,
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  phone: "867-555-0100",
  emergencyContactName: "Charles",
  emergencyContactPhone: "867-555-0199",
  emergencyContactEmail: "charles@example.com",
  roleLevel: 2,
  allowLevel4: false,
  roleUserId: 1,
  membershipStatus: "active",
  roleUser: { name: "User" },
  volunteers: [],
  userMemberships: [],
  userWorkshops: [
    {
      result: "passed",
      workshop: { id: 4, name: "General Orientation" },
      occurrence: { id: 1, startDate: "2026-11-01T18:00:00Z", endDate: "2026-11-01T20:00:00Z", connectId: null },
    },
  ],
  ...overrides,
});

describe("getAllUsersWithVolunteerStatus (Admin Settings → Users)", () => {
  beforeEach(() => jest.clearAllMocks());

  it("selects emergency contacts and orientation registrations, never the waiver or password", async () => {
    mockDb.user.findMany.mockResolvedValue([]);
    mockDb.$queryRaw.mockResolvedValue([]);

    await getAllUsersWithVolunteerStatus();

    const { select } = mockDb.user.findMany.mock.calls[0][0];
    expect(select).toEqual(
      expect.objectContaining({
        guardianName: true,
        emergencyContactName: true,
        emergencyContactPhone: true,
        emergencyContactEmail: true,
      })
    );
    expect(select).not.toHaveProperty("waiverSignature");
    expect(select).not.toHaveProperty("password");
    expect(select.userWorkshops.where).toEqual({
      workshop: { type: { equals: "orientation", mode: "insensitive" } },
    });
  });

  it("adds the waiver flag and the grouped orientation history to each user", async () => {
    mockDb.user.findMany.mockResolvedValue([row(), row({ id: 8, userWorkshops: [] })]);
    mockDb.$queryRaw.mockResolvedValue([{ id: 7 }]);

    const [ada, other] = await getAllUsersWithVolunteerStatus();

    expect(ada.hasWaiver).toBe(true);
    expect(other.hasWaiver).toBe(false);
    expect(ada.orientationHistory).toEqual([
      expect.objectContaining({ workshopName: "General Orientation", status: "passed", days: 1 }),
    ]);
    expect(other.orientationHistory).toEqual([]);
    expect(ada).not.toHaveProperty("userWorkshops");
    expect(ada.emergencyContactEmail).toBe("charles@example.com");
  });
});

describe("getUserIdsWithWaiver", () => {
  it("decides in SQL from the start of the column, so no PDF is loaded", async () => {
    mockDb.$queryRaw.mockResolvedValue([{ id: 3 }, { id: 9 }]);

    const ids = await getUserIdsWithWaiver();

    expect([...ids]).toEqual([3, 9]);
    const sql = (mockDb.$queryRaw.mock.calls[0][0] as TemplateStringsArray).join("?");
    expect(sql).toContain('"waiverSignature" IS NOT NULL');
    expect(sql).toContain("left(\"waiverSignature\", 64)");
    expect(sql).toContain("Placeholder");
  });
});
