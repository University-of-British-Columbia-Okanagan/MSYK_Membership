// Builds the Orientation History shown per user in Admin Settings → Users.
// Client-safe: no server imports.

export type OrientationRegistration = {
  result: string;
  workshop: { id: number; name: string };
  occurrence: {
    id: number;
    startDate: Date | string;
    endDate: Date | string;
    connectId: number | null;
  };
  addedByAdminId?: number | null;
};

export type OrientationHistoryStatus =
  | "passed"
  | "failed"
  | "cancelled"
  | "registered"
  | "pending";

export type OrientationHistoryEntry = {
  workshopName: string;
  startDate: string;
  endDate: string;
  days: number;
  status: OrientationHistoryStatus;
  addedByAdmin: boolean;
};

const time = (d: Date | string) => new Date(d).getTime();

/**
 * One entry per session: a multi-day series (shared connectId) collapses into a
 * single line. Its result follows the View Users page: any failed day fails it,
 * all passed passes it, all cancelled cancels it. A pending session that has not
 * started yet is shown as "registered". Newest first.
 */
export function buildOrientationHistory(
  registrations: OrientationRegistration[],
  now: Date = new Date()
): OrientationHistoryEntry[] {
  const groups = new Map<string, OrientationRegistration[]>();
  for (const reg of registrations) {
    const key =
      reg.occurrence.connectId !== null
        ? `${reg.workshop.id}:c${reg.occurrence.connectId}`
        : `${reg.workshop.id}:o${reg.occurrence.id}`;
    groups.set(key, [...(groups.get(key) ?? []), reg]);
  }

  const entries: OrientationHistoryEntry[] = [];
  for (const regs of groups.values()) {
    const starts = regs.map((r) => time(r.occurrence.startDate));
    const ends = regs.map((r) => time(r.occurrence.endDate));
    const results = regs.map((r) => r.result.toLowerCase());
    const live = results.filter((r) => r !== "cancelled");

    let status: OrientationHistoryStatus;
    if (live.length === 0) status = "cancelled";
    else if (live.includes("failed")) status = "failed";
    else if (live.every((r) => r === "passed")) status = "passed";
    else status = Math.min(...starts) > now.getTime() ? "registered" : "pending";

    entries.push({
      workshopName: regs[0].workshop.name,
      startDate: new Date(Math.min(...starts)).toISOString(),
      endDate: new Date(Math.max(...ends)).toISOString(),
      days: regs.length,
      status,
      addedByAdmin: regs.some((r) => r.addedByAdminId != null),
    });
  }

  return entries.sort((a, b) => time(b.startDate) - time(a.startDate));
}
