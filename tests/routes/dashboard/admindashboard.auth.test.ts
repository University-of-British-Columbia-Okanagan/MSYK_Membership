import {
  getRoleUserAdminFixture,
  getRoleUserFixture,
} from "tests/fixtures/session/getRoleUser";

jest.mock("~/utils/session.server");
jest.mock("~/models/workshop.server");
jest.mock("~/models/admin.server");
jest.mock("~/logging/logger");

import { getRoleUser } from "~/utils/session.server";
import {
  getWorkshops,
  getAllRegistrations,
  getUserWorkshopRegistrations,
} from "~/models/workshop.server";
import { getPastWorkshopVisibility } from "~/models/admin.server";
import { loader } from "~/routes/dashboard/admindashboardlayout";

const call = () =>
  loader({ request: new Request("http://localhost:5173/dashboard/admin") }) as Promise<any>;

describe("admin dashboard loader", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getWorkshops as jest.Mock).mockResolvedValue([
      { id: 1, occurrences: [{ id: 10 }] },
      { id: 2, occurrences: [{ id: 20 }] },
    ]);
    (getPastWorkshopVisibility as jest.Mock).mockResolvedValue(180);
    (getUserWorkshopRegistrations as jest.Mock).mockResolvedValue([{ occurrenceId: 20 }]);
  });

  it.each([["anonymous", null], ["non-admin", getRoleUserFixture]])(
    "redirects %s before running any workshop query",
    async (_label, roleUser) => {
      (getRoleUser as jest.Mock).mockResolvedValue(roleUser);
      const res = (await call()) as Response;
      expect(res.headers.get("Location")).toBe("/dashboard/user");
      expect(getWorkshops).not.toHaveBeenCalled();
    }
  );

  it("never loads every registration ever made, which the page did not use", async () => {
    (getRoleUser as jest.Mock).mockResolvedValue(getRoleUserAdminFixture);

    const data = await call();

    expect(getAllRegistrations).not.toHaveBeenCalled();
    expect(data).not.toHaveProperty("registrations");
  });

  it("still marks the workshops the admin is registered for", async () => {
    (getRoleUser as jest.Mock).mockResolvedValue(getRoleUserAdminFixture);

    const data = await call();

    expect(data.workshops.map((w: any) => w.isRegistered)).toEqual([false, true]);
    expect(data.pastVisibilityDays).toBe(180);
  });
});
