import {
  DEFAULT_REGISTRATION_FILTERS,
  parseRegistrationFilters,
  registrationFiltersToParams,
} from "~/utils/registration-filters";

const parse = (query: string) => parseRegistrationFilters(new URLSearchParams(query));

describe("parseRegistrationFilters", () => {
  it("defaults to every registration, newest session first, page 1", () => {
    expect(parse("")).toEqual(DEFAULT_REGISTRATION_FILTERS);
    expect(DEFAULT_REGISTRATION_FILTERS.sort).toBe("newest");
  });

  it("reads every filter", () => {
    expect(
      parse("type=orientation&name=Ada%20Love&workshop=General&result=pending&from=2026-11-01&to=2026-11-30&sort=lastName&page=3")
    ).toEqual({
      type: "orientation",
      name: "Ada Love",
      workshop: "General",
      result: "pending",
      from: "2026-11-01",
      to: "2026-11-30",
      sort: "lastName",
      page: 3,
    });
  });

  it.each([
    ["type=everything", { type: "all" }],
    ["result=deleted", { result: "all" }],
    ["sort=random", { sort: "newest" }],
    ["page=0", { page: 1 }],
    ["page=-2", { page: 1 }],
    ["page=abc", { page: 1 }],
    ["page=1.5", { page: 1 }],
    ["from=11/01/2026", { from: "" }],
    ["to=tomorrow", { to: "" }],
  ])("falls back to the default for %s", (query, expected) => {
    expect(parse(query)).toMatchObject(expected);
  });

  it("swaps a date range given backwards", () => {
    expect(parse("from=2026-12-31&to=2026-12-01")).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
  });

  it("trims and caps search text", () => {
    expect(parse(`name=${encodeURIComponent("  ada  ")}`).name).toBe("ada");
    expect(parse(`workshop=${"x".repeat(300)}`).workshop).toHaveLength(100);
  });
});

describe("registrationFiltersToParams", () => {
  it("writes nothing for the defaults", () => {
    expect(registrationFiltersToParams(DEFAULT_REGISTRATION_FILTERS).toString()).toBe("");
  });

  it("writes only what differs, and round-trips", () => {
    const filters = { ...DEFAULT_REGISTRATION_FILTERS, result: "failed" as const, page: 2 };
    const params = registrationFiltersToParams(filters);
    expect(params.toString()).toBe("result=failed&page=2");
    expect(parseRegistrationFilters(params)).toEqual(filters);
  });
});
