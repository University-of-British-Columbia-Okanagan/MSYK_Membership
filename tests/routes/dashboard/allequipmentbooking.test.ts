import {
  getRoleUserAdminFixture,
  getRoleUserFixture,
} from "tests/fixtures/session/getRoleUser";

jest.mock("~/utils/session.server");
jest.mock("~/models/equipment.server");
jest.mock("~/logging/logger");

import { getRoleUser } from "~/utils/session.server";
import {
  getEquipmentBookingsPage,
  getEquipmentAvailabilityList,
  toggleEquipmentAvailability,
} from "~/models/equipment.server";
import { loader, action } from "~/routes/dashboard/allequipmentbooking";

const mockRoleUser = getRoleUser as jest.Mock;

const callLoader = (query = "") =>
  loader({ request: new Request(`http://localhost:5173/dashboard/allequipmentbooking${query}`) }) as Promise<any>;
const callAction = (fields: Record<string, string>) => {
  const body = new FormData();
  Object.entries(fields).forEach(([k, v]) => body.append(k, v));
  return action({
    request: new Request("http://localhost:5173/dashboard/allequipmentbooking", { method: "POST", body }),
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  mockRoleUser.mockResolvedValue(getRoleUserAdminFixture);
  (getEquipmentBookingsPage as jest.Mock).mockResolvedValue({ rows: [], total: 0, page: 1, pageCount: 1 });
  (getEquipmentAvailabilityList as jest.Mock).mockResolvedValue([{ id: 1, name: "Laser", availability: true }]);
});

describe("all equipment bookings loader", () => {
  it("refuses non-admins with 403 before loading anything", async () => {
    mockRoleUser.mockResolvedValue(getRoleUserFixture);
    const thrown = await callLoader().catch((e) => e);
    expect((thrown as Response).status).toBe(403);
    expect(getEquipmentBookingsPage).not.toHaveBeenCalled();
  });

  it("loads one filtered page of bookings and the machine list", async () => {
    const data = await callLoader("?from=2026-11-01&to=2026-11-07&equipment=1&cancelled=1");
    expect(getEquipmentBookingsPage).toHaveBeenCalledWith({
      from: "2026-11-01",
      to: "2026-11-07",
      equipmentId: 1,
      showCancelled: true,
      page: 1,
    });
    expect(data.equipment).toEqual([{ id: 1, name: "Laser", availability: true }]);
  });

  it("returns 500 if loading fails", async () => {
    (getEquipmentBookingsPage as jest.Mock).mockRejectedValue(new Error("db down"));
    const thrown = await callLoader().catch((e) => e);
    expect((thrown as Response).status).toBe(500);
  });
});

describe("all equipment bookings action (Enable/Disable, unchanged)", () => {
  it("toggles a machine's availability", async () => {
    await callAction({ equipmentId: "1", availability: "false" });
    expect(toggleEquipmentAvailability).toHaveBeenCalledWith(1, false);
  });

  it("refuses non-admins", async () => {
    mockRoleUser.mockResolvedValue(getRoleUserFixture);
    const thrown = await callAction({ equipmentId: "1", availability: "false" }).catch((e) => e);
    expect((thrown as Response).status).toBe(419);
    expect(toggleEquipmentAvailability).not.toHaveBeenCalled();
  });
});
