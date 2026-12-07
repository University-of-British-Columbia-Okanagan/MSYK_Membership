import "tests/fixtures/workshop/setup";
import { getWorkshopMocks } from "tests/fixtures/workshop/setup";
import { clearAllMocks } from "tests/helpers/test-utils";
import {
  createMockWorkshop,
  createMockOccurrence,
  createMockUserWorkshop,
  createMockMultiDayWorkshop,
} from "tests/fixtures/workshop/workshops";
import {
  registerForWorkshop,
  checkUserRegistration,
  registerUserForAllOccurrences,
  updateRegistrationResult,
  updateMultipleRegistrations,
  getUserCompletedPrerequisites,
  getUserCompletedOrientations,
} from "~/models/workshop.server";

describe("workshop.server - Registration", () => {
  let db: any;

  beforeEach(() => {
    clearAllMocks();
    const mocks = getWorkshopMocks();
    db = mocks.db;
  });

  describe("registerForWorkshop", () => {
    it("should register user for workshop", async () => {
      const mockOccurrence = createMockOccurrence();
      const mockWorkshop = createMockWorkshop({
        occurrences: [mockOccurrence],
      });

      db.workshop.findUnique.mockResolvedValue(mockWorkshop);
      db.workshopOccurrence.findFirst.mockResolvedValue(mockOccurrence);
      db.userWorkshop.findFirst.mockResolvedValue(null);
      db.userWorkshop.create.mockResolvedValue(
        createMockUserWorkshop({ userId: 1, workshopId: 1, occurrenceId: 1 })
      );

      const result = await registerForWorkshop(1, 1, 1);

      expect(result.success).toBe(true);
      expect(result.workshopName).toBe("Test Workshop");
      expect(db.userWorkshop.create).toHaveBeenCalledWith({
        data: {
          userId: 1,
          workshopId: 1,
          occurrenceId: 1,
          priceVariationId: undefined,
          result: "passed",
        },
      });
    });

    it("should set result to pending for orientation workshops", async () => {
      const mockOccurrence = createMockOccurrence();
      const mockWorkshop = createMockWorkshop({
        type: "orientation",
        name: "Orientation",
        occurrences: [mockOccurrence],
      });

      db.workshop.findUnique.mockResolvedValue(mockWorkshop);
      db.workshopOccurrence.findFirst.mockResolvedValue(mockOccurrence);
      db.userWorkshop.findFirst.mockResolvedValue(null);
      db.userWorkshop.create.mockResolvedValue({});

      await registerForWorkshop(1, 1, 1);

      expect(db.userWorkshop.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          result: "pending",
        }),
      });
    });

    it("should update existing cancelled registration", async () => {
      const mockOccurrence = createMockOccurrence();
      const mockWorkshop = createMockWorkshop({
        occurrences: [mockOccurrence],
      });
      const existingRegistration = createMockUserWorkshop({ result: "cancelled" });

      db.workshop.findUnique.mockResolvedValue(mockWorkshop);
      db.workshopOccurrence.findFirst.mockResolvedValue(mockOccurrence);
      db.userWorkshop.findFirst.mockResolvedValue(existingRegistration);
      db.userWorkshop.update.mockResolvedValue({});

      await registerForWorkshop(1, 1, 1);

      expect(db.userWorkshop.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: expect.objectContaining({
          result: "passed",
          date: expect.any(Date),
        }),
      });
    });

    it("should throw error when workshop is at capacity", async () => {
      const mockWorkshop = createMockWorkshop({
        capacity: 10,
        occurrences: [
          createMockOccurrence({
            userWorkshops: new Array(10).fill({ result: "passed" }),
          }),
        ],
      });

      db.workshop.findUnique.mockResolvedValue(mockWorkshop);
      db.workshopOccurrence.findFirst.mockResolvedValue({ id: 1 });

      await expect(registerForWorkshop(1, 1, 1)).rejects.toThrow(
        "Workshop is full"
      );
    });
  });

  describe("checkUserRegistration", () => {
    it("should return registration status", async () => {
      const mockRegistration = createMockUserWorkshop({ result: "passed" });

      db.userWorkshop.findFirst.mockResolvedValue(mockRegistration);

      const result = await checkUserRegistration(1, 1, 1);

      expect(result.registered).toBe(true);
      expect(result.status).toBe("passed");
    });

    it("should return cancelled status for cancelled registrations", async () => {
      const mockRegistration = createMockUserWorkshop({ result: "cancelled" });

      db.userWorkshop.findFirst.mockResolvedValue(mockRegistration);

      const result = await checkUserRegistration(1, 1, 1);

      expect(result.registered).toBe(true);
      expect(result.status).toBe("cancelled");
    });

    it("should return false when user is not registered", async () => {
      db.userWorkshop.findFirst.mockResolvedValue(null);

      const result = await checkUserRegistration(1, 1, 1);

      expect(result.registered).toBe(false);
      expect(result.registeredAt).toBeNull();
    });
  });

  describe("registerUserForAllOccurrences", () => {
    it("should register user for all occurrences in multi-day workshop", async () => {
      const mockOccurrences = [
        createMockOccurrence({ id: 1 }),
        createMockOccurrence({ id: 2 }),
      ];
      const mockWorkshop = createMockMultiDayWorkshop(2, 1);

      db.workshopOccurrence.findMany.mockResolvedValue(mockOccurrences);
      db.workshop.findUnique.mockResolvedValue(mockWorkshop);
      db.userWorkshop.findFirst.mockResolvedValue(null);
      db.userWorkshop.create.mockResolvedValue({});

      const result = await registerUserForAllOccurrences(1, 1, 1);

      expect(result.success).toBe(true);
      expect(db.userWorkshop.create).toHaveBeenCalledTimes(2);
    });

    it("should throw error when no occurrences found", async () => {
      db.workshopOccurrence.findMany.mockResolvedValue([]);

      await expect(registerUserForAllOccurrences(1, 1, 1)).rejects.toThrow(
        "No occurrences found for this workshop"
      );
    });

    it("should skip already registered occurrences", async () => {
      const mockOccurrences = [
        createMockOccurrence({ id: 1 }),
        createMockOccurrence({ id: 2 }),
      ];
      const mockWorkshop = createMockMultiDayWorkshop(2, 1);

      db.workshopOccurrence.findMany.mockResolvedValue(mockOccurrences);
      db.workshop.findUnique.mockResolvedValue(mockWorkshop);
      db.userWorkshop.findFirst
        .mockResolvedValueOnce({ result: "passed" })
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);
      db.userWorkshop.create.mockResolvedValue({});

      const result = await registerUserForAllOccurrences(1, 1, 1);

      expect(result.success).toBe(true);
      expect(db.userWorkshop.create).toHaveBeenCalledTimes(1);
    });
  });

  // Levels come from the shared rule in app/utils/role-level-rules.ts, applied by
  // recomputeUserRoleLevel(): the row the user.findUnique mock returns is what
  // ROLE_LEVEL_USER_SELECT would load (passed orientations, current memberships).
  const roleRow = (overrides: Record<string, unknown> = {}) => ({
    id: 1,
    roleLevel: 1,
    allowLevel4: false,
    userWorkshops: [{ id: 10 }],
    userMemberships: [],
    ...overrides,
  });
  const member = (needAdminPermission = false) => ({
    membershipPlan: { needAdminPermission },
  });

  describe("updateRegistrationResult", () => {
    const orientationReg = { id: 1, workshop: { type: "orientation" }, user: { id: 1 } };

    it("raises a passed orientation with a current membership to level 3 and syncs door access", async () => {
      const { syncUserDoorAccess } = require("~/services/access-control-sync.server");
      db.userWorkshop.update.mockResolvedValue(orientationReg);
      db.user.findUnique.mockResolvedValue(roleRow({ userMemberships: [member()] }));

      await updateRegistrationResult(1, "passed");

      expect(db.user.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { roleLevel: 3 } });
      expect(syncUserDoorAccess).toHaveBeenCalledWith(1);
    });

    it("sets level 2 for a passed orientation without a membership", async () => {
      db.userWorkshop.update.mockResolvedValue(orientationReg);
      db.user.findUnique.mockResolvedValue(roleRow());

      await updateRegistrationResult(1, "passed");

      expect(db.user.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { roleLevel: 2 } });
    });

    it("drops to level 1 when no orientation remains passed", async () => {
      db.userWorkshop.update.mockResolvedValue(orientationReg);
      db.user.findUnique.mockResolvedValue(roleRow({ roleLevel: 3, userWorkshops: [] }));

      await updateRegistrationResult(1, "failed");

      expect(db.user.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { roleLevel: 1 } });
    });

    it("only counts active, ending and cancelled memberships (an inactive one no longer gives level 3)", async () => {
      db.userWorkshop.update.mockResolvedValue(orientationReg);
      // The query filters inactive memberships out, so the row arrives with none.
      db.user.findUnique.mockResolvedValue(roleRow());

      await updateRegistrationResult(1, "passed");

      const select = db.user.findUnique.mock.calls[0][0].select;
      expect(select.userMemberships.where).toEqual({
        status: { in: ["active", "ending", "cancelled"] },
      });
      expect(db.user.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { roleLevel: 2 } });
    });

    it("grants level 4 with an admin-permission plan and allowLevel4", async () => {
      db.userWorkshop.update.mockResolvedValue(orientationReg);
      db.user.findUnique.mockResolvedValue(
        roleRow({ roleLevel: 2, allowLevel4: true, userMemberships: [member(true)] })
      );

      await updateRegistrationResult(1, "passed");

      expect(db.user.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { roleLevel: 4 } });
    });

    it("writes nothing and skips the door sync when the level is already right", async () => {
      const { syncUserDoorAccess } = require("~/services/access-control-sync.server");
      db.userWorkshop.update.mockResolvedValue(orientationReg);
      db.user.findUnique.mockResolvedValue(roleRow({ roleLevel: 2 }));

      await updateRegistrationResult(1, "passed");

      expect(db.user.update).not.toHaveBeenCalled();
      expect(syncUserDoorAccess).not.toHaveBeenCalled();
    });

    it("does not touch the level for non-orientation workshops", async () => {
      db.userWorkshop.update.mockResolvedValue({
        id: 1,
        workshop: { type: "workshop" },
        user: { id: 1 },
      });

      await updateRegistrationResult(1, "passed");

      expect(db.user.findUnique).not.toHaveBeenCalled();
      expect(db.user.update).not.toHaveBeenCalled();
    });

    it("never loads the full user row (waiver, password)", async () => {
      db.userWorkshop.update.mockResolvedValue(orientationReg);
      db.user.findUnique.mockResolvedValue(roleRow({ roleLevel: 2 }));

      await updateRegistrationResult(1, "passed");

      const include = db.userWorkshop.update.mock.calls[0][0].include;
      expect(include.user).toEqual({
        select: { id: true, firstName: true, lastName: true, email: true, roleLevel: true },
      });
    });
  });

  describe("updateMultipleRegistrations", () => {
    it("updates every registration and recomputes each orientation user once", async () => {
      db.userWorkshop.updateMany.mockResolvedValue({ count: 3 });
      db.userWorkshop.findMany.mockResolvedValue([
        { userId: 1, workshop: { type: "orientation" } },
        { userId: 1, workshop: { type: "orientation" } },
        { userId: 2, workshop: { type: "workshop" } },
      ]);
      db.user.findUnique.mockResolvedValue(roleRow());

      const result = await updateMultipleRegistrations([1, 2, 3], "passed");

      expect(result).toEqual({ count: 3 });
      expect(db.userWorkshop.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [1, 2, 3] } },
        data: { result: "passed" },
      });
      expect(db.user.findUnique).toHaveBeenCalledTimes(1);
      expect(db.user.findUnique.mock.calls[0][0].where).toEqual({ id: 1 });
      expect(db.user.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { roleLevel: 2 } });
    });
  });

  describe("getUserCompletedPrerequisites", () => {
    it("should return completed prerequisite workshop IDs", async () => {
      const mockWorkshop = createMockWorkshop({
        prerequisites: [{ prerequisiteId: 2 }, { prerequisiteId: 3 }],
      });
      const mockCompletedWorkshops = [{ workshopId: 2 }, { workshopId: 3 }];

      db.workshop.findUnique.mockResolvedValue(mockWorkshop);
      db.userWorkshop.findMany.mockResolvedValue(mockCompletedWorkshops);

      const result = await getUserCompletedPrerequisites(1, 1);

      expect(result).toEqual([2, 3]);
    });

    it("should return empty array if no prerequisites", async () => {
      const mockWorkshop = createMockWorkshop({ prerequisites: [] });

      db.workshop.findUnique.mockResolvedValue(mockWorkshop);

      const result = await getUserCompletedPrerequisites(1, 1);

      expect(result).toEqual([]);
    });

    it("should return empty array if userId is null", async () => {
      const result = await getUserCompletedPrerequisites(0, 1);

      expect(result).toEqual([]);
    });
  });

  describe("getUserCompletedOrientations", () => {
    it("should return user's completed orientations", async () => {
      const mockOrientations = [
        {
          id: 1,
          userId: 1,
          result: "passed",
          workshop: createMockWorkshop({
            name: "Orientation",
            type: "orientation",
            price: 0,
          }),
          occurrence: createMockOccurrence(),
          priceVariation: null,
        },
      ];

      db.userWorkshop.findMany.mockResolvedValue(mockOrientations);

      const result = await getUserCompletedOrientations(1);

      expect(result).toHaveLength(1);
      expect(result[0].workshop.type).toBe("orientation");
      expect(result[0].result).toBe("passed");
    });
  });
});
