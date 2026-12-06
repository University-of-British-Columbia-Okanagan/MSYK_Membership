import type { LoaderFunctionArgs } from "react-router";
import { getRoleUser } from "~/utils/session.server";
import { logger } from "~/logging/logger";
import { isGoogleConnected, listCalendars } from "~/utils/googleCalendar.server";

// Fetched by the Integrations tab when it opens, so the rest of Admin Settings
// no longer waits on a Google API round trip every time it loads.
export async function loader({ request }: LoaderFunctionArgs) {
  const roleUser = await getRoleUser(request);
  if (!roleUser || roleUser.roleName.toLowerCase() !== "admin") {
    logger.warn("Unauthorized Google calendar list attempt", { url: request.url });
    throw new Response("Not Authorized", { status: 401 });
  }

  if (!(await isGoogleConnected())) return { calendars: [] };
  try {
    const cals = await listCalendars();
    return { calendars: cals.map((c) => ({ id: c.id, summary: c.summary })) };
  } catch (e) {
    logger.error(`Failed to list Google calendars: ${String(e)}`);
    return { calendars: [], error: "Could not load calendars from Google." };
  }
}
