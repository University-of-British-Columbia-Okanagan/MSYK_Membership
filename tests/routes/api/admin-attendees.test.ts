import {
  getRoleUserAdminFixture,
  getRoleUserFixture,
} from "tests/fixtures/session/getRoleUser";

jest.mock("~/utils/session.server");
jest.mock("~/utils/db.server", () => ({ db: { user: { findMany: jest.fn() } } }));
jest.mock("~/logging/logger");
jest.mock("~/models/admin-attendees.server", () => {
  class AttendanceError extends Error {}
  return {
    AttendanceError,
    previewAdminAttendees: jest.fn(),
    addAdminAttendees: jest.fn(),
    removeAdminAddedRegistrations: jest.fn(),
  };
});

import { getRoleUser } from "~/utils/session.server";
import { db } from "~/utils/db.server";
import {
  AttendanceError,
  previewAdminAttendees,
  addAdminAttendees,
  removeAdminAddedRegistrations,
} from "~/models/admin-attendees.server";
import { loader, action } from "~/routes/api/admin-attendees";

const mockRoleUser = getRoleUser as jest.Mock;
const mockFindUsers = (db as any).user.findMany as jest.Mock;

const get = (q: string) =>
  loader({ request: new Request(`http://localhost:5173/api/admin/attendees?q=${encodeURIComponent(q)}`) } as any) as Promise<any>;
const post = (fields: Record<string, string>) => {
  const body = new FormData();
  Object.entries(fields).forEach(([k, v]) => body.append(k, v));
  return action({ request: new Request("http://localhost:5173/api/admin/attendees", { method: "POST", body }) } as any) as Promise<any>;
};

beforeEach(() => {
  jest.clearAllMocks();
  for (const fn of [previewAdminAttendees, addAdminAttendees, removeAdminAddedRegistrations]) {
    (fn as jest.Mock).mockReset();
  }
  mockRoleUser.mockResolvedValue(getRoleUserAdminFixture);
});

describe("admin attendees route", () => {
  it.each([["anonymous", null], ["non-admin", getRoleUserFixture]])(
    "refuses %s for searches and changes",
    async (_label, roleUser) => {
      mockRoleUser.mockResolvedValue(roleUser);
      expect(((await get("ada").catch((e) => e)) as Response).status).toBe(403);
      expect(((await post({ intent: "add", occurrenceId: "10", userIds: "[1]" }).catch((e) => e)) as Response).status).toBe(403);
      expect(addAdminAttendees).not.toHaveBeenCalled();
      expect(mockFindUsers).not.toHaveBeenCalled();
    }
  );

  it("does not search on fewer than 2 characters", async () => {
    expect(await get("a")).toEqual({ users: [] });
    expect(mockFindUsers).not.toHaveBeenCalled();
  });

  it("matches every word against names and email, 20 results at most", async () => {
    mockFindUsers.mockResolvedValue([{ id: 1 }]);

    await get("ada love");

    const args = mockFindUsers.mock.calls[0][0];
    expect(args.where.AND).toHaveLength(2);
    expect(args.where.AND[0].OR).toEqual([
      { firstName: { contains: "ada", mode: "insensitive" } },
      { lastName: { contains: "ada", mode: "insensitive" } },
      { email: { contains: "ada", mode: "insensitive" } },
    ]);
    expect(args.take).toBe(20);
    expect(args.select).toEqual({ id: true, firstName: true, lastName: true, email: true });
  });

  it("previews and adds with the signed-in admin's id", async () => {
    (previewAdminAttendees as jest.Mock).mockResolvedValue({ attendees: [] });
    (addAdminAttendees as jest.Mock).mockResolvedValue({ recorded: 2, alreadyPassed: 1 });

    expect(await post({ intent: "preview", occurrenceId: "10", userIds: "[1,2,3]" })).toEqual({ preview: { attendees: [] } });
    expect(previewAdminAttendees).toHaveBeenCalledWith(10, [1, 2, 3]);

    expect(await post({ intent: "add", occurrenceId: "10", userIds: "[1,2,3]" })).toEqual({
      success: true,
      recorded: 2,
      alreadyPassed: 1,
    });
    expect(addAdminAttendees).toHaveBeenCalledWith(1, 10, [1, 2, 3]);
  });

  it("removes admin-added rows", async () => {
    (removeAdminAddedRegistrations as jest.Mock).mockResolvedValue({ removed: 2 });
    expect(await post({ intent: "remove", workshopId: "4", registrationIds: "[7,8]" })).toEqual({ success: true, removed: 2 });
    expect(removeAdminAddedRegistrations).toHaveBeenCalledWith(4, [7, 8]);
  });

  it("returns the model's explanation for a refused request", async () => {
    (addAdminAttendees as jest.Mock).mockRejectedValue(new AttendanceError("This session was cancelled."));
    expect(await post({ intent: "add", occurrenceId: "10", userIds: "[1]" })).toEqual({ error: "This session was cancelled." });
  });

  it("hides unexpected failures behind a safe message", async () => {
    (addAdminAttendees as jest.Mock).mockRejectedValue(new Error("connection reset"));
    expect(await post({ intent: "add", occurrenceId: "10", userIds: "[1]" })).toEqual({
      error: "Something went wrong. Nothing was changed.",
    });
  });

  it("asks for a session when none was sent, and ignores malformed ids", async () => {
    expect(await post({ intent: "add", occurrenceId: "", userIds: "[1]" })).toEqual({ error: "Choose a session." });
    (previewAdminAttendees as jest.Mock).mockResolvedValue({ attendees: [] });
    await post({ intent: "preview", occurrenceId: "10", userIds: "not json" });
    expect(previewAdminAttendees).toHaveBeenCalledWith(10, []);
  });
});
