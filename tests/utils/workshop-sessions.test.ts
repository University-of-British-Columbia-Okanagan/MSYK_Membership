import {
  ALL_SESSIONS,
  canRecordAttendance,
  groupOccurrencesIntoSessions,
  pickDefaultSession,
  resolveSelectedSession,
  type SessionOccurrence,
} from "~/utils/workshop-sessions";

const NOW = new Date("2026-12-10T18:00:00Z");
const occ = (
  id: number,
  start: string,
  overrides: Partial<SessionOccurrence> = {}
): SessionOccurrence => ({
  id,
  startDate: new Date(start),
  endDate: new Date(new Date(start).getTime() + 2 * 3600_000),
  status: "active",
  connectId: null,
  ...overrides,
});

describe("groupOccurrencesIntoSessions", () => {
  it("makes one session per single-day occurrence, newest first", () => {
    const sessions = groupOccurrencesIntoSessions([
      occ(1, "2026-12-01T18:00:00Z"),
      occ(2, "2026-12-08T18:00:00Z"),
    ]);
    expect(sessions.map((s) => s.key)).toEqual(["2", "1"]);
    expect(sessions[0]).toMatchObject({ isMultiDay: false, occurrenceIds: [2] });
  });

  it("groups a multi-day series by connectId, keyed by its first day", () => {
    const [series] = groupOccurrencesIntoSessions([
      occ(12, "2026-12-03T18:00:00Z", { connectId: 7 }),
      occ(11, "2026-12-02T18:00:00Z", { connectId: 7 }),
    ]);
    expect(series).toMatchObject({
      key: "11",
      occurrenceIds: [11, 12],
      isMultiDay: true,
      startDate: "2026-12-02T18:00:00.000Z",
      endDate: "2026-12-03T20:00:00.000Z",
      lastDayStart: "2026-12-03T18:00:00.000Z",
    });
  });

  it("counts distinct registered users, once per series", () => {
    const [series, single] = groupOccurrencesIntoSessions(
      [
        occ(11, "2026-12-09T18:00:00Z", { connectId: 7 }),
        occ(12, "2026-12-10T18:00:00Z", { connectId: 7 }),
        occ(1, "2026-12-01T18:00:00Z"),
      ],
      [
        { occurrenceId: 11, userId: 5 },
        { occurrenceId: 12, userId: 5 },
        { occurrenceId: 12, userId: 6 },
        { occurrenceId: 1, userId: 5 },
      ]
    );
    expect(series.registeredCount).toBe(2);
    expect(single.registeredCount).toBe(1);
  });

  it("flags a series with any cancelled day, which cannot take attendance", () => {
    const [series] = groupOccurrencesIntoSessions([
      occ(11, "2026-12-02T18:00:00Z", { connectId: 7, status: "cancelled" }),
      occ(12, "2026-12-03T18:00:00Z", { connectId: 7 }),
    ]);
    expect(series).toMatchObject({ cancelled: false, anyDayCancelled: true });
    expect(canRecordAttendance(series, NOW)).toBe(false);
  });

  it("marks a session cancelled only when every day is cancelled", () => {
    const sessions = groupOccurrencesIntoSessions([
      occ(1, "2026-12-01T18:00:00Z", { status: "cancelled" }),
      occ(11, "2026-12-02T18:00:00Z", { connectId: 7, status: "cancelled" }),
      occ(12, "2026-12-03T18:00:00Z", { connectId: 7 }),
    ]);
    expect(sessions.find((s) => s.key === "1")!.cancelled).toBe(true);
    expect(sessions.find((s) => s.key === "11")!.cancelled).toBe(false);
  });

  it("returns nothing for a workshop with no occurrences", () => {
    expect(groupOccurrencesIntoSessions([])).toEqual([]);
  });
});

describe("pickDefaultSession", () => {
  const sessions = groupOccurrencesIntoSessions([
    occ(1, "2026-11-26T18:00:00Z"),
    occ(2, "2026-12-03T18:00:00Z"),
    occ(3, "2026-12-17T18:00:00Z"),
  ]);

  it("picks the session that most recently started", () => {
    expect(pickDefaultSession(sessions, NOW)!.key).toBe("2");
  });

  it("picks the next upcoming session when none has started", () => {
    expect(pickDefaultSession(sessions, new Date("2026-11-01T00:00:00Z"))!.key).toBe("1");
  });

  it("treats a session that started moments ago as started (today's orientation)", () => {
    const today = groupOccurrencesIntoSessions([
      occ(1, "2026-12-03T18:00:00Z"),
      occ(2, "2026-12-10T17:59:00Z"),
    ]);
    expect(pickDefaultSession(today, NOW)!.key).toBe("2");
  });

  it("skips cancelled sessions while any other exists", () => {
    const withCancelled = groupOccurrencesIntoSessions([
      occ(1, "2026-12-03T18:00:00Z"),
      occ(2, "2026-12-09T18:00:00Z", { status: "cancelled" }),
    ]);
    expect(pickDefaultSession(withCancelled, NOW)!.key).toBe("1");
  });

  it("falls back to a cancelled session when that is all there is", () => {
    const onlyCancelled = groupOccurrencesIntoSessions([
      occ(1, "2026-12-03T18:00:00Z", { status: "cancelled" }),
    ]);
    expect(pickDefaultSession(onlyCancelled, NOW)!.key).toBe("1");
  });

  it("returns null when there are no sessions", () => {
    expect(pickDefaultSession([], NOW)).toBeNull();
  });
});

describe("resolveSelectedSession", () => {
  const sessions = groupOccurrencesIntoSessions([
    occ(1, "2026-11-26T18:00:00Z"),
    occ(11, "2026-12-02T18:00:00Z", { connectId: 7 }),
    occ(12, "2026-12-03T18:00:00Z", { connectId: 7 }),
  ]);

  it("keeps 'all'", () => {
    expect(resolveSelectedSession(sessions, ALL_SESSIONS, NOW)).toBe(ALL_SESSIONS);
  });

  it("selects the session holding the given occurrence, including a later day of a series", () => {
    expect(resolveSelectedSession(sessions, "1", NOW)).toBe("1");
    expect(resolveSelectedSession(sessions, "12", NOW)).toBe("11");
  });

  it.each([[null], [""], ["999"], ["abc"], ["1.5"]])(
    "falls back to the default for %p",
    (param) => {
      expect(resolveSelectedSession(sessions, param, NOW)).toBe("11");
    }
  );

  it("returns null when the workshop has no sessions and nothing valid was asked for", () => {
    expect(resolveSelectedSession([], "5", NOW)).toBeNull();
  });
});

describe("canRecordAttendance", () => {
  const session = (lastDayStart: string, anyDayCancelled = false) => ({ lastDayStart, anyDayCancelled });

  it("allows earlier days and today, even before today's session starts", () => {
    expect(canRecordAttendance(session("2026-12-01T18:00:00Z"), NOW)).toBe(true);
    expect(canRecordAttendance(session("2026-12-11T01:00:00Z"), NOW)).toBe(true); // 19:00 Dec 10 business
  });

  it("refuses a later business day", () => {
    expect(canRecordAttendance(session("2026-12-11T06:00:00Z"), NOW)).toBe(false); // 00:00 Dec 11 business
  });

  it("refuses a cancelled session", () => {
    expect(canRecordAttendance(session("2026-12-01T18:00:00Z", true), NOW)).toBe(false);
  });
});
