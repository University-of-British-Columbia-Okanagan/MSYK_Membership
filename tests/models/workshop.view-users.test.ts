import "tests/fixtures/workshop/setup";
import { getWorkshopMocks } from "tests/fixtures/workshop/setup";
import { clearAllMocks } from "tests/helpers/test-utils";
import {
  getUserWorkshopRegistrationsByWorkshopId,
  getWorkshopSummary,
  getWorkshopSessionInputs,
  getActiveOccurrenceIdsByUser,
  getWorkshopOccurrencesByConnectIds,
} from "~/models/workshop.server";

// The View Users page downloaded ~50 MB in production because each registration
// carried its user's full row, encrypted waiver PDF included. These pin the
// narrow shapes that replaced it.
describe("workshop.server - View Users queries", () => {
  let db: any;

  beforeEach(() => {
    clearAllMocks();
    db = getWorkshopMocks().db;
  });

  describe("getUserWorkshopRegistrationsByWorkshopId", () => {
    it("selects only the user fields the page shows, never the waiver or password", async () => {
      db.userWorkshop.findMany.mockResolvedValue([]);

      await getUserWorkshopRegistrationsByWorkshopId(4);

      const args = db.userWorkshop.findMany.mock.calls[0][0];
      expect(args).not.toHaveProperty("include");
      expect(args.select.user).toEqual({
        select: { id: true, firstName: true, lastName: true, email: true },
      });
      expect(args.select.workshop).toEqual({ select: { id: true, name: true, type: true } });
      expect(args.select.priceVariation).toEqual({
        select: { id: true, name: true, price: true, description: true },
      });
      // Every field the page reads is still there.
      for (const field of ["id", "result", "date", "paymentIntentId", "occurrenceId", "userId"]) {
        expect(args.select[field]).toBe(true);
      }
    });

    it("loads every session when no filter is given, as before", async () => {
      db.userWorkshop.findMany.mockResolvedValue([]);

      await getUserWorkshopRegistrationsByWorkshopId(4);

      expect(db.userWorkshop.findMany.mock.calls[0][0].where).toEqual({
        occurrence: { workshopId: 4 },
      });
    });

    it("limits to one session's occurrences when asked", async () => {
      db.userWorkshop.findMany.mockResolvedValue([]);

      await getUserWorkshopRegistrationsByWorkshopId(4, { occurrenceIds: [11, 12] });

      expect(db.userWorkshop.findMany.mock.calls[0][0].where).toEqual({
        occurrence: { workshopId: 4 },
        occurrenceId: { in: [11, 12] },
      });
    });

    it("returns no rows for an empty session filter instead of every row", async () => {
      db.userWorkshop.findMany.mockResolvedValue([]);

      await getUserWorkshopRegistrationsByWorkshopId(4, { occurrenceIds: [] });

      expect(db.userWorkshop.findMany.mock.calls[0][0].where.occurrenceId).toEqual({ in: [] });
    });
  });

  describe("getWorkshopSummary", () => {
    it("loads the workshop's own fields only, no occurrences or registrations", async () => {
      db.workshop.findUnique.mockResolvedValue({ id: 4, name: "General Orientation" });

      const result = await getWorkshopSummary(4);

      expect(result).toEqual({ id: 4, name: "General Orientation" });
      expect(db.workshop.findUnique).toHaveBeenCalledWith({
        where: { id: 4 },
        select: { id: true, name: true, type: true, capacity: true, price: true },
      });
    });
  });

  describe("getWorkshopSessionInputs", () => {
    it("loads occurrences and only non-cancelled registrations as id pairs", async () => {
      db.workshopOccurrence.findMany.mockResolvedValue([{ id: 1 }]);
      db.userWorkshop.findMany.mockResolvedValue([{ occurrenceId: 1, userId: 5 }]);

      const result = await getWorkshopSessionInputs(4);

      expect(result).toEqual({
        occurrences: [{ id: 1 }],
        registrations: [{ occurrenceId: 1, userId: 5 }],
      });
      expect(db.userWorkshop.findMany).toHaveBeenCalledWith({
        where: { workshopId: 4, result: { not: "cancelled" } },
        select: { occurrenceId: true, userId: true },
      });
    });
  });

  describe("getActiveOccurrenceIdsByUser", () => {
    it("groups each user's non-cancelled occurrences", async () => {
      db.userWorkshop.findMany.mockResolvedValue([
        { userId: 5, occurrenceId: 1 },
        { userId: 5, occurrenceId: 2 },
        { userId: 6, occurrenceId: 2 },
      ]);

      const result = await getActiveOccurrenceIdsByUser(4, [5, 6]);

      expect(result).toEqual({ 5: [1, 2], 6: [2] });
      expect(db.userWorkshop.findMany.mock.calls[0][0].where).toEqual({
        workshopId: 4,
        userId: { in: [5, 6] },
        result: { not: "cancelled" },
      });
    });

    it("skips the query when no users are on screen", async () => {
      expect(await getActiveOccurrenceIdsByUser(4, [])).toEqual({});
      expect(db.userWorkshop.findMany).not.toHaveBeenCalled();
    });
  });

  describe("getWorkshopOccurrencesByConnectIds", () => {
    it("fetches many series in one query and keys them by workshop and connectId", async () => {
      db.workshopOccurrence.findMany.mockResolvedValue([
        { id: 1, workshopId: 4, connectId: 7 },
        { id: 2, workshopId: 4, connectId: 7 },
        { id: 3, workshopId: 9, connectId: 7 },
      ]);

      const result = await getWorkshopOccurrencesByConnectIds([
        { workshopId: 4, connectId: 7 },
        { workshopId: 9, connectId: 7 },
      ]);

      expect(db.workshopOccurrence.findMany).toHaveBeenCalledTimes(1);
      expect(result.get("4:7")!.map((o: any) => o.id)).toEqual([1, 2]);
      expect(result.get("9:7")!.map((o: any) => o.id)).toEqual([3]);
    });

    it("does not query for an empty list", async () => {
      expect((await getWorkshopOccurrencesByConnectIds([])).size).toBe(0);
      expect(db.workshopOccurrence.findMany).not.toHaveBeenCalled();
    });
  });
});
