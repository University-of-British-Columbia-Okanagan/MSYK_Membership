import { createDbMock } from "tests/helpers/db.mock";
import {
  getRoleUserAdminFixture,
  getRoleUserFixture,
} from "tests/fixtures/session/getRoleUser";

jest.mock("~/utils/db.server", () => createDbMock());
jest.mock("~/utils/session.server");
jest.mock("~/models/workshop.server");
jest.mock("~/models/user.server");
jest.mock("~/utils/email.server");
jest.mock("~/logging/logger");

import { db } from "~/utils/db.server";
import { getRoleUser } from "~/utils/session.server";
import {
  getWorkshopSummary,
  getWorkshopSessionInputs,
  getUserWorkshopRegistrationsByWorkshopId,
  getActiveOccurrencesForWorkshop,
  getActiveOccurrenceIdsByUser,
  updateMultipleRegistrations,
} from "~/models/workshop.server";
import { loader, action } from "~/routes/dashboard/userworkshop";

const mockDb = db as any;
const mockRoleUser = getRoleUser as jest.Mock;
const mockSummary = getWorkshopSummary as jest.Mock;
const mockSessionInputs = getWorkshopSessionInputs as jest.Mock;
const mockRegistrations = getUserWorkshopRegistrationsByWorkshopId as jest.Mock;
const mockActiveOccurrences = getActiveOccurrencesForWorkshop as jest.Mock;
const mockActiveByUser = getActiveOccurrenceIdsByUser as jest.Mock;
const mockUpdateMany = updateMultipleRegistrations as jest.Mock;

const DAY = 86_400_000;
const at = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY);

const callLoader = (query = "", workshopId = "4") =>
  loader({
    request: new Request(`http://localhost:5173/dashboard/admin/workshop/${workshopId}/users${query}`),
    params: { workshopId },
  }) as Promise<any>;

const callAction = (fields: Record<string, string>) => {
  const body = new FormData();
  Object.entries(fields).forEach(([k, v]) => body.append(k, v));
  return action({
    request: new Request("http://localhost:5173/dashboard/admin/workshop/4/users", {
      method: "POST",
      body,
    }),
    params: { workshopId: "4" },
  }) as Promise<any>;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockRoleUser.mockResolvedValue(getRoleUserAdminFixture);
  mockSummary.mockResolvedValue({ id: 4, name: "General Orientation", type: "orientation" });
  // Session A: 14 days ago. Series B: two days, started 2 days ago. Session C: next week.
  mockSessionInputs.mockResolvedValue({
    occurrences: [
      { id: 1, startDate: at(-14), endDate: at(-14), status: "past", connectId: null },
      { id: 11, startDate: at(-2), endDate: at(-2), status: "past", connectId: 9 },
      { id: 12, startDate: at(-1), endDate: at(-1), status: "past", connectId: 9 },
      { id: 3, startDate: at(7), endDate: at(7), status: "active", connectId: null },
    ],
    registrations: [{ occurrenceId: 11, userId: 5 }],
  });
  mockRegistrations.mockResolvedValue([{ id: 100, userId: 5 }]);
  mockActiveOccurrences.mockResolvedValue({ occurrences: [] });
  mockActiveByUser.mockResolvedValue({ 5: [11, 12] });
});

