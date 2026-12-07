import type { LoaderFunctionArgs } from "react-router";
import { getRoleUser, decryptWaiver } from "~/utils/session.server";
import { db } from "~/utils/db.server";
import { logger } from "~/logging/logger";

// Opens a member's signed waiver inline for an admin. Every view is logged,
// because the document carries the member's signature and personal details.
export async function loader({ request, params }: LoaderFunctionArgs) {
  const roleUser = await getRoleUser(request);
  if (!roleUser || roleUser.roleName.toLowerCase() !== "admin") {
    logger.warn("Unauthorized attempt to view a member's waiver", { url: request.url });
    return new Response("Not authorized", { status: 403 });
  }

  const userId = Number(params.userId);
  if (!Number.isInteger(userId)) {
    return new Response("No waiver on file for this user.", { status: 404 });
  }

  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, firstName: true, lastName: true, waiverSignature: true },
  });
  if (!user?.waiverSignature || user.waiverSignature.includes("Placeholder")) {
    return new Response("No waiver on file for this user.", { status: 404 });
  }

  let pdf: Buffer;
  try {
    pdf = decryptWaiver(user.waiverSignature);
  } catch (error) {
    logger.error(`Failed to decrypt waiver for User [${userId}]: ${error}`, { url: request.url });
    return new Response("This waiver could not be opened.", { status: 500 });
  }

  logger.info(`Admin [User: ${roleUser.userId}] viewed the waiver of User [${userId}]`, {
    url: request.url,
  });
  const filename = `waiver-${user.firstName}-${user.lastName}.pdf`.replace(/[^\w.-]+/g, "_");
  return new Response(pdf as BodyInit, {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "Content-Length": pdf.length.toString(),
    },
  });
}
