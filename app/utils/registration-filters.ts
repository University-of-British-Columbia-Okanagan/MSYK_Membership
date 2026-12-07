// Filters for the all-registrations admin page, carried in the URL so Back and
// bookmarks work. Client-safe: no server imports.

export const REGISTRATIONS_PAGE_SIZE = 50;

export const REGISTRATION_SORTS = ["newest", "oldest", "lastName", "firstName", "registered"] as const;
export type RegistrationSort = (typeof REGISTRATION_SORTS)[number];

const TYPES = ["all", "orientation", "workshop"] as const;
const RESULTS = ["all", "passed", "failed", "pending", "cancelled"] as const;

export type RegistrationFilters = {
  type: (typeof TYPES)[number];
  name: string;
  workshop: string;
  result: (typeof RESULTS)[number];
  /** Session dates, "YYYY-MM-DD" on the business calendar, inclusive. */
  from: string;
  to: string;
  sort: RegistrationSort;
  page: number;
};

export const DEFAULT_REGISTRATION_FILTERS: RegistrationFilters = {
  type: "all",
  name: "",
  workshop: "",
  result: "all",
  from: "",
  to: "",
  sort: "newest",
  page: 1,
};

const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const pick = <T extends string>(allowed: readonly T[], value: string | null, fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;

/** Unknown or malformed values fall back to the defaults rather than erroring. */
export function parseRegistrationFilters(params: URLSearchParams): RegistrationFilters {
  let from = (params.get("from") ?? "").trim();
  let to = (params.get("to") ?? "").trim();
  if (!isDate(from)) from = "";
  if (!isDate(to)) to = "";
  if (from && to && from > to) [from, to] = [to, from];

  const page = Number(params.get("page"));
  return {
    type: pick(TYPES, params.get("type"), "all"),
    name: (params.get("name") ?? "").trim().slice(0, 100),
    workshop: (params.get("workshop") ?? "").trim().slice(0, 100),
    result: pick(RESULTS, params.get("result"), "all"),
    from,
    to,
    sort: pick(REGISTRATION_SORTS, params.get("sort"), "newest"),
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

/** Only non-default values are written, so a clean page has a clean URL. */
export function registrationFiltersToParams(filters: Partial<RegistrationFilters>): URLSearchParams {
  const params = new URLSearchParams();
  const merged = { ...DEFAULT_REGISTRATION_FILTERS, ...filters };
  for (const key of Object.keys(DEFAULT_REGISTRATION_FILTERS) as Array<keyof RegistrationFilters>) {
    const value = merged[key];
    if (value !== DEFAULT_REGISTRATION_FILTERS[key] && value !== "") params.set(key, String(value));
  }
  return params;
}