describe("userworkshop loader", () => {
  it("redirects anonymous visitors to login and non-admins to their dashboard", async () => {
    mockRoleUser.mockResolvedValueOnce(null);
    expect(((await callLoader()) as Response).headers.get("Location")).toBe("/login");

    mockRoleUser.mockResolvedValueOnce(getRoleUserFixture);
    expect(((await callLoader()) as Response).headers.get("Location")).toBe("/dashboard/user");
    expect(mockRegistrations).not.toHaveBeenCalled();
  });

  it.each([["999"], ["abc"]])("sends an unknown workshop (%s) back to the admin dashboard", async (id) => {
    mockSummary.mockResolvedValue(null);
    const res = (await callLoader("", id)) as Response;
    expect(res.headers.get("Location")).toBe("/dashboard/admin");
    expect(mockRegistrations).not.toHaveBeenCalled();
  });

  it("defaults to the session that most recently started and loads only its registrations", async () => {
    const data = await callLoader();

    expect(data.selectedSession).toBe("11");
    expect(mockRegistrations).toHaveBeenCalledWith(4, { occurrenceIds: [11, 12] });
    expect(data.sessions.map((s: any) => s.key)).toEqual(["3", "11", "1"]);
    expect(data.workshop.name).toBe("General Orientation");
  });

  it("loads the session asked for in ?occurrence=", async () => {
    const data = await callLoader("?occurrence=1");
    expect(data.selectedSession).toBe("1");
    expect(mockRegistrations).toHaveBeenCalledWith(4, { occurrenceIds: [1] });
  });

  it("keeps the old every-session view under ?occurrence=all", async () => {
    const data = await callLoader("?occurrence=all");
    expect(data.selectedSession).toBe("all");
    expect(mockRegistrations).toHaveBeenCalledWith(4, { occurrenceIds: undefined });
  });

  it("falls back to the default for an occurrence from another workshop", async () => {
    const data = await callLoader("?occurrence=555");
    expect(data.selectedSession).toBe("11");
  });

  it("loads nothing for a workshop with no sessions", async () => {
    mockSessionInputs.mockResolvedValue({ occurrences: [], registrations: [] });
    mockRegistrations.mockResolvedValue([]);

    const data = await callLoader();

    expect(data.selectedSession).toBeNull();
    expect(mockRegistrations).toHaveBeenCalledWith(4, { occurrenceIds: [] });
  });

  it("gives the move dialog each visible user's registrations across every session", async () => {
    const data = await callLoader();
    expect(mockActiveByUser).toHaveBeenCalledWith(4, [5]);
    expect(data.activeOccurrenceIdsByUser).toEqual({ 5: [11, 12] });
  });
});

describe("userworkshop action: results", () => {
  it("updates only registrations that belong to this workshop", async () => {
    mockDb.userWorkshop.findMany.mockResolvedValue([{ id: 100 }]);

    const res = await callAction({
      actionType: "updateResults",
      registrationIds: JSON.stringify([100, 200]),
      newResult: "failed",
    });

    expect(mockDb.userWorkshop.findMany).toHaveBeenCalledWith({
      where: { id: { in: [100, 200] }, workshopId: 4 },
      select: { id: true },
    });
    expect(mockUpdateMany).toHaveBeenCalledWith([100], "failed");
    expect(res).toEqual({ success: true, updated: 1 });
  });

  it("Pass All touches pending registrations only", async () => {
    mockDb.userWorkshop.findMany.mockResolvedValue([{ id: 100 }]);

    await callAction({ actionType: "passAll", registrationIds: JSON.stringify([100, 101]) });

    expect(mockDb.userWorkshop.findMany.mock.calls[0][0].where).toEqual({
      id: { in: [100, 101] },
      workshopId: 4,
      result: "pending",
    });
    expect(mockUpdateMany).toHaveBeenCalledWith([100], "passed");
  });

  it.each([["cancelled"], ["passed; drop"], [""]])("rejects result %p", async (newResult) => {
    const res = await callAction({
      actionType: "updateResults",
      registrationIds: "[100]",
      newResult,
    });
    expect(res).toEqual({ error: "Invalid result" });
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it("rejects malformed registration ids", async () => {
    const res = await callAction({
      actionType: "updateResults",
      registrationIds: "not json",
      newResult: "passed",
    });
    expect(res).toEqual({ error: "Invalid registrations" });
  });

  it("is a no-op when nothing matches", async () => {
    mockDb.userWorkshop.findMany.mockResolvedValue([]);
    const res = await callAction({ actionType: "passAll", registrationIds: "[100]" });
    expect(res).toEqual({ success: true, updated: 0 });
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it("reports a failed update", async () => {
    mockDb.userWorkshop.findMany.mockResolvedValue([{ id: 100 }]);
    mockUpdateMany.mockRejectedValue(new Error("db down"));
    const res = await callAction({
      actionType: "updateResults",
      registrationIds: "[100]",
      newResult: "passed",
    });
    expect(res).toEqual({ error: "Failed to update results" });
  });

  it("refuses non-admins", async () => {
    mockRoleUser.mockResolvedValue(getRoleUserFixture);
    const res = (await callAction({ actionType: "passAll", registrationIds: "[100]" })) as Response;
    expect(res.headers.get("Location")).toBe("/dashboard/user");
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });
});
