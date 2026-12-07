// Groups a workshop's occurrences into "sessions" for the View Users picker: a
// single-day occurrence is one session, a multi-day series (shared connectId) is
// one session. Client-safe: no server imports.

import { toBusinessDateInput } from "~/utils/business-time";

export type SessionOccurrence = {
  id: number;
  startDate: Date | string;
  endDate: Date | string;
  status: string;
  connectId: number | null;
};

export type WorkshopSession = {
  /** First occurrence id; the value carried in `?occurrence=`. */
  key: string;
  occurrenceIds: number[];
  startDate: string;
  endDate: string;
  /** Start of the series' last day; equals startDate for a single day. */
  lastDayStart: string;
  isMultiDay: boolean;
  connectId: number | null;
  cancelled: boolean;
  /** At least one day cancelled; attendance is refused on such a series. */
  anyDayCancelled: boolean;
  registeredCount: number;
};

export const ALL_SESSIONS = "all";

const time = (d: Date | string) => new Date(d).getTime();

/**
 * @param registrations non-cancelled registrations, used to count distinct users per session
 */
export function groupOccurrencesIntoSessions(
  occurrences: SessionOccurrence[],
  registrations: Array<{ occurrenceId: number; userId: number }> = []
): WorkshopSession[] {
  const groups = new Map<string, SessionOccurrence[]>();
  for (const occ of occurrences) {
    const groupKey = occ.connectId !== null ? `c${occ.connectId}` : `o${occ.id}`;
    const list = groups.get(groupKey) ?? [];
    list.push(occ);
    groups.set(groupKey, list);
  }

  const usersByOccurrence = new Map<number, Set<number>>();
  for (const reg of registrations) {
    const set = usersByOccurrence.get(reg.occurrenceId) ?? new Set<number>();
    set.add(reg.userId);
    usersByOccurrence.set(reg.occurrenceId, set);
  }

  const sessions: WorkshopSession[] = [];
  for (const list of groups.values()) {
    const sorted = [...list].sort((a, b) => time(a.startDate) - time(b.startDate) || a.id - b.id);
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const users = new Set<number>();
    for (const occ of sorted) {
      usersByOccurrence.get(occ.id)?.forEach((u) => users.add(u));
    }
    sessions.push({
      key: String(first.id),
      occurrenceIds: sorted.map((o) => o.id),
      startDate: new Date(first.startDate).toISOString(),
      endDate: new Date(
        Math.max(...sorted.map((o) => time(o.endDate)))
      ).toISOString(),
      lastDayStart: new Date(last.startDate).toISOString(),
      isMultiDay: first.connectId !== null,
      connectId: first.connectId,
      cancelled: sorted.every((o) => o.status === "cancelled"),
      anyDayCancelled: sorted.some((o) => o.status === "cancelled"),
      registeredCount: users.size,
    });
  }

  return sessions.sort((a, b) => time(b.startDate) - time(a.startDate));
}

/**
 * The session an admin most likely wants to mark: the one that most recently
 * started, else the next upcoming one. Cancelled sessions are a last resort.
 */
export function pickDefaultSession(
  sessions: WorkshopSession[],
  now: Date = new Date()
): WorkshopSession | null {
  const pool = sessions.some((s) => !s.cancelled)
    ? sessions.filter((s) => !s.cancelled)
    : sessions;
  if (pool.length === 0) return null;

  const nowMs = now.getTime();
  const started = pool
    .filter((s) => time(s.startDate) <= nowMs)
    .sort((a, b) => time(b.startDate) - time(a.startDate));
  if (started.length > 0) return started[0];

  return [...pool].sort((a, b) => time(a.startDate) - time(b.startDate))[0];
}

/**
 * Resolves `?occurrence=` to a session key or ALL_SESSIONS. Any occurrence id in
 * a series selects that series; a missing or unknown value falls back to the default.
 */
export function resolveSelectedSession(
  sessions: WorkshopSession[],
  param: string | null,
  now: Date = new Date()
): string | null {
  if (param === ALL_SESSIONS) return ALL_SESSIONS;
  const id = Number(param);
  if (param && Number.isInteger(id)) {
    const match = sessions.find((s) => s.occurrenceIds.includes(id));
    if (match) return match.key;
  }
  return pickDefaultSession(sessions, now)?.key ?? null;
}

/**
 * Whether an admin may record attendees as passed on this session: no day of it
 * is cancelled and its last day falls today or earlier on the business calendar, so
 * nobody is passed before attending every day. Same-day sessions qualify even
 * before they start, so staff can record people the morning of.
 */
export function canRecordAttendance(
  session: Pick<WorkshopSession, "anyDayCancelled" | "lastDayStart">,
  now: Date = new Date()
): boolean {
  if (session.anyDayCancelled) return false;
  return toBusinessDateInput(session.lastDayStart) <= toBusinessDateInput(now);
}
