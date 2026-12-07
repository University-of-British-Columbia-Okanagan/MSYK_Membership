import { buildOrientationHistory, type OrientationRegistration } from "~/utils/orientation-history";

const NOW = new Date("2026-12-10T18:00:00Z");
const reg = (
  occurrenceId: number,
  start: string,
  result: string,
  overrides: Partial<OrientationRegistration> = {}
): OrientationRegistration => ({
  result,
  workshop: { id: 4, name: "General Orientation" },
  occurrence: {
    id: occurrenceId,
    startDate: start,
    endDate: new Date(new Date(start).getTime() + 7_200_000).toISOString(),
    connectId: null,
  },
  ...overrides,
});

describe("buildOrientationHistory", () => {
  it("returns nothing for a user with no orientations", () => {
    expect(buildOrientationHistory([], NOW)).toEqual([]);
  });

  it("lists each session newest first with its result", () => {
    const history = buildOrientationHistory(
      [reg(1, "2026-10-01T18:00:00Z", "failed"), reg(2, "2026-11-01T18:00:00Z", "passed")],
      NOW
    );
    expect(history.map((e) => [e.startDate.slice(0, 10), e.status])).toEqual([
      ["2026-11-01", "passed"],
      ["2026-10-01", "failed"],
    ]);
  });

  it("collapses a multi-day series into one entry spanning its days", () => {
    const series = { connectId: 9 };
    const [entry] = buildOrientationHistory(
      [
        reg(11, "2026-11-02T18:00:00Z", "passed", { occurrence: { id: 11, startDate: "2026-11-02T18:00:00Z", endDate: "2026-11-02T20:00:00Z", ...series } }),
        reg(12, "2026-11-03T18:00:00Z", "passed", { occurrence: { id: 12, startDate: "2026-11-03T18:00:00Z", endDate: "2026-11-03T20:00:00Z", ...series } }),
      ],
      NOW
    );
    expect(entry).toMatchObject({
      days: 2,
      status: "passed",
      startDate: "2026-11-02T18:00:00.000Z",
      endDate: "2026-11-03T20:00:00.000Z",
    });
  });

  it("fails a series when any day failed, and passes it only when every live day passed", () => {
    const day = (id: number, result: string) =>
      reg(id, `2026-11-0${id}T18:00:00Z`, result, {
        occurrence: { id, startDate: `2026-11-0${id}T18:00:00Z`, endDate: `2026-11-0${id}T20:00:00Z`, connectId: 3 },
      });
    expect(buildOrientationHistory([day(1, "passed"), day(2, "failed")], NOW)[0].status).toBe("failed");
    expect(buildOrientationHistory([day(1, "passed"), day(2, "cancelled")], NOW)[0].status).toBe("passed");
    expect(buildOrientationHistory([day(1, "cancelled"), day(2, "cancelled")], NOW)[0].status).toBe("cancelled");
  });

  it("calls an upcoming pending session 'registered' and a past one 'pending'", () => {
    const [upcoming, past] = buildOrientationHistory(
      [reg(1, "2026-12-20T18:00:00Z", "pending"), reg(2, "2026-12-01T18:00:00Z", "pending")],
      NOW
    );
    expect(upcoming.status).toBe("registered");
    expect(past.status).toBe("pending");
  });

  it("matches results case-insensitively", () => {
    expect(buildOrientationHistory([reg(1, "2026-11-01T18:00:00Z", "Passed")], NOW)[0].status).toBe("passed");
  });

  it("keeps different orientations on the same day apart", () => {
    const history = buildOrientationHistory(
      [
        reg(1, "2026-11-01T18:00:00Z", "passed"),
        reg(5, "2026-11-01T18:00:00Z", "passed", { workshop: { id: 5, name: "Shopspace Orientation" } }),
      ],
      NOW
    );
    expect(history.map((e) => e.workshopName).sort()).toEqual(["General Orientation", "Shopspace Orientation"]);
  });

  it("marks entries an admin added", () => {
    const [entry] = buildOrientationHistory([reg(1, "2026-11-01T18:00:00Z", "passed", { addedByAdminId: 1 })], NOW);
    expect(entry.addedByAdmin).toBe(true);
  });
});
