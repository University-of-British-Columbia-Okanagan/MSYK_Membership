/**
 * test-scripts/generate-bench-data.ts
 *
 * Fills a SEPARATE local benchmark database with production-scale data so page
 * load times and payload sizes can be measured before and after a change.
 * Seeded users only cover six accounts, which hides every unbounded query.
 *
 * What it adds on top of `seed.ts`:
 *   - USERS extra members, each carrying a ~WAIVER_KB encrypted-looking waiver,
 *     the column that made the View Users page download ~50 MB in production
 *   - two years of weekly past sessions for every workshop, each with registrations
 *   - 90 days of past and 14 days of future equipment slots, some booked
 *
 * Refuses to run unless NODE_ENV=development and the database name contains
 * "bench", so it can never touch the dev database or production.
 *
 * Usage:
 *   createdb msyk_bench   # once (or let `prisma migrate deploy` create it)
 *   export DATABASE_URL="postgresql://USER:PASS@localhost:5432/msyk_bench?schema=public"
 *   npx prisma migrate deploy
 *   NODE_ENV=development npx tsx seed.ts
 *   NODE_ENV=development npx tsx test-scripts/generate-bench-data.ts
 */

import { PrismaClient } from "@prisma/client";
import crypto from "crypto";
import bcrypt from "bcryptjs";

const USERS = Number(process.env.BENCH_USERS ?? 1500);
const WAIVER_KB = Number(process.env.BENCH_WAIVER_KB ?? 350);
const WEEKS = Number(process.env.BENCH_WEEKS ?? 104);
const REGS_PER_SESSION = Number(process.env.BENCH_REGS_PER_SESSION ?? 10);

const DAY = 24 * 60 * 60 * 1000;

function assertSafeTarget() {
  const url = process.env.DATABASE_URL ?? "";
  const dbName = url.split("/").pop()?.split("?")[0] ?? "";
  if (process.env.NODE_ENV !== "development" || !dbName.includes("bench")) {
    console.error(
      `Refusing to run: needs NODE_ENV=development and a database name containing "bench" (got "${dbName}").`
    );
    process.exit(1);
  }
}

async function main() {
  assertSafeTarget();
  const prisma = new PrismaClient();
  const now = Date.now();

  // One shared blob keeps generation fast; Postgres still stores it per row.
  const passwordHash = bcrypt.hashSync("password", 10);
  const waiver = crypto.randomBytes(Math.floor((WAIVER_KB * 1024 * 3) / 4)).toString("base64");

  console.log(`Creating ${USERS} users with ${WAIVER_KB} KB waivers...`);
  const BATCH = 100;
  for (let start = 0; start < USERS; start += BATCH) {
    const data = Array.from({ length: Math.min(BATCH, USERS - start) }, (_, i) => {
      const n = start + i;
      return {
        firstName: `Bench${n}`,
        lastName: `Member${n}`,
        email: `bench${n}@example.com`,
        // Same password as the seed.ts users, so any bench user can log in.
        password: passwordHash,
        phone: "867-555-0100",
        dateOfBirth: "1990-01-01",
        emergencyContactName: `Contact ${n}`,
        emergencyContactPhone: "867-555-0199",
        emergencyContactEmail: `contact${n}@example.com`,
        mediaConsent: n % 2 === 0,
        dataPrivacy: true,
        communityGuidelines: true,
        operationsPolicy: true,
        waiverSignature: waiver,
      };
    });
    await prisma.user.createMany({ data, skipDuplicates: true });
    process.stdout.write(`  ${Math.min(start + BATCH, USERS)}/${USERS}\r`);
  }
  console.log();

  const userIds = (
    await prisma.user.findMany({
      where: { email: { startsWith: "bench" } },
      select: { id: true },
      orderBy: { id: "asc" },
    })
  ).map((u) => u.id);

  const workshops = await prisma.workshop.findMany({ select: { id: true, type: true } });
  console.log(`Creating ${WEEKS} weekly past sessions for ${workshops.length} workshops...`);
  let regCount = 0;
  let cursor = 0;
  for (const workshop of workshops) {
    const occurrenceData = Array.from({ length: WEEKS }, (_, w) => {
      const start = new Date(now - (w + 1) * 7 * DAY);
      return {
        workshopId: workshop.id,
        startDate: start,
        endDate: new Date(start.getTime() + 2 * 60 * 60 * 1000),
        startDatePST: start,
        endDatePST: new Date(start.getTime() + 2 * 60 * 60 * 1000),
        status: "past",
        offerId: 1,
      };
    });
    await prisma.workshopOccurrence.createMany({ data: occurrenceData });
    const occurrences = await prisma.workshopOccurrence.findMany({
      where: { workshopId: workshop.id, status: "past", connectId: null },
      select: { id: true },
    });

    const regs: Array<{
      userId: number;
      workshopId: number;
      occurrenceId: number;
      result: string;
      date: Date;
    }> = [];
    for (const occ of occurrences) {
      for (let r = 0; r < REGS_PER_SESSION; r++) {
        const userId = userIds[cursor++ % userIds.length];
        const roll = (cursor * 7) % 10;
        const result =
          workshop.type.toLowerCase() === "orientation"
            ? roll < 7 ? "passed" : roll < 8 ? "failed" : roll < 9 ? "pending" : "cancelled"
            : roll < 9 ? "passed" : "cancelled";
        regs.push({ userId, workshopId: workshop.id, occurrenceId: occ.id, result, date: new Date(now - DAY * 400) });
      }
    }
    for (let i = 0; i < regs.length; i += 1000) {
      const res = await prisma.userWorkshop.createMany({ data: regs.slice(i, i + 1000), skipDuplicates: true });
      regCount += res.count;
    }
  }
  console.log(`  ${regCount} registrations`);

  const equipment = await prisma.equipment.findMany({ select: { id: true } });
  console.log(`Creating equipment slots for ${equipment.length} machines...`);
  let slotCount = 0;
  let bookingCount = 0;
  const firstDay = new Date(now - 90 * DAY);
  firstDay.setUTCHours(15, 0, 0, 0); // 09:00 business time (UTC-6)
  for (const eq of equipment) {
    const slots: Array<{ equipmentId: number; startTime: Date; endTime: Date; isBooked: boolean }> = [];
    for (let d = 0; d < 104; d++) {
      for (let s = 0; s < 24; s++) {
        const startTime = new Date(firstDay.getTime() + d * DAY + s * 30 * 60 * 1000);
        slots.push({
          equipmentId: eq.id,
          startTime,
          endTime: new Date(startTime.getTime() + 30 * 60 * 1000),
          isBooked: (d * 24 + s) % 9 === 0,
        });
      }
    }
    await prisma.equipmentSlot.createMany({ data: slots });
    slotCount += slots.length;
    const booked = await prisma.equipmentSlot.findMany({
      where: { equipmentId: eq.id, isBooked: true },
      select: { id: true },
    });
    await prisma.equipmentBooking.createMany({
      data: booked.map((slot, i) => ({
        userId: userIds[i % userIds.length],
        equipmentId: eq.id,
        slotId: slot.id,
        status: "pending",
      })),
    });
    bookingCount += booked.length;
  }
  console.log(`  ${slotCount} slots, ${bookingCount} bookings`);

  await prisma.$disconnect();
  console.log("Done.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
