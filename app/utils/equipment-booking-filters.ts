// Filters for the all-equipment-bookings admin page, carried in the URL.
// Client-safe: no server imports.

import { addBusinessDays, toBusinessDateInput } from "~/utils/business-time";

export const EQUIPMENT_BOOKINGS_PAGE_SIZE = 50;
export const DEFAULT_BOOKING_WINDOW_DAYS = 14;

export type EquipmentBookingFilters = {
  /** Slot dates, "YYYY-MM-DD" on the business calendar, inclusive. Always set. */
  from: string;
  to: string;
  /** A machine id, or null for every machine. */
  equipmentId: number | null;
  showCancelled: boolean;
  page: number;
};

const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/** The default window: today through the next 14 days on the business calendar. */
export function defaultBookingWindow(now: Date = new Date()) {
  return {
    from: toBusinessDateInput(now),
    to: toBusinessDateInput(addBusinessDays(now, DEFAULT_BOOKING_WINDOW_DAYS)),
  };
}

/** Unknown or malformed values fall back to the defaults rather than erroring. */
export function parseEquipmentBookingFilters(
  params: URLSearchParams,
  now: Date = new Date()
): EquipmentBookingFilters {
  const defaults = defaultBookingWindow(now);
  let from = (params.get("from") ?? "").trim();
  let to = (params.get("to") ?? "").trim();
  if (!isDate(from)) from = defaults.from;
  if (!isDate(to)) to = from > defaults.to ? from : defaults.to;
  if (from > to) [from, to] = [to, from];

  const equipmentId = Number(params.get("equipment"));
  const page = Number(params.get("page"));
  return {
    from,
    to,
    equipmentId: Number.isInteger(equipmentId) && equipmentId > 0 ? equipmentId : null,
    showCancelled: params.get("cancelled") === "1",
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

/** Writes only what differs from the defaults, so the plain page has a plain URL. */
export function equipmentBookingFiltersToParams(
  filters: EquipmentBookingFilters,
  now: Date = new Date()
): URLSearchParams {
  const defaults = defaultBookingWindow(now);
  const params = new URLSearchParams();
  if (filters.from !== defaults.from) params.set("from", filters.from);
  if (filters.to !== defaults.to) params.set("to", filters.to);
  if (filters.equipmentId) params.set("equipment", String(filters.equipmentId));
  if (filters.showCancelled) params.set("cancelled", "1");
  if (filters.page > 1) params.set("page", String(filters.page));
  return params;
}
