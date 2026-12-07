import { db } from "../utils/db.server";
import { recomputeUserRoleLevel } from "./role-level.server";
import {
  canRecordAttendance,
  groupOccurrencesIntoSessions,
} from "~/utils/workshop-sessions";

// Admins record people who attended a session they never registered for (a group
// orientation, say). Rows are written as "passed" with no payment and marked with
// addedByAdminId, so they can be told apart and removed if added by mistake.

export class AttendanceError extends Error {}

export type AttendeeOutcome =
  | "new"
  | "pendingToPassed"
  | "cancelledToPassed"
  | "failedToPassed"
  | "alreadyPassed";

export type AttendeePreview = {
  session: {
    workshopId: number;
    workshopName: string;
    workshopType: string;
    occurrenceIds: number[];
    startDate: string;
    endDate: string;
    isMultiDay: boolean;
  };
  capacity: { limit: number; current: number; after: number };
  attendees: Array<{
    userId: number;
    firstName: string;
    lastName: string;
    email: string;
    outcome: AttendeeOutcome;
    passedElsewhereOn: string[];
    missingPrerequisites: string[];
  }>;
};

const MAX_ATTENDEES = 200;
const passed = { equals: "passed", mode: "insensitive" as const };

async function loadEligibleSession(occurrenceId: number, now: Date) {
  const occurrence = await db.workshopOccurrence.findUnique({
    where: { id: occurrenceId },
    select: {
      id: true,
      workshopId: true,
      connectId: true,
      workshop: { select: { id: true, name: true, type: true, capacity: true } },
    },
  });
  if (!occurrence) throw new AttendanceError("That session no longer exists.");

  const occurrences = await db.workshopOccurrence.findMany({
    where:
      occurrence.connectId !== null
        ? { workshopId: occurrence.workshopId, connectId: occurrence.connectId }
        : { id: occurrence.id },
    select: { id: true, startDate: true, endDate: true, status: true, connectId: true },
    orderBy: { startDate: "asc" },
  });
  const [session] = groupOccurrencesIntoSessions(occurrences);

  if (occurrences.some((o) => o.status === "cancelled")) {
    throw new AttendanceError(
      "This session was cancelled, so attendance cannot be recorded on it."
    );
  }
  if (!canRecordAttendance(session, now)) {
    throw new AttendanceError(
      "This session has not happened yet. Attendance can be recorded from its last day onward."
    );
  }
  return { workshop: occurrence.workshop, session };
}

function outcomeFor(results: string[], dayCount: number): AttendeeOutcome {
  if (results.length === 0) return "new";
  if (results.length === dayCount && results.every((r) => r === "passed")) {
    return "alreadyPassed";
  }
  if (results.includes("failed")) return "failedToPassed";
  if (results.includes("pending")) return "pendingToPassed";
  if (results.includes("cancelled")) return "cancelledToPassed";
  return "new"; // passed on some days of a series; the missing days are added
}

