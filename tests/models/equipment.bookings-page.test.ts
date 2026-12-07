import "tests/fixtures/equipment/setup";
import { getEquipmentMocks } from "tests/fixtures/equipment/setup";
import {
  getEquipmentBookingsPage,
  getEquipmentAvailabilityList,
} from "~/models/equipment.server";

const filters = (overrides = {}) => ({
  from: "2026-12-10",
  to: "2026-12-24",
  equipmentId: null,
  showCancelled: false,
  page: 1,
  ...overrides,
});

describe("getEquipmentBookingsPage", () => {
  let db: any;
  beforeEach(() => {
    jest.clearAllMocks();
    db = getEquipmentMocks().db;
    db.equipmentBooking.findMany.mockResolvedValue([]);
    db.equipmentBooking.count.mockResolvedValue(0);
  });

  it("bounds slots to the window on the business calendar, the last day included", async () => {
    await getEquipmentBookingsPage(filters());
    const where = db.equipmentBooking.findMany.mock.calls[0][0].where;
    expect(where.slot.startTime).toEqual({
      gte: new Date("2026-12-10T06:00:00Z"),
      lt: new Date("2026-12-25T06:00:00Z"),
    });
  });

  it("leaves cancelled bookings out unless asked", async () => {
    await getEquipmentBookingsPage(filters());
    expect(db.equipmentBooking.findMany.mock.calls[0][0].where.status).toEqual({ not: "cancelled" });

    db.equipmentBooking.findMany.mockClear();
    await getEquipmentBookingsPage(filters({ showCancelled: true }));
    expect(db.equipmentBooking.findMany.mock.calls[0][0].where).not.toHaveProperty("status");
  });

  it("filters to one machine", async () => {
    await getEquipmentBookingsPage(filters({ equipmentId: 3 }));
    expect(db.equipmentBooking.findMany.mock.calls[0][0].where.equipmentId).toBe(3);
  });

  it("pages 50 at a time, earliest slot first, clamping past the end", async () => {
    db.equipmentBooking.count.mockResolvedValue(120);

    const result = await getEquipmentBookingsPage(filters({ page: 9 }));

    expect(result).toEqual(expect.objectContaining({ total: 120, page: 3, pageCount: 3 }));
    const args = db.equipmentBooking.findMany.mock.calls[0][0];
    expect(args.skip).toBe(100);
    expect(args.take).toBe(50);
    expect(args.orderBy).toEqual([{ slot: { startTime: "asc" } }, { equipment: { name: "asc" } }, { id: "asc" }]);
  });

  it("selects only what the table shows, never a whole user row", async () => {
    await getEquipmentBookingsPage(filters());
    const { select } = db.equipmentBooking.findMany.mock.calls[0][0];
    expect(select.user).toEqual({ select: { firstName: true, lastName: true, email: true } });
    expect(select).toHaveProperty("bookedFor", true);
    expect(select.slot.select.workshopOccurrence).toBeDefined();
  });
});

describe("getEquipmentAvailabilityList", () => {
  it("returns each machine's name and availability, by name", async () => {
    const { db } = getEquipmentMocks();
    (db.equipment.findMany as jest.Mock).mockResolvedValue([{ id: 1, name: "Laser", availability: true }]);
    await getEquipmentAvailabilityList();
    expect(db.equipment.findMany).toHaveBeenCalledWith({
      select: { id: true, name: true, availability: true },
      orderBy: { name: "asc" },
    });
  });
});
