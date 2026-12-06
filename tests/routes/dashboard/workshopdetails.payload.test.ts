jest.mock("~/utils/session.server");
jest.mock("~/models/workshop.server");
jest.mock("~/models/admin.server");
jest.mock("~/utils/email.server");
jest.mock("~/logging/logger");

import { getUser, getRoleUser } from "~/utils/session.server";
import {
  getWorkshopWithPriceVariations,
  getWorkshopById,
  getWorkshopSummary,
  getWorkshopRegistrationCounts,
  checkUserRegistration,
  getUserCompletedPrerequisites,
  getUserWorkshopRegistrationInfo,
} from "~/models/workshop.server";
import { getWorkshopVisibilityDays } from "~/models/admin.server";
import { loader } from "~/routes/dashboard/workshopdetails";

const DAY = 86_400_000;
const occurrence = (id: number, inDays: number) => ({
  id,
  offerId: 1,
  status: "active",
  connectId: null,
  startDate: new Date(Date.now() + inDays * DAY),
  endDate: new Date(Date.now() + inDays * DAY + 7_200_000),
  userWorkshops: [{ userId: 99, paymentIntentId: "pi_someone_else", result: "pending" }],
});

const call = () =>
  loader({
    params: { id: "4" },
    request: new Request("http://localhost:5173/dashboard/workshops/4"),
  }) as Promise<any>;

// This page is public. It used to send every occurrence's registration rows,
// other members' ids and payment ids included, to anyone who opened it.
describe("workshopdetails loader payload", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getWorkshopWithPriceVariations as jest.Mock).mockResolvedValue({
      id: 4,
      name: "General Orientation",
      prerequisites: [7],
      occurrences: [occurrence(1, 3), occurrence(2, 10)],
    });
    (getWorkshopVisibilityDays as jest.Mock).mockResolvedValue(60);
    (getWorkshopRegistrationCounts as jest.Mock).mockResolvedValue({ totalRegistrations: 1 });
    (getWorkshopSummary as jest.Mock).mockResolvedValue({ id: 7, name: "Shop Safety" });
    (getUserCompletedPrerequisites as jest.Mock).mockResolvedValue([7]);
    (getUserWorkshopRegistrationInfo as jest.Mock).mockResolvedValue(null);
    (checkUserRegistration as jest.Mock).mockImplementation(async (_w, _u, occId) => ({
      registered: occId === 2,
      registeredAt: null,
      status: occId === 2 ? "pending" : undefined,
    }));
  });

  it("sends no registration rows to an anonymous visitor", async () => {
    (getUser as jest.Mock).mockResolvedValue(null);
    (getRoleUser as jest.Mock).mockResolvedValue(null);

    const data = await call();

    expect(data.workshop.occurrences).toHaveLength(2);
    data.workshop.occurrences.forEach((occ: any) => {
      expect(occ).not.toHaveProperty("userWorkshops");
      expect(occ.capacityInfo).toEqual({ totalRegistrations: 1 });
    });
    expect(JSON.stringify(data)).not.toContain("pi_someone_else");
  });

  it("still reports the signed-in member's own registration per occurrence", async () => {
    (getUser as jest.Mock).mockResolvedValue({ id: 5 });
    (getRoleUser as jest.Mock).mockResolvedValue({ userId: 5, roleId: 1, roleName: "User" });

    const data = await call();

    expect(data.registrations).toEqual({
      1: { registered: false, registeredAt: null, status: undefined },
      2: { registered: true, registeredAt: null, status: "pending" },
    });
  });

  it("names prerequisites without loading each prerequisite's sessions", async () => {
    (getUser as jest.Mock).mockResolvedValue({ id: 5 });
    (getRoleUser as jest.Mock).mockResolvedValue({ userId: 5, roleId: 1, roleName: "User" });

    const data = await call();

    expect(data.prerequisiteWorkshops).toEqual([{ id: 7, name: "Shop Safety", completed: true }]);
    expect(getWorkshopSummary).toHaveBeenCalledWith(7);
    expect(getWorkshopById).not.toHaveBeenCalled();
  });
});
