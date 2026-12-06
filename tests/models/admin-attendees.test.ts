import { createDbMock } from "tests/helpers/db.mock";

jest.mock("~/utils/db.server", () => createDbMock());
jest.mock("~/models/role-level.server", () => ({
  recomputeUserRoleLevel: jest.fn().mockResolvedValue(null),
}));

import { db } from "~/utils/db.server";
import { recomputeUserRoleLevel } from "~/models/role-level.server";
import {
  AttendanceError,
  addAdminAttendees,
  previewAdminAttendees,
  removeAdminAddedRegistrations,
} from "~/models/admin-attendees.server";

const mockDb = db as any;
// Dec 10 2026, 12:00 business time (UTC-6).
const NOW = new Date("2026-12-10T18:00:00Z");
const at = (iso: string) => new Date(iso);

const workshop = { id: 4, name: "General Orientation", type: "orientation", capacity: 2 };
const single = {
  id: 10,
  startDate: at("2026-12-08T18:00:00Z"),
  endDate: at("2026-12-08T20:00:00Z"),
  status: "past",
  connectId: null as number | null,
};
const users = [
  { id: 1, firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
  { id: 2, firstName: "Grace", lastName: "Hopper", email: "grace@example.com" },
];

/** Primes the five lookups previewAdminAttendees makes. */
function prime({
  occurrences = [single],
  connectId = null as number | null,
  existing = [] as Array<{ userId: number; result: string }>,
  passedElsewhere = [] as Array<{ userId: number; occurrence: { startDate: Date } }>,
  prerequisites = [] as Array<{ prerequisiteId: number; prerequisiteWorkshop: { name: string } }>,
  current = [] as Array<{ userId: number }>,
  passedPrereqs = [] as Array<{ userId: number; workshopId: number }>,
} = {}) {
  mockDb.workshopOccurrence.findUnique.mockResolvedValue({ id: occurrences[0].id, workshopId: 4, connectId, workshop });
  mockDb.workshopOccurrence.findMany.mockResolvedValue(occurrences);
  mockDb.user.findMany.mockImplementation(async (args: any) =>
    users.filter((u) => args.where.id.in.includes(u.id))
  );
  mockDb.workshopPrerequisite.findMany.mockResolvedValue(prerequisites);
  mockDb.userWorkshop.findMany.mockImplementation(async (args: any) => {
    if (args.distinct) return current;
    if (args.where.occurrenceId?.notIn) return passedElsewhere;
    if (args.where.workshopId?.in) return passedPrereqs;
    return existing;
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockDb.$transaction.mockImplementation(async (fn: any) => fn(mockDb));
});

describe("previewAdminAttendees: which sessions qualify", () => {
  it("accepts a session from earlier today, before or after it starts", async () => {
    prime({ occurrences: [{ ...single, startDate: at("2026-12-10T23:00:00Z") }] }); // 17:00 today
    await expect(previewAdminAttendees(10, [1], NOW)).resolves.toBeDefined();
  });

  it("refuses a session on a later day", async () => {
    prime({ occurrences: [{ ...single, startDate: at("2026-12-11T15:00:00Z") }] });
    await expect(previewAdminAttendees(10, [1], NOW)).rejects.toThrow("has not happened yet");
  });

  it("judges 'today' on the business calendar, not UTC", async () => {
    // 22:00 business time on Dec 10 is already Dec 11 in UTC.
    prime({ occurrences: [{ ...single, startDate: at("2026-12-11T04:00:00Z") }] });
    await expect(previewAdminAttendees(10, [1], NOW)).resolves.toBeDefined();
  });

  it("refuses a multi-day series until its last day", async () => {
    prime({
      connectId: 7,
      occurrences: [
        { ...single, id: 11, connectId: 7, startDate: at("2026-12-10T18:00:00Z") },
        { ...single, id: 12, connectId: 7, startDate: at("2026-12-11T18:00:00Z") },
      ],
    });
    await expect(previewAdminAttendees(11, [1], NOW)).rejects.toThrow("has not happened yet");
  });

  it("refuses a cancelled session", async () => {
    prime({ occurrences: [{ ...single, status: "cancelled" }] });
    await expect(previewAdminAttendees(10, [1], NOW)).rejects.toThrow("was cancelled");
  });

  it("refuses a session that no longer exists", async () => {
    mockDb.workshopOccurrence.findUnique.mockResolvedValue(null);
    await expect(previewAdminAttendees(99, [1], NOW)).rejects.toBeInstanceOf(AttendanceError);
  });

  it("needs at least one person and at most 200", async () => {
    await expect(previewAdminAttendees(10, [], NOW)).rejects.toThrow("at least one");
    const many = Array.from({ length: 201 }, (_, i) => i + 1);
    await expect(previewAdminAttendees(10, many, NOW)).rejects.toThrow("at most 200");
  });
});

describe("previewAdminAttendees: what happens to each person", () => {
  it.each([
    [[], "new"],
    [[{ userId: 1, result: "pending" }], "pendingToPassed"],
    [[{ userId: 1, result: "cancelled" }], "cancelledToPassed"],
    [[{ userId: 1, result: "failed" }], "failedToPassed"],
    [[{ userId: 1, result: "Passed" }], "alreadyPassed"],
  ])("existing rows %j mean %s", async (existing, outcome) => {
    prime({ existing });
    const preview = await previewAdminAttendees(10, [1], NOW);
    expect(preview.attendees.find((a) => a.userId === 1)!.outcome).toBe(outcome);
  });

  it("only counts a series as already passed when every day is passed", async () => {
    const days = [
      { ...single, id: 11, connectId: 7, startDate: at("2026-12-08T18:00:00Z") },
      { ...single, id: 12, connectId: 7, startDate: at("2026-12-09T18:00:00Z") },
    ];
    prime({ connectId: 7, occurrences: days, existing: [{ userId: 1, result: "passed" }] });
    const preview = await previewAdminAttendees(11, [1], NOW);
    expect(preview.attendees.find((a) => a.userId === 1)!.outcome).toBe("new");
    expect(preview.session.occurrenceIds).toEqual([11, 12]);
  });

  it("warns about an earlier pass and missing prerequisites, but still allows it", async () => {
    prime({
      passedElsewhere: [{ userId: 1, occurrence: { startDate: at("2026-06-01T18:00:00Z") } }],
      prerequisites: [{ prerequisiteId: 9, prerequisiteWorkshop: { name: "Shop Safety" } }],
      passedPrereqs: [{ userId: 2, workshopId: 9 }],
    });
    const preview = await previewAdminAttendees(10, [1, 2], NOW);
    const ada = preview.attendees.find((a) => a.userId === 1)!;
    const grace = preview.attendees.find((a) => a.userId === 2)!;
    expect(ada.passedElsewhereOn).toEqual(["2026-06-01T18:00:00.000Z"]);
    expect(ada.missingPrerequisites).toEqual(["Shop Safety"]);
    expect(grace.missingPrerequisites).toEqual([]);
  });

  it("reports the head count after adding, so going over capacity can be shown", async () => {
    prime({ current: [{ userId: 2 }, { userId: 5 }] });
    const preview = await previewAdminAttendees(10, [1, 2], NOW);
    // Grace is already in the session, so only Ada joins.
    expect(preview.capacity).toEqual({ limit: 2, current: 2, after: 3 });
  });
});

describe("addAdminAttendees", () => {
  it("creates passed rows marked as admin-added, with no payment", async () => {
    prime();
    mockDb.userWorkshop.findUnique.mockResolvedValue(null);

    const result = await addAdminAttendees(99, 10, [1], NOW);

    expect(mockDb.userWorkshop.create).toHaveBeenCalledWith({
      data: { userId: 1, workshopId: 4, occurrenceId: 10, result: "passed", date: NOW, addedByAdminId: 99 },
    });
    expect(result).toEqual(expect.objectContaining({ recorded: 1, alreadyPassed: 0 }));
    expect(recomputeUserRoleLevel).toHaveBeenCalledWith(1);
  });

  it("switches an existing row to passed without claiming it or touching its payment", async () => {
    prime({ existing: [{ userId: 1, result: "pending" }] });
    mockDb.userWorkshop.findUnique.mockResolvedValue({ id: 500 });

    await addAdminAttendees(99, 10, [1], NOW);

    expect(mockDb.userWorkshop.update).toHaveBeenCalledWith({ where: { id: 500 }, data: { result: "passed" } });
    expect(mockDb.userWorkshop.create).not.toHaveBeenCalled();
  });

  it("records every day of a series", async () => {
    const days = [
      { ...single, id: 11, connectId: 7, startDate: at("2026-12-08T18:00:00Z") },
      { ...single, id: 12, connectId: 7, startDate: at("2026-12-09T18:00:00Z") },
    ];
    prime({ connectId: 7, occurrences: days });
    mockDb.userWorkshop.findUnique.mockResolvedValue(null);

    await addAdminAttendees(99, 11, [1], NOW);

    expect(mockDb.userWorkshop.create.mock.calls.map((c: any) => c[0].data.occurrenceId)).toEqual([11, 12]);
  });

  it("leaves people who already passed alone", async () => {
    prime({ existing: [{ userId: 1, result: "passed" }, { userId: 2, result: "passed" }] });

    const result = await addAdminAttendees(99, 10, [1, 2], NOW);

    expect(result).toEqual(expect.objectContaining({ recorded: 0, alreadyPassed: 2 }));
    expect(mockDb.userWorkshop.create).not.toHaveBeenCalled();
    expect(mockDb.userWorkshop.update).not.toHaveBeenCalled();
    expect(recomputeUserRoleLevel).not.toHaveBeenCalled();
  });

  it("writes nothing for an ineligible session", async () => {
    prime({ occurrences: [{ ...single, startDate: at("2026-12-20T18:00:00Z") }] });
    await expect(addAdminAttendees(99, 10, [1], NOW)).rejects.toBeInstanceOf(AttendanceError);
    expect(mockDb.$transaction).not.toHaveBeenCalled();
  });
});

describe("removeAdminAddedRegistrations", () => {
  it("deletes admin-added rows of this workshop and recomputes the level", async () => {
    mockDb.userWorkshop.findMany.mockResolvedValue([{ id: 7, userId: 1 }, { id: 8, userId: 1 }]);

    const result = await removeAdminAddedRegistrations(4, [7, 8]);

    expect(mockDb.userWorkshop.findMany).toHaveBeenCalledWith({
      where: { id: { in: [7, 8] }, workshopId: 4, addedByAdminId: { not: null } },
      select: { id: true, userId: true },
    });
    expect(mockDb.userWorkshop.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [7, 8] } } });
    expect(recomputeUserRoleLevel).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ removed: 2 });
  });

  it("refuses when any row is a member's own registration", async () => {
    mockDb.userWorkshop.findMany.mockResolvedValue([{ id: 7, userId: 1 }]);
    await expect(removeAdminAddedRegistrations(4, [7, 8])).rejects.toThrow("Only attendance an admin added");
    expect(mockDb.userWorkshop.deleteMany).not.toHaveBeenCalled();
  });
});
