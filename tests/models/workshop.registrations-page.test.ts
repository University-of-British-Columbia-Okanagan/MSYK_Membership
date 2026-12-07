import "tests/fixtures/workshop/setup";
import { getWorkshopMocks } from "tests/fixtures/workshop/setup";
import { clearAllMocks } from "tests/helpers/test-utils";
import {
  buildRegistrationWhere,
  getRegistrationsPage,
  getPendingRegistrationIds,
} from "~/models/workshop.server";
import { DEFAULT_REGISTRATION_FILTERS } from "~/utils/registration-filters";

const filters = (overrides = {}) => ({ ...DEFAULT_REGISTRATION_FILTERS, ...overrides });

describe("buildRegistrationWhere", () => {
  it("filters nothing by default", () => {
    expect(buildRegistrationWhere(filters())).toEqual({});
  });

  it("requires every name word to match a first or last name", () => {
    const where: any = buildRegistrationWhere(filters({ name: "ada  love" }));
    expect(where.AND).toHaveLength(2);
    expect(where.AND[1]).toEqual({
      user: {
        OR: [
          { firstName: { contains: "love", mode: "insensitive" } },
          { lastName: { contains: "love", mode: "insensitive" } },
        ],
      },
    });
  });

  it("combines type, workshop name and result", () => {
    expect(buildRegistrationWhere(filters({ type: "orientation", workshop: "General", result: "pending" }))).toEqual({
      result: "pending",
      workshop: {
        type: { equals: "orientation", mode: "insensitive" },
        name: { contains: "General", mode: "insensitive" },
      },
    });
  });

  it("bounds the session start by business-calendar days, the end day included", () => {
    const where: any = buildRegistrationWhere(filters({ from: "2026-12-01", to: "2026-12-03" }));
    // Midnight business time (UTC-6), and the day after `to`.
    expect(where.occurrence.startDate).toEqual({
      gte: new Date("2026-12-01T06:00:00Z"),
      lt: new Date("2026-12-04T06:00:00Z"),
    });
  });

  it("accepts an open-ended range", () => {
    const where: any = buildRegistrationWhere(filters({ from: "2026-12-01" }));
    expect(where.occurrence.startDate).toEqual({ gte: new Date("2026-12-01T06:00:00Z") });
  });
});

describe("getRegistrationsPage", () => {
  let db: any;
  beforeEach(() => {
    clearAllMocks();
    db = getWorkshopMocks().db;
    db.userWorkshop.findMany.mockResolvedValue([]);
  });

  it("loads one page of 50 with only the fields the page shows", async () => {
    db.userWorkshop.count.mockResolvedValueOnce(120).mockResolvedValueOnce(7);

    const result = await getRegistrationsPage(filters({ page: 2 }));

    expect(result).toEqual(expect.objectContaining({ total: 120, pendingCount: 7, page: 2, pageCount: 3 }));
    const args = db.userWorkshop.findMany.mock.calls[0][0];
    expect(args.skip).toBe(50);
    expect(args.take).toBe(50);
    expect(args.select.user).toEqual({ select: { id: true, firstName: true, lastName: true } });
    expect(args).not.toHaveProperty("include");
  });

  it("clamps a page past the end to the last page", async () => {
    db.userWorkshop.count.mockResolvedValueOnce(60).mockResolvedValueOnce(0);
    const result = await getRegistrationsPage(filters({ page: 9 }));
    expect(result.page).toBe(2);
    expect(db.userWorkshop.findMany.mock.calls[0][0].skip).toBe(50);
  });

  it("still returns page 1 when nothing matches", async () => {
    db.userWorkshop.count.mockResolvedValue(0);
    const result = await getRegistrationsPage(filters({ page: 4 }));
    expect(result).toEqual(expect.objectContaining({ page: 1, pageCount: 1, total: 0 }));
  });

  it("counts pending rows within the same filters", async () => {
    db.userWorkshop.count.mockResolvedValue(0);
    await getRegistrationsPage(filters({ type: "orientation" }));
    expect(db.userWorkshop.count.mock.calls[1][0]).toEqual({
      where: { AND: [buildRegistrationWhere(filters({ type: "orientation" })), { result: "pending" }] },
    });
  });

  it.each([
    ["newest", [{ occurrence: { startDate: "desc" } }, { id: "desc" }]],
    ["oldest", [{ occurrence: { startDate: "asc" } }, { id: "asc" }]],
    ["lastName", [{ user: { lastName: "asc" } }, { user: { firstName: "asc" } }, { id: "asc" }]],
    ["registered", [{ date: "desc" }, { id: "desc" }]],
  ])("sorts %s", async (sort, orderBy) => {
    db.userWorkshop.count.mockResolvedValue(1);
    await getRegistrationsPage(filters({ sort }));
    expect(db.userWorkshop.findMany.mock.calls[0][0].orderBy).toEqual(orderBy);
  });
});

describe("getPendingRegistrationIds", () => {
  it("returns every pending id matching the filters, across pages", async () => {
    const { db } = getWorkshopMocks();
    (db.userWorkshop.findMany as jest.Mock).mockResolvedValue([{ id: 3 }, { id: 9 }]);

    const ids = await getPendingRegistrationIds(filters({ workshop: "General" }));

    expect(ids).toEqual([3, 9]);
    const args = (db.userWorkshop.findMany as jest.Mock).mock.calls.at(-1)[0];
    expect(args.where.AND[1]).toEqual({ result: "pending" });
    expect(args).not.toHaveProperty("take");
  });
});
