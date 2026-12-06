/**
 * scripts/role-level-dry-run.ts
 *
 * READ-ONLY. Reports what the two background jobs production is not running
 * would change on their first pass, so they can be switched on knowingly:
 *
 *   1. startRoleLevelSyncCron(): every user whose stored roleLevel differs from
 *      the level the shared rule derives, and whether that flips their 24/7
 *      door access (Brivo grants it for level >= 4 with an active membership
 *      and no revocation).
 *   2. startWorkshopOccurrenceStatusUpdate(): how many sessions still say
 *      "active" although they have started, and would be marked "past".
 *
 * Nothing is written. Run it in the production container:
 *
 *   sudo docker compose exec web mkdir -p /app/scripts
 *   sudo docker compose cp scripts/role-level-dry-run.ts web:/app/scripts/role-level-dry-run.ts
 *   sudo docker compose exec web npx tsx scripts/role-level-dry-run.ts
 *
 * Add --csv for one line per changed user.
 */

import { PrismaClient } from "@prisma/client";
import {
  ROLE_LEVEL_USER_SELECT,
  deriveRoleLevel,
} from "../app/utils/role-level-rules";

const DOOR_LEVEL = 4;

async function main() {
  const prisma = new PrismaClient();
  const csv = process.argv.includes("--csv");

  const users = await prisma.user.findMany({
    select: {
      ...ROLE_LEVEL_USER_SELECT,
      firstName: true,
      lastName: true,
      email: true,
      membershipStatus: true,
    },
    orderBy: { id: "asc" },
  });
  const activeMemberIds = new Set(
    (
      await prisma.userMembership.findMany({
        where: { status: "active" },
        select: { userId: true },
      })
    ).map((m) => m.userId)
  );

  const door = (userId: number, level: number, membershipStatus: string) =>
    activeMemberIds.has(userId) && membershipStatus !== "revoked" && level >= DOOR_LEVEL;

  const changes = users
    .map((u) => {
      const derived = deriveRoleLevel(u);
      return {
        id: u.id,
        name: `${u.firstName} ${u.lastName}`,
        email: u.email,
        stored: u.roleLevel,
        derived,
        doorBefore: door(u.id, u.roleLevel, u.membershipStatus),
        doorAfter: door(u.id, derived, u.membershipStatus),
      };
    })
    .filter((c) => c.stored !== c.derived);

  const staleSessions = await prisma.workshopOccurrence.count({
    where: { status: "active", startDate: { lt: new Date() } },
  });

  console.log(`Users checked: ${users.length}`);
  console.log(`Role levels that would change: ${changes.length}`);
  const byMove = new Map<string, number>();
  for (const c of changes) {
    const key = `${c.stored} -> ${c.derived}`;
    byMove.set(key, (byMove.get(key) ?? 0) + 1);
  }
  for (const [move, count] of [...byMove].sort()) console.log(`  ${move}: ${count}`);
  console.log(
    `Door access would be GRANTED to: ${changes.filter((c) => !c.doorBefore && c.doorAfter).length}`
  );
  console.log(
    `Door access would be REVOKED from: ${changes.filter((c) => c.doorBefore && !c.doorAfter).length}`
  );
  console.log(`Sessions still "active" after they started (would become "past"): ${staleSessions}`);

  if (changes.length > 0) {
    console.log("");
    if (csv) {
      console.log("id,name,email,stored_level,derived_level,door_before,door_after");
      for (const c of changes) {
        console.log(
          [c.id, JSON.stringify(c.name), c.email, c.stored, c.derived, c.doorBefore, c.doorAfter].join(",")
        );
      }
    } else {
      for (const c of changes) {
        const doorNote =
          c.doorBefore === c.doorAfter ? "" : c.doorAfter ? "  [door GRANTED]" : "  [door REVOKED]";
        console.log(`  #${c.id} ${c.name} <${c.email}>: ${c.stored} -> ${c.derived}${doorNote}`);
      }
    }
  }

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
