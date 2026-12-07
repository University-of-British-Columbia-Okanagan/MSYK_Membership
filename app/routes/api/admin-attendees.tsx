import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getRoleUser } from "~/utils/session.server";
import { db } from "~/utils/db.server";
import { logger } from "~/logging/logger";
import {
  AttendanceError,
  addAdminAttendees,
  previewAdminAttendees,
  removeAdminAddedRegistrations,
} from "~/models/admin-attendees.server";

// Shared by the View Users page (Add attendees) and Admin Settings, Users (Record a
// workshop): GET searches users, POST previews, adds or removes attendance.

async function requireAdmin(request: Request) {
  const roleUser = await getRoleUser(request);
  if (!roleUser || roleUser.roleName.toLowerCase() !== "admin") {
    logger.warn("Unauthorized admin attendees request", { url: request.url });
    throw new Response("Not authorized", { status: 403 });
  }
  return roleUser;
}

export async function loader({ request }: LoaderFunctionArgs) {
  await requireAdmin(request);
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim();
  if (q.length < 2) return { users: [] };

  // Every word must match a name or the email, so "ada love" finds Ada Lovelace.
  const terms = q.split(/\s+/).slice(0, 4);
  const users = await db.user.findMany({
    where: {
      AND: terms.map((term) => ({
        OR: [
          { firstName: { contains: term, mode: "insensitive" as const } },
          { lastName: { contains: term, mode: "insensitive" as const } },
          { email: { contains: term, mode: "insensitive" as const } },
        ],
      })),
    },
    select: { id: true, firstName: true, lastName: true, email: true },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
    take: 20,
  });
  return { users };
}

function parseIds(value: FormDataEntryValue | null): number[] {
  try {
    const parsed = JSON.parse(String(value));
    return Array.isArray(parsed) ? parsed.map(Number).filter(Number.isInteger) : [];
  } catch {
    return [];
  }
}

export async function action({ request }: ActionFunctionArgs) {
  const roleUser = await requireAdmin(request);
  const form = await request.formData();
  const intent = String(form.get("intent"));

  try {
    if (intent === "preview" || intent === "add") {
      const occurrenceId = Number(form.get("occurrenceId"));
      const userIds = parseIds(form.get("userIds"));
      if (!Number.isInteger(occurrenceId) || occurrenceId <= 0) {
        throw new AttendanceError("Choose a session.");
      }

      if (intent === "preview") {
        return { preview: await previewAdminAttendees(occurrenceId, userIds) };
      }
      const result = await addAdminAttendees(roleUser.userId, occurrenceId, userIds);
      logger.info(
        `Admin [User: ${roleUser.userId}] recorded ${result.recorded} attendee(s) as passed on occurrence ${occurrenceId}`,
        { userIds, url: request.url }
      );
      return { success: true, recorded: result.recorded, alreadyPassed: result.alreadyPassed };
    }

    if (intent === "remove") {
      const workshopId = Number(form.get("workshopId"));
      const registrationIds = parseIds(form.get("registrationIds"));
      const result = await removeAdminAddedRegistrations(workshopId, registrationIds);
      logger.info(
        `Admin [User: ${roleUser.userId}] removed ${result.removed} admin-added registration(s) in workshop ${workshopId}`,
        { registrationIds, url: request.url }
      );
      return { success: true, removed: result.removed };
    }

    return { error: "Unknown request." };
  } catch (error) {
    if (error instanceof AttendanceError) return { error: error.message };
    logger.error(`Admin attendees ${intent} failed: ${error}`, { url: request.url });
    return { error: "Something went wrong. Nothing was changed." };
  }
}
