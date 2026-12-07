import {
  getRoleUserAdminFixture,
  getRoleUserFixture,
} from "tests/fixtures/session/getRoleUser";

jest.mock("~/utils/session.server");
jest.mock("~/logging/logger");
jest.mock("~/utils/googleCalendar.server", () => ({
  isGoogleConnected: jest.fn(),
  listCalendars: jest.fn(),
}));

import { getRoleUser } from "~/utils/session.server";
import { isGoogleConnected, listCalendars } from "~/utils/googleCalendar.server";
import { loader } from "~/routes/api/google-calendar.calendars";

const call = () =>
  loader({ request: new Request("http://localhost:5173/api/google-calendar/calendars") } as any);

// Admin Settings used to call Google on every load; the Integrations tab now
// fetches the list from here only when it opens.
describe("GET /api/google-calendar/calendars", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getRoleUser as jest.Mock).mockResolvedValue(getRoleUserAdminFixture);
    (isGoogleConnected as jest.Mock).mockResolvedValue(true);
  });

  it.each([["anonymous", null], ["non-admin", getRoleUserFixture]])(
    "refuses %s with 401 without calling Google",
    async (_label, roleUser) => {
      (getRoleUser as jest.Mock).mockResolvedValue(roleUser);
      const thrown = await call().catch((e) => e);
      expect((thrown as Response).status).toBe(401);
      expect(listCalendars).not.toHaveBeenCalled();
    }
  );

  it("returns id and summary for each calendar", async () => {
    (listCalendars as jest.Mock).mockResolvedValue([
      { id: "a@group", summary: "Workshops", accessRole: "owner" },
    ]);
    expect(await call()).toEqual({ calendars: [{ id: "a@group", summary: "Workshops" }] });
  });

  it("returns an empty list when Google is not connected", async () => {
    (isGoogleConnected as jest.Mock).mockResolvedValue(false);
    expect(await call()).toEqual({ calendars: [] });
    expect(listCalendars).not.toHaveBeenCalled();
  });

  it("explains a Google failure instead of erroring the page", async () => {
    (listCalendars as jest.Mock).mockRejectedValue(new Error("invalid_grant"));
    expect(await call()).toEqual({
      calendars: [],
      error: "Could not load calendars from Google.",
    });
  });
});
