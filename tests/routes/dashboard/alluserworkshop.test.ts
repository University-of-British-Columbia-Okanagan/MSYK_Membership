import {
  getRoleUserAdminFixture,
  getRoleUserFixture,
} from "tests/fixtures/session/getRoleUser";

jest.mock("~/utils/session.server");
jest.mock("~/models/workshop.server");
jest.mock("~/logging/logger");

import { getRoleUser } from "~/utils/session.server";
import {
  getRegistrationsPage,
  getPendingRegistrationIds,
  updateMultipleRegistrations,
} from "~/models/workshop.server";
import { loader, action } from "~/routes/dashboard/alluserworkshop";

const mockRoleUser = getRoleUser as jest.Mock;
const mockPage = getRegistrationsPage as jest.Mock;
const mockPending = getPendingRegistrationIds as jest.Mock;
const mockUpdate = updateMultipleRegistrations as jest.Mock;

const callLoader = (query = "") =>
  loader({ request: new Request(`http://localhost:5173/dashboard/admin/workshop/users${query}`) }) as Promise<any>;
const callAction = (fields: Record<string, string>) => {
  const body = new FormData();
  Object.entries(fields).forEach(([k, v]) => body.append(k, v));
  return action({
    request: new Request("http://localhost:5173/dashboard/admin/workshop/users", { method: "POST", body }),
  }) as Promise<any>;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockUpdate.mockReset();
  mockRoleUser.mockResolvedValue(getRoleUserAdminFixture);
  mockPage.mockResolvedValue({ rows: [], total: 0, pendingCount: 0, page: 1, pageCount: 1 });
});

describe("all registrations loader", () => {
  it("redirects non-admins before loading anything", async () => {
    mockRoleUser.mockResolvedValue(getRoleUserFixture);
    const res = (await callLoader()) as Response;
    expect(res.headers.get("Location")).toBe("/dashboard/user");
    expect(mockPage).not.toHaveBeenCalled();
  });

  it("loads one filtered page from the URL instead of every registration", async () => {
    const data = await callLoader("?type=orientation&result=pending&page=2");
    expect(mockPage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "orientation", result: "pending", page: 2, sort: "newest" })
    );
    expect(data.filters).toEqual(expect.objectContaining({ type: "orientation", page: 2 }));
  });
});

describe("all registrations action", () => {
  it("saves one result and recomputes through the shared function", async () => {
    mockUpdate.mockResolvedValue({ count: 1 });
    const res = await callAction({ actionType: "updateResult", registrationId: "7", newResult: "failed" });
    expect(res).toEqual({ success: true, updated: 1 });
    expect(mockUpdate).toHaveBeenCalledWith([7], "failed");
  });

  it.each([["cancelled"], ["", ], ["passed;drop"]])("rejects result %p", async (newResult) => {
    expect(await callAction({ actionType: "updateResult", registrationId: "7", newResult })).toEqual({ error: "Invalid result" });
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("Pass All finds the pending rows on the server from the filters, ignoring any posted ids", async () => {
    mockPending.mockResolvedValue([3, 9]);
    mockUpdate.mockResolvedValue({ count: 2 });

    const res = await callAction({
      actionType: "passAll",
      query: "type=orientation&workshop=General",
      registrationIds: "[1,2,3,4,5]",
    });

    expect(mockPending).toHaveBeenCalledWith(expect.objectContaining({ type: "orientation", workshop: "General" }));
    expect(mockUpdate).toHaveBeenCalledWith([3, 9], "passed");
    expect(res).toEqual({ success: true, updated: 2, passAll: true });
  });

  it("Pass All with nothing pending changes nothing", async () => {
    mockPending.mockResolvedValue([]);
    expect(await callAction({ actionType: "passAll", query: "" })).toEqual({ success: true, updated: 0, passAll: true });
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("reports a failed save without claiming success", async () => {
    mockUpdate.mockRejectedValue(new Error("db down"));
    expect(await callAction({ actionType: "updateResult", registrationId: "7", newResult: "passed" })).toEqual({
      error: "Failed to update results. Nothing was changed.",
    });
  });

  it("refuses non-admins", async () => {
    mockRoleUser.mockResolvedValue(getRoleUserFixture);
    const res = (await callAction({ actionType: "passAll", query: "" })) as Response;
    expect(res.headers.get("Location")).toBe("/dashboard/user");
    expect(mockPending).not.toHaveBeenCalled();
  });
});
