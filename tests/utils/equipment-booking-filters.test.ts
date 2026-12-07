import {
  defaultBookingWindow,
  equipmentBookingFiltersToParams,
  parseEquipmentBookingFilters,
} from "~/utils/equipment-booking-filters";

// Dec 10 2026, 23:30 business time (UTC-6), already Dec 11 in UTC.
const NOW = new Date("2026-12-11T05:30:00Z");
const parse = (query: string) => parseEquipmentBookingFilters(new URLSearchParams(query), NOW);

describe("equipment booking filters", () => {
  it("defaults to today through 14 days ahead on the business calendar", () => {
    expect(defaultBookingWindow(NOW)).toEqual({ from: "2026-12-10", to: "2026-12-24" });
    expect(parse("")).toEqual({
      from: "2026-12-10",
      to: "2026-12-24",
      equipmentId: null,
      showCancelled: false,
      page: 1,
    });
  });

  it("reads every filter", () => {
    expect(parse("from=2026-11-01&to=2026-11-30&equipment=3&cancelled=1&page=2")).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
      equipmentId: 3,
      showCancelled: true,
      page: 2,
    });
  });

  it.each([
    ["equipment=abc", { equipmentId: null }],
    ["equipment=-1", { equipmentId: null }],
    ["cancelled=yes", { showCancelled: false }],
    ["page=0", { page: 1 }],
    ["from=junk", { from: "2026-12-10" }],
  ])("falls back to the default for %s", (query, expected) => {
    expect(parse(query)).toMatchObject(expected);
  });

  it("swaps a backwards range", () => {
    expect(parse("from=2026-12-31&to=2026-12-01")).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
  });

  it("keeps a lone far-future start as a one-day window", () => {
    expect(parse("from=2027-03-01")).toMatchObject({ from: "2027-03-01", to: "2027-03-01" });
  });

  it("writes nothing for the default view, and round-trips the rest", () => {
    expect(equipmentBookingFiltersToParams(parse(""), NOW).toString()).toBe("");
    const filters = parse("from=2026-11-01&equipment=3&cancelled=1&page=2");
    expect(parseEquipmentBookingFilters(equipmentBookingFiltersToParams(filters, NOW), NOW)).toEqual(filters);
  });
});