/** What adding these users to the session would do, without writing anything. */
export async function previewAdminAttendees(
  occurrenceId: number,
  userIds: number[],
  now: Date = new Date()
): Promise<AttendeePreview> {
  const ids = [...new Set(userIds.filter(Number.isInteger))];
  if (ids.length === 0) throw new AttendanceError("Choose at least one person to add.");
  if (ids.length > MAX_ATTENDEES) {
    throw new AttendanceError(`Add at most ${MAX_ATTENDEES} people at a time.`);
  }

  const { workshop, session } = await loadEligibleSession(occurrenceId, now);
  const sessionIds = session.occurrenceIds;

  const [users, existing, passedElsewhere, prerequisites, currentRows] = await Promise.all([
    db.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, firstName: true, lastName: true, email: true },
    }),
    db.userWorkshop.findMany({
      where: { userId: { in: ids }, occurrenceId: { in: sessionIds } },
      select: { userId: true, result: true },
    }),
    db.userWorkshop.findMany({
      where: {
        userId: { in: ids },
        workshopId: workshop.id,
        result: passed,
        occurrenceId: { notIn: sessionIds },
      },
      select: { userId: true, occurrence: { select: { startDate: true } } },
    }),
    db.workshopPrerequisite.findMany({
      where: { workshopId: workshop.id },
      select: { prerequisiteId: true, prerequisiteWorkshop: { select: { name: true } } },
    }),
    db.userWorkshop.findMany({
      where: { occurrenceId: { in: sessionIds }, result: { not: "cancelled" } },
      select: { userId: true },
      distinct: ["userId"],
    }),
  ]);

  const prerequisiteIds = prerequisites.map((p) => p.prerequisiteId);
  const passedPrerequisites =
    prerequisiteIds.length === 0
      ? []
      : await db.userWorkshop.findMany({
          where: { userId: { in: ids }, workshopId: { in: prerequisiteIds }, result: passed },
          select: { userId: true, workshopId: true },
        });

  const activeNow = new Set(currentRows.map((r) => r.userId));
  const attendees = users
    .sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName))
    .map((user) => {
      const results = existing
        .filter((r) => r.userId === user.id)
        .map((r) => r.result.toLowerCase());
      const done = new Set(
        passedPrerequisites.filter((p) => p.userId === user.id).map((p) => p.workshopId)
      );
      return {
        userId: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        outcome: outcomeFor(results, sessionIds.length),
        passedElsewhereOn: [
          ...new Set(
            passedElsewhere
              .filter((r) => r.userId === user.id)
              .map((r) => new Date(r.occurrence.startDate).toISOString())
          ),
        ],
        missingPrerequisites: prerequisites
          .filter((p) => !done.has(p.prerequisiteId))
          .map((p) => p.prerequisiteWorkshop.name),
      };
    });

  const joining = attendees.filter((a) => !activeNow.has(a.userId)).length;
  return {
    session: {
      workshopId: workshop.id,
      workshopName: workshop.name,
      workshopType: workshop.type,
      occurrenceIds: sessionIds,
      startDate: session.startDate,
      endDate: session.endDate,
      isMultiDay: session.isMultiDay,
    },
    capacity: { limit: workshop.capacity, current: activeNow.size, after: activeNow.size + joining },
    attendees,
  };
}

/**
 * Records each user as passed on every day of the session. Existing rows on the
 * session are switched to passed and keep their payment; only rows this creates
 * carry addedByAdminId. Levels are recomputed here because production does not
 * run the role sync cron.
 */
export async function addAdminAttendees(
  adminId: number,
  occurrenceId: number,
  userIds: number[],
  now: Date = new Date()
) {
  const preview = await previewAdminAttendees(occurrenceId, userIds, now);
  const toRecord = preview.attendees.filter((a) => a.outcome !== "alreadyPassed");
  const { workshopId, occurrenceIds } = preview.session;

  await db.$transaction(async (tx) => {
    for (const attendee of toRecord) {
      for (const occId of occurrenceIds) {
        const row = await tx.userWorkshop.findUnique({
          where: { userId_occurrenceId: { userId: attendee.userId, occurrenceId: occId } },
          select: { id: true },
        });
        if (row) {
          await tx.userWorkshop.update({ where: { id: row.id }, data: { result: "passed" } });
        } else {
          await tx.userWorkshop.create({
            data: {
              userId: attendee.userId,
              workshopId,
              occurrenceId: occId,
              result: "passed",
              date: now,
              addedByAdminId: adminId,
            },
          });
        }
      }
    }
  });

  for (const attendee of toRecord) {
    await recomputeUserRoleLevel(attendee.userId);
  }

  return {
    recorded: toRecord.length,
    alreadyPassed: preview.attendees.length - toRecord.length,
    preview,
  };
}

/**
 * Undoes an admin add. Only rows an admin created can be removed this way; a
 * member's own registration goes through the normal cancellation instead.
 */
export async function removeAdminAddedRegistrations(workshopId: number, registrationIds: number[]) {
  const rows = await db.userWorkshop.findMany({
    where: { id: { in: registrationIds }, workshopId, addedByAdminId: { not: null } },
    select: { id: true, userId: true },
  });
  if (rows.length === 0 || rows.length !== new Set(registrationIds).size) {
    throw new AttendanceError("Only attendance an admin added can be removed.");
  }

  await db.userWorkshop.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
  for (const userId of new Set(rows.map((r) => r.userId))) {
    await recomputeUserRoleLevel(userId);
  }
  return { removed: rows.length };
}
