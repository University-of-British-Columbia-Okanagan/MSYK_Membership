import { db } from "../utils/db.server";
import { getAdminSetting, getPlannedClosures } from "../models/admin.server";
import {
  syncEquipmentToStripe,
  archiveStripeProduct,
} from "~/services/stripe-sync.server";
import {
  addBusinessDays,
  getWallClock,
  parseBusinessDate,
  parseBusinessDateTime,
  startOfBusinessDay,
  toBusinessDateInput,
} from "~/utils/business-time";
import {
  FULL_DAY_NAMES,
  equipmentDayKey,
  equipmentGridDays,
  equipmentTimeKey,
} from "~/utils/business-time-equipment";
import {
  getEquipmentBookingViolation,
  parseSlotRanges,
  type EquipmentBookingRules,
} from "~/utils/equipment-booking-rules";
import {
  EQUIPMENT_BOOKINGS_PAGE_SIZE,
  type EquipmentBookingFilters,
} from "~/utils/equipment-booking-filters";

/**
 * Get equipment with prerequisites by ID
 * @param equipmentId The ID of the equipment to retrieve
 * @returns Equipment object with flattened prerequisites array
 */
export async function getEquipmentById(equipmentId: number) {
  try {
    const equipment = await db.equipment.findUnique({
      where: { id: equipmentId },
      include: {
        prerequisites: {
          select: {
            workshopPrerequisiteId: true,
          },
        },
      },
    });

    if (!equipment) {
      throw new Error("Equipment not found");
    }

    // Flatten prerequisite workshop IDs
    const prerequisites = equipment.prerequisites.map(
      (p) => p.workshopPrerequisiteId,
    );

    return {
      ...equipment,
      prerequisites,
    };
  } catch (error) {
    console.error("Error fetching equipment by ID:", error);
    throw new Error("Failed to fetch equipment");
  }
}

/**
 * Fetch all available equipment with slot status information
 * @returns Array of available equipment with slot counts and status
 */
export async function getAvailableEquipment() {
  return await db.equipment
    .findMany({
      where: { availability: true },
      include: {
        slots: {
          select: { id: true, isBooked: true },
        },
      },
    })
    .then((equipments) =>
      equipments.map((eq) => ({
        id: eq.id,
        name: eq.name,
        description: eq.description,
        imageUrl: eq.imageUrl,
        totalSlots: eq.slots.length,
        bookedSlots: eq.slots.filter((slot) => slot.isBooked).length,
        status:
          eq.slots.length === 0
            ? "unavailable" // No slots exist
            : eq.slots.every((slot) => slot.isBooked)
              ? "unavailable" // All slots taken
              : "available", // Some slots are free
      })),
    );
}

/** The booking rules that apply to a member of `roleLevel`. */
export async function loadEquipmentBookingRules(
  roleLevel: number,
): Promise<EquipmentBookingRules> {
  if (roleLevel === 3) {
    return {
      level3Schedule: await getLevel3ScheduleRestrictions(),
      plannedClosures: await getPlannedClosures(),
    };
  }
  if (roleLevel === 4) {
    return { level4Restrictions: await getLevel4UnavailableHours() };
  }
  return {};
}

/** Throws the first rule a slot breaks. Run before checkout and again when booking. */
export async function assertEquipmentSlotsAllowed(roleLevel: number, starts: Date[]) {
  const rules = await loadEquipmentBookingRules(roleLevel);
  for (const start of starts) {
    if (isNaN(start.getTime())) throw new Error("Invalid booking time.");
    const violation = getEquipmentBookingViolation(roleLevel, start, rules);
    if (violation) throw new Error(violation);
  }
}

/** A refusal whose message is safe to show the member. */
export class EquipmentBookingError extends Error {}

export type EquipmentSlotTimes = { startTime: string; endTime: string };

const SLOT_MS = 30 * 60 * 1000;
const SLOT_TAKEN = "That time is already booked or reserved. Please choose another time.";

async function readIntSetting(key: string, fallback: string) {
  const value = parseInt(await getAdminSetting(key, fallback), 10);
  return Number.isFinite(value) ? value : parseInt(fallback, 10);
}

/** First business midnight of the booking grid and the one after its last day. */
async function bookingWindow(now: Date) {
  const visibleDays = await readIntSetting("equipment_visible_registrable_days", "7");
  const start = startOfBusinessDay(now);
  return { start, end: addBusinessDays(start, visibleDays) };
}

/**
 * The grid's per-day and sliding 7-day slot limits, counted the same way:
 * this member's live bookings of this equipment inside the grid's window,
 * plus the new slots, bucketed by business day. Only days and periods that
 * gain a new slot are checked, as the grid only checks the cell being added.
 */
export async function assertEquipmentSlotLimits(
  userId: number,
  equipmentId: number,
  newStarts: Date[],
) {
  const maxPerDay = await readIntSetting("max_number_equipment_slots_per_day", "4");
  const maxPerWeek = await readIntSetting("max_number_equipment_slots_per_week", "14");
  const window = await bookingWindow(new Date());

  const booked = await db.equipmentBooking.findMany({
    where: {
      userId,
      equipmentId,
      status: { not: "cancelled" },
      slot: { startTime: { gte: window.start, lt: window.end } },
    },
    select: { slotId: true, slot: { select: { startTime: true } } },
  });
  const bookedSlots = new Map<number, Date>();
  for (const b of booked) if (b.slot) bookedSlots.set(b.slotId, b.slot.startTime);

  const bookedDays = [...bookedSlots.values()].map((d) => toBusinessDateInput(d));
  const newDays = newStarts.map((d) => toBusinessDateInput(d));
  const allDays = [...bookedDays, ...newDays];

  for (const day of new Set(newDays)) {
    if (allDays.filter((d) => d === day).length > maxPerDay) {
      throw new EquipmentBookingError(
        `You can only select up to ${(maxPerDay * 30) / 60} hours (${maxPerDay} slots) per day.`,
      );
    }
  }

  for (const startKey of new Set(allDays)) {
    const endKey = toBusinessDateInput(addBusinessDays(parseBusinessDate(startKey), 7));
    const inPeriod = (d: string) => d >= startKey && d < endKey;
    if (!newDays.some(inPeriod)) continue;
    if (allDays.filter(inPeriod).length > maxPerWeek) {
      throw new EquipmentBookingError(
        `You can only select up to ${(maxPerWeek * 30) / 60} hours (${maxPerWeek} slots) within any 7-day period.`,
      );
    }
  }
}

/**
 * Whether the slot starting at `start` is free. A slot already booked under
 * `paymentIntentId` by this member counts as "mine", so a retried fulfilment
 * skips it instead of failing.
 */
async function slotState(
  equipmentId: number,
  start: Date,
  userId: number,
  paymentIntentId?: string | null,
): Promise<"free" | "mine" | "taken"> {
  const slot = await db.equipmentSlot.findFirst({ where: { equipmentId, startTime: start } });
  if (!slot || (!slot.isBooked && !slot.workshopOccurrenceId)) return "free";
  if (paymentIntentId) {
    const mine = await db.equipmentBooking.findFirst({
      where: { slotId: slot.id, userId, paymentIntentId, status: { not: "cancelled" } },
    });
    if (mine) return "mine";
  }
  return "taken";
}

/**
 * Validates a member's slot selection and prices it from the server. Runs
 * every check the booking will run, plus the grid's past and window checks,
 * so nobody pays for a slot that would then be refused.
 */
export async function prepareEquipmentBooking(
  userId: number,
  equipmentId: number,
  rawSlots: unknown,
) {
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user) throw new EquipmentBookingError("User not found.");
  const isAdmin = user.roleUserId === 2;

  const equipment = await db.equipment.findUnique({ where: { id: equipmentId } });
  if (!equipment || (!equipment.availability && !isAdmin)) {
    throw new EquipmentBookingError("This equipment is not available for booking.");
  }

  if ((user.roleLevel === 1 || user.roleLevel === 2) && !isAdmin) {
    throw new EquipmentBookingError("You do not have permission to book equipment.");
  }
  if (
    (user.roleLevel === 3 || user.roleLevel === 4) &&
    !(await hasUserCompletedEquipmentPrerequisites(userId, equipmentId))
  ) {
    throw new EquipmentBookingError(
      "You must complete the required orientation before booking this equipment.",
    );
  }

  const ranges = parseSlotRanges(rawSlots);
  if (!ranges) {
    throw new EquipmentBookingError(
      "Your selected times were not received. Please reselect them and try again.",
    );
  }

  const now = new Date();
  const window = await bookingWindow(now);
  const seen = new Set<number>();
  for (const { start, end } of ranges) {
    // Exactly one grid cell: half an hour, starting on the hour or half hour.
    const wall = getWallClock(start);
    const onGrid = wall.minute % 30 === 0 && wall.second === 0 && start.getTime() % 1000 === 0;
    if (!onGrid || end.getTime() - start.getTime() !== SLOT_MS) {
      throw new EquipmentBookingError("Invalid booking time.");
    }
    if (seen.has(start.getTime())) {
      throw new EquipmentBookingError("Each time can only be selected once.");
    }
    seen.add(start.getTime());
    if (start < now) throw new EquipmentBookingError("Cannot book slots in the past.");
    if (start >= window.end) {
      throw new EquipmentBookingError("That time is outside the booking window. Please choose another time.");
    }
  }

  const starts = ranges.map((r) => r.start);
  try {
    await assertEquipmentSlotsAllowed(user.roleLevel, starts);
  } catch (error) {
    throw new EquipmentBookingError(error instanceof Error ? error.message : "Those times cannot be booked.");
  }
  for (const start of starts) {
    if ((await slotState(equipmentId, start, userId)) !== "free") throw new EquipmentBookingError(SLOT_TAKEN);
  }
  await assertEquipmentSlotLimits(userId, equipmentId, starts);

  const slots: EquipmentSlotTimes[] = ranges.map((r) => ({
    startTime: r.start.toISOString(),
    endTime: r.end.toISOString(),
  }));
  return { equipment, slots, amount: equipment.price * slots.length };
}

/** Holds the priced slots on the server until the payment for them succeeds. */
export async function createEquipmentCheckout(
  userId: number,
  equipmentId: number,
  slots: EquipmentSlotTimes[],
  amount: number,
) {
  return db.equipmentCheckout.create({ data: { userId, equipmentId, slots, amount } });
}

/** Books a paid checkout's held slots for its owner, once. */
export async function fulfilEquipmentCheckout(
  checkoutId: string,
  userId: number,
  paymentIntentId: string | null,
) {
  const checkout = await db.equipmentCheckout.findUnique({ where: { id: checkoutId } });
  if (!checkout) throw new EquipmentBookingError("Booking details not found.");
  if (checkout.userId !== userId) {
    throw new EquipmentBookingError("This booking belongs to a different account.");
  }
  if (checkout.fulfilledAt) {
    return { count: 0, alreadyFulfilled: true, equipmentId: checkout.equipmentId };
  }

  const { count } = await bookEquipmentBulkByTimes(
    userId,
    checkout.equipmentId,
    checkout.slots as EquipmentSlotTimes[],
    paymentIntentId ?? undefined,
  );
  await db.equipmentCheckout.update({
    where: { id: checkoutId },
    data: { fulfilledAt: new Date() },
  });
  return { count, alreadyFulfilled: false, equipmentId: checkout.equipmentId };
}

/**
 * Book equipment using a predefined slot with role-based restrictions
 * @param userId The member the booking is for
 * @param equipmentId The ID of the equipment to book
 * @param startTime Start of the slot: an ISO instant, or an offset-less business wall time
 * @param endTime End of the slot, in the same form
 * @returns Created equipment booking record
 */
export async function bookEquipment(
  userId: number,
  equipmentId: number,
  startTime: string,
  endTime: string,
  paymentIntentId?: string,
  options?: { suppressEmail?: boolean },
) {
  // Fetch user role level
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user) throw new Error("User not found.");

  const parsedStartTime = parseBusinessDateTime(startTime);
  const parsedEndTime = parseBusinessDateTime(endTime);
  if (isNaN(parsedStartTime.getTime()) || isNaN(parsedEndTime.getTime())) {
    throw new Error("Invalid booking time.");
  }

  // Allow admins (roleUserId === 2) to bypass role level restrictions
  if ((user.roleLevel === 1 || user.roleLevel === 2) && user.roleUserId !== 2) {
    throw new Error("You do not have permission to book equipment.");
  }

  await assertEquipmentSlotsAllowed(user.roleLevel, [parsedStartTime]);

  // Find or create slot
  let slot = await db.equipmentSlot.findFirst({
    where: {
      equipmentId,
      startTime: parsedStartTime,
      endTime: parsedEndTime,
    },
  });

  if (!slot) {
    slot = await db.equipmentSlot.create({
      data: {
        equipmentId,
        startTime: parsedStartTime,
        endTime: parsedEndTime,
        isBooked: false,
      },
    });
  }

  if (slot.isBooked) throw new Error("Slot is already booked.");

  await db.equipmentSlot.update({
    where: { id: slot.id },
    data: { isBooked: true },
  });

  // Check for existing booking (including cancelled ones)
  const existingBooking = await db.equipmentBooking.findFirst({
    where: { slotId: slot.id },
  });

  let booking;
  if (existingBooking) {
    if (existingBooking.status === "cancelled") {
      // Update the cancelled booking with new user and reset status
      booking = await db.equipmentBooking.update({
        where: { id: existingBooking.id },
        data: {
          userId,
          status: "pending",
          paymentIntentId: paymentIntentId || null,
          bookedFor: "user",
          workshopId: null, // Clear any workshop association
        },
      });
    } else {
      // This shouldn't happen if slot.isBooked check above works correctly
      throw new Error("Slot already has an active booking.");
    }
  } else {
    // Create new booking
    booking = await db.equipmentBooking.create({
      data: {
        userId,
        equipmentId,
        slotId: slot.id,
        status: "pending",
        ...(paymentIntentId ? { paymentIntentId } : {}),
      },
    });
  }

  // Send confirmation email unless suppressed
  if (!options?.suppressEmail) {
    try {
      const { sendEquipmentConfirmationEmail } =
        await import("../utils/email.server");
      const equipment = await db.equipment.findUnique({
        where: { id: equipmentId },
        select: { name: true, price: true },
      });

      if (equipment) {
        await sendEquipmentConfirmationEmail({
          userEmail: user.email,
          equipmentName: equipment.name,
          startTime: parsedStartTime,
          endTime: parsedEndTime,
          price: equipment.price,
        });
      }
    } catch (emailError) {
      console.error("Failed to send equipment confirmation email:", emailError);
    }
  }

  return booking;
}

/**
 * Books several slots for one member and sends one consolidated email. Every
 * slot is checked (free, level rules, slot limits) before any is written.
 */
export async function bookEquipmentBulkByTimes(
  userId: number,
  equipmentId: number,
  times: EquipmentSlotTimes[],
  paymentIntentId?: string,
) {
  const bulkUser = await db.user.findUnique({ where: { id: userId } });
  if (!bulkUser) throw new Error("User not found.");

  const toBook: EquipmentSlotTimes[] = [];
  for (const t of times) {
    const state = await slotState(equipmentId, parseBusinessDateTime(t.startTime), userId, paymentIntentId);
    if (state === "taken") throw new EquipmentBookingError(SLOT_TAKEN);
    if (state === "free") toBook.push(t);
  }

  const starts = toBook.map((t) => parseBusinessDateTime(t.startTime));
  await assertEquipmentSlotsAllowed(bulkUser.roleLevel, starts);
  await assertEquipmentSlotLimits(userId, equipmentId, starts);

  // Book each slot without sending individual emails
  const bookings = [] as any[];
  for (const t of toBook) {
    const booking = await bookEquipment(
      userId,
      equipmentId,
      t.startTime,
      t.endTime,
      paymentIntentId,
      { suppressEmail: true },
    );
    bookings.push(booking);
  }

  // Send one consolidated email
  if (toBook.length > 0) {
    try {
      const { sendEquipmentBulkConfirmationEmail } =
        await import("../utils/email.server");
      const equipment = await db.equipment.findUnique({
        where: { id: equipmentId },
        select: { name: true, price: true },
      });
      if (bulkUser.email && equipment) {
        const slots = toBook.map((t) => ({
          startTime: parseBusinessDateTime(t.startTime),
          endTime: parseBusinessDateTime(t.endTime),
        }));
        await sendEquipmentBulkConfirmationEmail({
          userEmail: bulkUser.email,
          equipmentName: equipment.name,
          slots,
          pricePerSlot: equipment.price,
        });
      }
    } catch (emailError) {
      console.error(
        "Failed to send bulk equipment confirmation email:",
        emailError,
      );
    }
  }

  return { count: bookings.length };
}

/**
 * Cancel an equipment booking and create cancellation record
 * @param bookingId The ID of the booking to cancel
 * @returns Updated booking record with cancelled status
 */
export async function cancelEquipmentBooking(bookingId: number) {
  const booking = await db.equipmentBooking.findUnique({
    where: { id: bookingId },
    include: {
      slot: true,
      equipment: true,
      user: true,
    },
  });

  if (!booking) {
    throw new Error("Booking not found.");
  }

  // Free up the slot
  if (booking.slot) {
    await db.equipmentSlot.update({
      where: { id: booking.slot.id },
      data: { isBooked: false },
    });
  }

  // Get all bookings for this payment intent to calculate totals
  let totalSlotsBooked = 1;
  let totalPricePaid = booking.equipment.price * 1.05; // Default calculation

  if (booking.paymentIntentId) {
    const allBookingsForPayment = await db.equipmentBooking.findMany({
      where: {
        paymentIntentId: booking.paymentIntentId,
        userId: booking.userId,
        status: { not: "cancelled" }, // Only count non-cancelled bookings
      },
    });

    totalSlotsBooked = allBookingsForPayment.length;
    const subtotal = booking.equipment.price * totalSlotsBooked;
    totalPricePaid = subtotal * 1.05; // Adding 5% tax
  }

  // Create cancellation record before updating booking status
  await createEquipmentCancellation({
    userId: booking.userId,
    equipmentId: booking.equipmentId,
    paymentIntentId: booking.paymentIntentId,
    totalSlotsBooked,
    slotsToCancel: 1,
    totalPricePaid,
    cancelledSlotTimes: [
      {
        startTime: booking.slot!.startTime,
        endTime: booking.slot!.endTime,
        slotId: booking.slot!.id,
      },
    ],
  });

  // Update booking status to cancelled
  return await db.equipmentBooking.update({
    where: { id: bookingId },
    data: { status: "cancelled" },
  });
}

/**
 * Fetch the booking details required for cancellation email
 * @param bookingId The booking ID to fetch
 * @returns Object with userEmail, equipmentName, startTime, endTime or null
 */
export async function getBookingEmailDetails(bookingId: number): Promise<{
  userEmail: string;
  equipmentName: string;
  startTime: Date;
  endTime: Date;
} | null> {
  const booking = await db.equipmentBooking.findUnique({
    where: { id: bookingId },
    include: {
      slot: true,
      equipment: true,
      user: { select: { email: true } },
    },
  });

  if (!booking || !booking.user?.email || !booking.slot || !booking.equipment) {
    return null;
  }

  return {
    userEmail: booking.user.email,
    equipmentName: booking.equipment.name,
    startTime: booking.slot.startTime,
    endTime: booking.slot.endTime,
  };
}

/**
 * Approve an equipment booking (Admin only)
 * @param bookingId The ID of the booking to approve
 * @returns Updated booking record with approved status
 */
export async function approveEquipmentBooking(bookingId: number) {
  return await db.equipmentBooking.update({
    where: { id: bookingId },
    data: { status: "approved" },
  });
}

/**
 * Add new equipment with optional workshop prerequisites (Admin only)
 * @param data Equipment data including name, description, price, availability, and prerequisites
 * @returns Created equipment record
 */
export async function addEquipment(data: {
  name: string;
  description: string;
  price: number;
  availability: boolean;
  workshopPrerequisites?: number[];
  imageUrl?: string | null;
}) {
  try {
    // Create Equipment Without Slots
    const newEquipment = await db.equipment.create({
      data: {
        name: data.name,
        description: data.description,
        price: data.price,
        availability: data.availability, // 24/7 available unless changed by admin
        imageUrl: data.imageUrl,
      },
    });

    if (data.workshopPrerequisites && data.workshopPrerequisites.length > 0) {
      await db.equipmentPrerequisite.createMany({
        data: data.workshopPrerequisites.map((prereqId) => ({
          equipmentId: newEquipment.id,
          workshopPrerequisiteId: prereqId,
        })),
      });
    }

    // Sync to Stripe (non-blocking)
    syncEquipmentToStripe(newEquipment.id).catch((err) =>
      console.error(`[stripe-sync] addEquipment sync failed:`, err)
    );

    return newEquipment;
  } catch (error) {
    console.error("Error adding equipment:", error);
    throw new Error("Failed to add equipment.");
  }
}

export async function createEquipmentSlot(
  equipmentId: number,
  startTime: Date,
) {
  // Ensure the equipment exists before creating a slot
  const equipment = await db.equipment.findUnique({
    where: { id: equipmentId },
  });

  if (!equipment) {
    throw new Error("Equipment not found.");
  }

  return await db.equipmentSlot.create({
    data: {
      equipmentId,
      startTime,
      endTime: new Date(startTime.getTime() + 30 * 60000), // Auto-add 30 minutes
      isBooked: false,
    },
  });
}

export async function createEquipmentSlotForWorkshop(
  equipmentId: number,
  startTime: Date,
  workshopId: number,
) {
  const existingSlot = await db.equipmentSlot.findFirst({
    where: {
      equipmentId,
      startTime,
      OR: [
        { isBooked: true }, // Booked by a user
        { workshopOccurrenceId: { not: null } }, // Assigned to another workshop
      ],
    },
  });

  if (existingSlot)
    throw new Error(
      "This slot is either booked by a user or already assigned to a workshop.",
    );

  return await db.equipmentSlot.updateMany({
    where: { equipmentId, startTime },
    data: {
      workshopOccurrenceId: workshopId, // Assign to workshop
      isBooked: true, // Mark as booked
    },
  });
}

/**
 * Get available slots for a specific equipment that are not booked or assigned to workshops
 * @param equipmentId The ID of the equipment to get slots for
 * @returns Array of available equipment slots ordered by start time
 */
export async function getAvailableSlots(equipmentId: number) {
  return await db.equipmentSlot.findMany({
    where: {
      equipmentId,
      isBooked: false,
      workshopOccurrenceId: null,
    },
    orderBy: { startTime: "asc" },
  });
}

/**
 * Find equipment by exact name match
 * @param name The exact name of the equipment to find
 * @returns Equipment record or null if not found
 */
export async function getEquipmentByName(name: string) {
  return await db.equipment.findFirst({
    where: { name },
  });
}

/**
 * Get available equipment for admin view with unbooked slots
 * @returns Array of available equipment with their unbooked slots
 */
export async function getAvailableEquipmentForAdmin() {
  const equipment = await db.equipment.findMany({
    where: { availability: true },
    include: {
      slots: {
        where: {
          isBooked: false,
        },
        orderBy: { startTime: "asc" },
      },
    },
  });

  console.log("Available Equipment for Admin:", equipment);

  if (!equipment || equipment.length === 0) {
    console.warn("⚠ No available equipment found in the database!");
  }

  return equipment;
}

/**
 * Get equipment with comprehensive slot status information for booking interface
 * @param userId Optional user ID for personalized slot information
 * @param onlyAvailable Whether to filter for only available equipment
 * @returns Array of equipment with detailed slot information organized by day and time
 */
export async function getEquipmentSlotsWithStatus(
  userId?: number,
  onlyAvailable: boolean = false,
) {
  const visibleDays = parseInt(
    await getAdminSetting("equipment_visible_registrable_days", "7"),
    10,
  );
  // Only slots inside the visible grid are shown, so only those are loaded.
  const gridDays = equipmentGridDays(Number.isFinite(visibleDays) ? visibleDays : 0);
  const windowDays = equipmentGridDays(gridDays.length + 1);
  const windowStart = windowDays[0].date;
  const windowEnd = windowDays[gridDays.length].date;

  const equipment = await db.equipment.findMany({
    where: onlyAvailable ? { availability: true } : undefined,
    include: {
        slots: {
          where: { startTime: { gte: windowStart, lt: windowEnd } },
          include: {
            bookings: {
              include: {
                user: {
                  select: {
                    firstName: true,
                    lastName: true,
                  },
                },
              },
            },
          workshopOccurrence: {
            select: {
              workshop: {
                select: { name: true },
              },
            },
          },
        },
        orderBy: { startTime: "asc" },
      },
    },
  });

  // Helper function to generate all possible slots for the calendar
  const generate24_7Slots = async () => {
    const times = Array.from({ length: 48 }, (_, i) => {
      const hours = Math.floor(i / 2);
      const minutes = i % 2 === 0 ? "00" : "30";
      return `${hours.toString().padStart(2, "0")}:${minutes}`;
    });

    const fullSlots: { [day: string]: { [time: string]: any } } = {};

    for (const { key: dayKey } of gridDays) {
      fullSlots[dayKey] = {};
      for (const time of times) {
        fullSlots[dayKey][time] = {
          id: null,
          isBooked: false,
          isAvailable: true,
          bookedByMe: false,
          workshopName: null,
          userFirstName: null,
          userLastName: null,
        };
      }
    }
    return fullSlots;
  };

  // Map each equipment to add slot status information
  return Promise.all(
    equipment.map(async (eq) => {
      const fullSlots = await generate24_7Slots();

      eq.slots.forEach((slot) => {
        const time = equipmentTimeKey(slot.startTime);
        const dayKey = equipmentDayKey(slot.startTime);

        const bookedByMe = userId
          ? slot.bookings?.some(
              (booking) =>
                booking.userId === userId && booking.status !== "cancelled",
            )
          : false;

        // Get user data from the first booking for this slot (if any)
        const userBooking = slot.bookings?.find(
          (booking) =>
            booking.bookedFor === "user" || booking.bookedFor === undefined,
        );
        const userFirstName = userBooking?.user?.firstName || null;
        const userLastName = userBooking?.user?.lastName || null;

        if (fullSlots[dayKey] && fullSlots[dayKey][time]) {
          fullSlots[dayKey][time] = {
            id: slot.id,
            isBooked: slot.isBooked,
            isAvailable: !slot.isBooked && !slot.workshopOccurrenceId,
            bookedByMe,
            workshopName: slot.workshopOccurrence?.workshop?.name || null,
            reservedForWorkshop: !!slot.workshopOccurrenceId,
            userFirstName,
            userLastName,
          };
        }
      });

      return {
        id: eq.id,
        name: eq.name,
        price: eq.price,
        slotsByDay: fullSlots,
      };
    }),
  );
}

/**
 * Update existing equipment properties
 * @param equipmentId The ID of the equipment to update
 * @param data Partial equipment data to update, including optional workshop prerequisites
 * @returns Updated equipment record
 */
export async function updateEquipment(
  equipmentId: number,
  data: {
    name?: string;
    description?: string;
    price?: number;
    availability?: boolean;
    workshopPrerequisites?: number[];
    imageUrl?: string | null;
  },
) {
  try {
    // Update equipment basic fields
    const updatedEquipment = await db.equipment.update({
      where: { id: equipmentId },
      data: {
        name: data.name,
        description: data.description,
        price: data.price,
        availability: data.availability,
        ...(data.imageUrl !== undefined && { imageUrl: data.imageUrl }),
      },
    });

    // Handle workshop prerequisites if provided
    if (data.workshopPrerequisites !== undefined) {
      // Delete existing prerequisites
      await db.equipmentPrerequisite.deleteMany({
        where: { equipmentId },
      });

      // Add new prerequisites if any
      if (data.workshopPrerequisites.length > 0) {
        await db.equipmentPrerequisite.createMany({
          data: data.workshopPrerequisites.map((prereqId) => ({
            equipmentId,
            workshopPrerequisiteId: prereqId,
          })),
        });
      }
    }

    // Sync to Stripe (non-blocking)
    syncEquipmentToStripe(equipmentId).catch((err) =>
      console.error(`[stripe-sync] updateEquipment sync failed:`, err)
    );

    return updatedEquipment;
  } catch (error) {
    console.error("Error updating equipment:", error);
    throw new Error("Failed to update equipment.");
  }
}

/**
 * Delete equipment and all associated slots (Admin only)
 * @param equipmentId The ID of the equipment to delete
 * @returns Deleted equipment record
 */
export async function deleteEquipment(equipmentId: number) {
  try {
    // Ensure the equipment exists before deleting
    const existingEquipment = await db.equipment.findUnique({
      where: { id: equipmentId },
    });

    if (!existingEquipment) {
      throw new Error("Equipment not found.");
    }

    // Delete the image file if it exists in images_custom folder
    if (
      existingEquipment.imageUrl &&
      existingEquipment.imageUrl.startsWith("/images_custom/")
    ) {
      try {
        const fs = await import("fs");
        const path = await import("path");
        const imagePath = path.join(
          process.cwd(),
          "public",
          existingEquipment.imageUrl,
        );

        // Check if file exists before trying to delete
        if (fs.existsSync(imagePath)) {
          await fs.promises.unlink(imagePath);
          console.log(`Deleted equipment image: ${existingEquipment.imageUrl}`);
        }
      } catch (error) {
        console.warn(
          `Could not delete equipment image: ${error}. Continuing with equipment deletion.`,
        );
        // Don't fail the deletion if we can't delete the image file
      }
    }

    // Archive the Stripe product before deletion
    if (existingEquipment.stripeProductId) {
      await archiveStripeProduct(existingEquipment.stripeProductId);
    }

    // Delete associated slots first (to prevent foreign key constraint issues)
    await db.equipmentSlot.deleteMany({
      where: { equipmentId },
    });

    // Delete the equipment
    return await db.equipment.delete({
      where: { id: equipmentId },
    });
  } catch (error) {
    console.error("Error deleting equipment:", error);
    throw new Error("Failed to delete equipment.");
  }
}

/**
 * Create a duplicate of existing equipment with "(Copy)" suffix (Admin only)
 * @param equipmentId The ID of the equipment to duplicate
 * @returns Created duplicate equipment record
 */
export async function duplicateEquipment(equipmentId: number) {
  try {
    const existingEquipment = await db.equipment.findUnique({
      where: { id: equipmentId },
    });

    if (!existingEquipment) {
      throw new Error("Equipment not found.");
    }

    // Create a new equipment entry with the same details
    const duplicatedEquipment = await db.equipment.create({
      data: {
        name: `${existingEquipment.name} (Copy)`,
        description: existingEquipment.description,
        price: existingEquipment.price,
        availability: existingEquipment.availability,
      },
    });

    // Sync the new duplicate to Stripe (non-blocking)
    syncEquipmentToStripe(duplicatedEquipment.id).catch((err) =>
      console.error(`[stripe-sync] duplicateEquipment sync failed:`, err)
    );

    return duplicatedEquipment;
  } catch (error) {
    console.error("Error duplicating equipment:", error);
    throw new Error("Failed to duplicate equipment.");
  }
}

/**
 * Fetch all equipment bookings for a specific user
 * @param userId The ID of the user whose bookings to fetch
 * @returns Array of booked equipment with booking details and status
 */
export async function getUserBookedEquipments(userId: number) {
  const now = new Date();

  const bookings = await db.equipmentBooking.findMany({
    where: {
      userId,
      status: { not: "cancelled" }, // Filter out cancelled bookings
      bookedFor: "user",
      slot: {
        endTime: {
          gte: now, // Only show bookings that haven't ended yet
        },
      },
    },
    include: {
      equipment: {
        include: {
          slots: {
            select: { id: true, isBooked: true },
          },
        },
      },
      slot: {
        select: {
          id: true,
          startTime: true,
          endTime: true,
        },
      },
    },
    orderBy: {
      slot: {
        startTime: "asc",
      },
    },
  });

  return bookings.map((booking) => ({
    id: booking.id,
    name: booking.equipment.name,
    description: booking.equipment.description,
    imageUrl: booking.equipment.imageUrl,
    totalSlots: booking.equipment.slots.length,
    bookedSlots: booking.equipment.slots.filter((slot) => slot.isBooked).length,
    status: "booked", // Since this is user's booking, it's always "booked"
    bookingId: booking.id,
    startTime: booking.slot?.startTime,
    endTime: booking.slot?.endTime,
  }));
}

/**
 * Fetch all cancelled equipment bookings for admin view
 * @returns Array of cancelled equipment bookings with user and equipment details
 */
export async function getCancelledEquipmentBookings() {
  const cancelledBookings = await db.equipmentBooking.findMany({
    where: {
      status: "cancelled",
    },
    include: {
      user: {
        select: {
          firstName: true,
          lastName: true,
          email: true,
        },
      },
      equipment: {
        select: {
          id: true,
          name: true,
          price: true,
        },
      },
      slot: {
        select: {
          id: true,
          startTime: true,
          endTime: true,
        },
      },
    },
    orderBy: {
      id: "desc", // Most recent cancellations first
    },
  });

  return cancelledBookings;
}

/**
 * Book multiple equipment slots for a workshop occurrence
 * @param workshopId The workshop occurrence ID to book equipment for
 * @param slots Array of slot IDs to book (negative IDs are filtered out)
 * @param userId The user ID making the booking
 * @returns Object with count of successfully booked slots
 */
export async function bulkBookEquipment(
  workshopId: number,
  slots: number[],
  userId: number,
) {
  // Filter out negative IDs (these are the temporary IDs for workshop dates)
  const validSlots = slots.filter((id) => id > 0);

  // If no valid slots, just return success instead of proceeding
  if (validSlots.length === 0) {
    console.log("No valid slots to book - skipping bulkBookEquipment");
    return { count: 0 };
  }

  // Find which slots are actually available
  const availableSlots = await db.equipmentSlot.findMany({
    where: {
      id: { in: validSlots },
      isBooked: false,
    },
  });

  // Just log a warning and continue with available slots
  if (availableSlots.length !== validSlots.length) {
    console.warn(
      `Warning: Only ${availableSlots.length} of ${validSlots.length} requested slots are available. Proceeding with available slots.`,
    );
  }

  // If no slots are available at all, return early
  if (availableSlots.length === 0) {
    console.log("No available slots found among the requested IDs - skipping");
    return { count: 0 };
  }

  // Get the IDs of the slots that are actually available
  const availableSlotIds = availableSlots.map((slot) => slot.id);

  // Update only the available slots
  await db.equipmentSlot.updateMany({
    where: { id: { in: availableSlotIds } },
    data: {
      isBooked: true,
      workshopOccurrenceId: workshopId,
    },
  });

  // Create equipment booking records only for available slots
  const bookings = await Promise.all(
    availableSlots.map((slot) =>
      db.equipmentBooking.create({
        data: {
          userId: userId,
          equipmentId: slot.equipmentId,
          slotId: slot.id,
          status: "pending",
          bookedFor: "workshop",
          workshopId: workshopId,
        },
      }),
    ),
  );

  return { count: bookings.length };
}

/**
 * Update the availability status of an equipment slot
 * @param slotId The ID of the slot to update
 * @param isAvailable Whether the slot should be available for booking
 * @returns Updated equipment slot record
 */
export async function setSlotAvailability(
  slotId: number,
  isAvailable: boolean,
) {
  return await db.equipmentSlot.update({
    where: { id: slotId },
    data: {
      isAvailable,
    },
  });
}

/**
 * Get available equipment slots within a specific date range for workshop booking
 * @param startDate Start date of the range to search
 * @param endDate End date of the range to search
 * @returns Array of available equipment slots within the date range
 */
export async function getAvailableEquipmentSlotsForWorkshopRange(
  startDate: Date,
  endDate: Date,
) {
  console.log(" Fetching available equipment slots for workshop...");
  console.log("Workshop Date Range:", { startDate, endDate });

  try {
    const slots = await db.equipmentSlot.findMany({
      where: {
        startTime: { gte: startDate },
        endTime: { lte: endDate },
        isBooked: false,
        isAvailable: true,
        workshopOccurrenceId: null, // Ensure not assigned to a workshop
      },
      include: {
        equipment: {
          select: {
            id: true,
            name: true,
          },
        },
      },
      orderBy: { startTime: "asc" },
    });

    console.log("Slots Retrieved:", slots.length);
    return slots;
  } catch (error) {
    console.error(" Error fetching available slots:", error);
    throw new Error("Failed to fetch available slots");
  }
}

/**
 * One page of equipment bookings whose slot starts inside the window, for the
 * admin bookings table. A workshop's reserved slots are bookings too
 * (`bookedFor: "workshop"`). Cancelled bookings are left out unless asked for.
 */
export async function getEquipmentBookingsPage(filters: EquipmentBookingFilters) {
  const where = {
    slot: {
      startTime: {
        gte: parseBusinessDate(filters.from),
        lt: addBusinessDays(parseBusinessDate(filters.to), 1),
      },
    },
    ...(filters.equipmentId ? { equipmentId: filters.equipmentId } : {}),
    ...(filters.showCancelled ? {} : { status: { not: "cancelled" } }),
  };

  const total = await db.equipmentBooking.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / EQUIPMENT_BOOKINGS_PAGE_SIZE));
  const page = Math.min(filters.page, pageCount);

  const rows = await db.equipmentBooking.findMany({
    where,
    select: {
      id: true,
      status: true,
      bookedFor: true,
      equipment: { select: { id: true, name: true } },
      user: { select: { firstName: true, lastName: true, email: true } },
      workshop: { select: { name: true } },
      slot: {
        select: {
          startTime: true,
          endTime: true,
          workshopOccurrence: { select: { workshop: { select: { name: true } } } },
        },
      },
    },
    orderBy: [{ slot: { startTime: "asc" } }, { equipment: { name: "asc" } }, { id: "asc" }],
    skip: (page - 1) * EQUIPMENT_BOOKINGS_PAGE_SIZE,
    take: EQUIPMENT_BOOKINGS_PAGE_SIZE,
  });

  return { rows, total, page, pageCount };
}

/** Every machine's name and availability, for the bookings page's filter and toggles. */
export async function getEquipmentAvailabilityList() {
  return db.equipment.findMany({
    select: { id: true, name: true, availability: true },
    orderBy: { name: "asc" },
  });
}

/**
 * Fetch all equipment with detailed slot and booking information for admin view
 * @returns Array of all equipment with slots, bookings, and user details
 */
export async function getAllEquipmentWithBookings() {
  return await db.equipment.findMany({
    include: {
      slots: {
        include: {
          bookings: {
            select: {
              userId: true,
              user: {
                select: {
                  firstName: true,
                  lastName: true,
                  email: true,
                },
              },
            },
          },
          workshopOccurrence: {
            select: {
              workshop: {
                select: { name: true },
              },
            },
          },
        },
        orderBy: { startTime: "asc" },
      },
    },
    orderBy: { name: "asc" },
  });
}

/**
 * Toggle the availability status of equipment (Admin only)
 * @param equipmentId The ID of the equipment to update
 * @param availability New availability status (true = available, false = disabled)
 * @returns Updated equipment record
 */
export async function toggleEquipmentAvailability(
  equipmentId: number,
  availability: boolean,
) {
  return await db.equipment.update({
    where: { id: equipmentId },
    data: { availability },
  });
}

/**
 * Get schedule restrictions for level 3 users from admin settings
 * @returns Object containing daily schedule restrictions with start/end hours
 */
export async function getLevel3ScheduleRestrictions() {
  try {
    const settingStr = await getAdminSetting("level3_start_end_hours", "");
    if (!settingStr) {
      // Default schedule if setting is not found
      return {
        Sunday: { start: 9, end: 17 },
        Monday: { start: 9, end: 17 },
        Tuesday: { start: 9, end: 17 },
        Wednesday: { start: 9, end: 17 },
        Thursday: { start: 9, end: 17 },
        Friday: { start: 9, end: 17 },
        Saturday: { start: 9, end: 17 },
      };
    }

    return JSON.parse(settingStr);
  } catch (error) {
    console.error("Error fetching level 3 schedule restrictions:", error);
    // Fallback to default schedule
    return {
      Sunday: { start: 9, end: 17 },
      Monday: { start: 9, end: 17 },
      Tuesday: { start: 9, end: 17 },
      Wednesday: { start: 9, end: 17 },
      Thursday: { start: 9, end: 17 },
      Friday: { start: 9, end: 17 },
      Saturday: { start: 9, end: 17 },
    };
  }
}

/**
 * Get unavailable hours configuration for level 4 users from admin settings
 * @returns Object with start and end hours when level 4 users cannot book equipment
 */
export async function getLevel4UnavailableHours() {
  try {
    const setting = await db.adminSettings.findUnique({
      where: { key: "level4_unavaliable_hours" },
    });

    if (!setting) {
      // Return default - no restrictions
      return {
        start: 0,
        end: 0,
      };
    }

    return JSON.parse(setting.value);
  } catch (error) {
    console.error("Error fetching level 4 unavailable hours:", error);
    // Return default on error
    return {
      start: 0,
      end: 0,
    };
  }
}

/**
 * Create equipment slots for a workshop occurrence within the specified time range
 * @param equipmentId The ID of the equipment to create slots for
 * @param startTime Start time of the workshop occurrence
 * @param endTime End time of the workshop occurrence
 * @param workshopId The workshop occurrence ID to associate with slots
 * @param userId The user ID creating the slots (usually admin)
 * @returns Boolean indicating success of slot creation
 */
export async function createEquipmentSlotsForOccurrence(
  occurrenceId: number,
  equipmentId: number,
  startDate: Date,
  endDate: Date,
  userId: number, // Add userId parameter
) {
  try {
    // Get the workshop ID from the occurrence first
    const occurrence = await db.workshopOccurrence.findUnique({
      where: { id: occurrenceId },
      select: { workshopId: true },
    });

    if (!occurrence) {
      throw new Error(`Workshop occurrence ${occurrenceId} not found`);
    }

    const workshopId = occurrence.workshopId;

    // Create 30-minute slots for the workshop duration
    const currentTime = new Date(startDate);
    while (currentTime < endDate) {
      // Try to find existing slot or create a new one
      try {
        // Check if slot already exists
        const existingSlot = await db.equipmentSlot.findFirst({
          where: {
            equipmentId,
            startTime: new Date(currentTime),
          },
        });

        let slotId: number;

        if (existingSlot) {
          // Update existing slot if not already booked for another workshop
          if (
            !existingSlot.workshopOccurrenceId ||
            existingSlot.workshopOccurrenceId === occurrenceId
          ) {
            await db.equipmentSlot.update({
              where: { id: existingSlot.id },
              data: {
                isBooked: true,
                workshopOccurrenceId: occurrenceId,
              },
            });
            slotId = existingSlot.id;
          } else {
            console.warn(
              `Slot already reserved for another workshop: Equipment ${equipmentId}, Time ${currentTime.toISOString()}`,
            );
            // Move to next slot
            currentTime.setTime(currentTime.getTime() + 30 * 60000);
            continue;
          }
        } else {
          // Create new slot
          const slotEndTime = new Date(currentTime.getTime() + 30 * 60000);
          const newSlot = await db.equipmentSlot.create({
            data: {
              equipmentId,
              startTime: new Date(currentTime),
              endTime: slotEndTime,
              isBooked: true,
              workshopOccurrenceId: occurrenceId,
            },
          });
          slotId = newSlot.id;
        }

        // Always create a new workshop booking entry
        try {
          await db.equipmentBooking.create({
            data: {
              userId: userId, // Use the userId
              equipmentId,
              slotId,
              status: "pending", // Keep default status as pending
              bookedFor: "workshop", // Set the new bookedFor field
              workshopId, // Connect to the workshop
            },
          });
          console.log(`Created workshop booking for slot ${slotId}`);
        } catch (bookingError) {
          console.error("Error creating equipment booking:", bookingError);
          // Continue even if booking creation fails
        }
      } catch (error) {
        console.error("Error creating/updating equipment slot:", error, {
          equipmentId,
          startTime: currentTime,
        });
        // Continue to next slot even if this one fails
      }

      // Move to next 30-minute slot
      currentTime.setTime(currentTime.getTime() + 30 * 60000);
    }

    return true;
  } catch (error) {
    console.error(
      "Failed to create equipment slots for workshop occurrence:",
      error,
    );
    throw new Error("Failed to create equipment slots for workshop occurrence");
  }
}

/**
 * Check if a specific equipment slot is available for booking
 * @param equipmentId The ID of the equipment
 * @param startTime Start time of the slot to check
 * @param endTime End time of the slot to check
 * @returns Boolean indicating if the slot is available (true = available, false = conflicting)
 */
export async function checkSlotAvailability(
  equipmentId: number,
  startTime: Date,
) {
  // Check if there's any existing slot that matches the criteria and is already booked
  const conflictingSlot = await db.equipmentSlot.findFirst({
    where: {
      equipmentId,
      startTime,
      isBooked: true,
    },
  });

  return !conflictingSlot; // Return true if no conflicting slot found
}

/**
 * Fetch all equipment regardless of availability status with slot information
 * @returns Array of all equipment with slot counts and calculated status
 */
export async function getAllEquipment() {
  // Slot totals are counted in the database rather than loading every slot ever.
  const [equipments, slotCounts] = await Promise.all([
    db.equipment.findMany({
      select: { id: true, name: true, description: true, imageUrl: true, availability: true },
    }),
    db.equipmentSlot.groupBy({
      by: ["equipmentId", "isBooked"],
      _count: { _all: true },
    }),
  ]);

  return equipments.map((eq) => {
    const counts = slotCounts.filter((c) => c.equipmentId === eq.id);
    return {
      id: eq.id,
      name: eq.name,
      description: eq.description,
      imageUrl: eq.imageUrl,
      availability: eq.availability, // Include availability status
      totalSlots: counts.reduce((sum, c) => sum + c._count._all, 0),
      bookedSlots: counts.find((c) => c.isBooked)?._count._all ?? 0,
      status: eq.availability ? "available" : "unavailable", // Only based on availability field
    };
  });
}

/**
 * Get the list of prerequisite workshop IDs that a user has successfully completed for specific equipment
 * @param userId The ID of the user to check prerequisites for
 * @param equipmentId The ID of the equipment to check prerequisites for
 * @returns Array of completed prerequisite workshop IDs
 */
export async function getUserCompletedEquipmentPrerequisites(
  userId: number,
  equipmentId: number,
) {
  if (!userId) return [];

  // First, get all prerequisite IDs for the equipment
  const equipment = await db.equipment.findUnique({
    where: { id: equipmentId },
    include: {
      prerequisites: {
        select: { workshopPrerequisiteId: true },
      },
    },
  });

  if (!equipment || !equipment.prerequisites.length) return [];

  // Get the list of prerequisite IDs
  const prerequisiteIds = equipment.prerequisites.map(
    (p) => p.workshopPrerequisiteId,
  );

  // Find all workshop occurrences the user has completed successfully
  const completedWorkshops = await db.userWorkshop.findMany({
    where: {
      userId: userId,
      workshopId: { in: prerequisiteIds },
      result: "passed",
    },
    select: {
      workshopId: true,
    },
  });

  // Return array of completed prerequisite workshop IDs
  return [...new Set(completedWorkshops.map((cw) => cw.workshopId))];
}

/**
 * Check if a user has completed all required prerequisites for specific equipment
 * @param userId The ID of the user to check
 * @param equipmentId The ID of the equipment to check prerequisites for
 * @returns Boolean indicating if all prerequisites are completed
 */
export async function hasUserCompletedEquipmentPrerequisites(
  userId: number,
  equipmentId: number,
): Promise<boolean> {
  if (!userId) return false;

  const equipment = await db.equipment.findUnique({
    where: { id: equipmentId },
    include: {
      prerequisites: {
        select: { workshopPrerequisiteId: true },
      },
    },
  });

  // If no prerequisites, user can use equipment
  if (!equipment || !equipment.prerequisites.length) return true;

  const completedPrerequisites = await getUserCompletedEquipmentPrerequisites(
    userId,
    equipmentId,
  );
  const requiredPrerequisites = equipment.prerequisites.map(
    (p) => p.workshopPrerequisiteId,
  );

  // Check if user has completed all required prerequisites
  return requiredPrerequisites.every((reqId) =>
    completedPrerequisites.includes(reqId),
  );
}

/**
 * Create a new equipment cancellation record when a user cancels equipment slots
 */
export async function createEquipmentCancellation({
  userId,
  equipmentId,
  paymentIntentId,
  totalSlotsBooked,
  slotsToCancel,
  totalPricePaid,
  cancelledSlotTimes,
}: {
  userId: number;
  equipmentId: number;
  paymentIntentId: string | null;
  totalSlotsBooked: number;
  slotsToCancel: number;
  totalPricePaid: number;
  cancelledSlotTimes: Array<{
    startTime: Date;
    endTime: Date;
    slotId: number;
  }>;
}) {
  // Calculate price to refund (proportional to slots being cancelled)
  const priceToRefund = (totalPricePaid / totalSlotsBooked) * slotsToCancel;

  // Check eligibility for refund (2 days before earliest slot time)
  const earliestSlotTime = new Date(
    Math.min(...cancelledSlotTimes.map((slot) => slot.startTime.getTime())),
  );
  const twoDaysFromNow = addBusinessDays(new Date(), 2);
  const eligibleForRefund = earliestSlotTime > twoDaysFromNow;

  if (paymentIntentId) {
    // Get the total number of slots already refunded for this payment intent
    const existingCancellations = await db.equipmentCancelledBooking.findMany({
      where: {
        userId,
        equipmentId,
        paymentIntentId,
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    // If there are existing cancellations, use the original totalSlotsBooked and totalPricePaid
    let originalTotalSlots = totalSlotsBooked;
    let originalTotalPrice = totalPricePaid;

    if (existingCancellations.length > 0) {
      // Use the original totals from the first cancellation record
      originalTotalSlots = existingCancellations[0].totalSlotsBooked;
      originalTotalPrice = existingCancellations[0].totalPricePaid;
    }

    // Calculate cumulative refunded slots from all previous cancellations
    const totalSlotsAlreadyRefunded = existingCancellations.reduce(
      (total, cancellation) => total + cancellation.slotsRefunded,
      0,
    );

    // Store individual cancellation amount, not cumulative
    const currentSlotsToCancel = slotsToCancel;

    // Recalculate price to refund based on original totals
    const correctPriceToRefund =
      (originalTotalPrice / originalTotalSlots) * slotsToCancel;

    // Always create a new record with individual cancellation amounts
    return await db.equipmentCancelledBooking.create({
      data: {
        userId,
        equipmentId,
        paymentIntentId,
        totalSlotsBooked: originalTotalSlots, // Use original total
        slotsRefunded: currentSlotsToCancel, // Individual cancellation amount, not cumulative
        totalPricePaid: originalTotalPrice, // Use original total price
        priceToRefund: correctPriceToRefund, // Individual refund amount for this cancellation
        eligibleForRefund,
        resolved: false,
        cancelledSlotTimes: cancelledSlotTimes,
      },
    });
  } else {
    // No payment intent, create individual record
    return await db.equipmentCancelledBooking.create({
      data: {
        userId,
        equipmentId,
        paymentIntentId,
        totalSlotsBooked,
        slotsRefunded: slotsToCancel,
        totalPricePaid,
        priceToRefund,
        eligibleForRefund,
        resolved: false,
        cancelledSlotTimes: cancelledSlotTimes,
      },
    });
  }
}
/**
 * Get all equipment cancellation records with user and equipment details
 */
export async function getAllEquipmentCancellations() {
  return await db.equipmentCancelledBooking.findMany({
    include: {
      user: {
        select: {
          firstName: true,
          lastName: true,
          email: true,
        },
      },
      equipment: {
        select: {
          id: true,
          name: true,
          price: true,
        },
      },
    },
    orderBy: {
      cancellationDate: "desc",
    },
  });
}

/**
 * Update the resolved status of an equipment cancellation
 */
export async function updateEquipmentCancellationResolved(
  cancellationId: number,
  resolved: boolean,
) {
  return await db.equipmentCancelledBooking.update({
    where: { id: cancellationId },
    data: { resolved },
  });
}

/**
 * Get equipment cancellations by resolved status
 */
export async function getEquipmentCancellationsByStatus(resolved: boolean) {
  return await db.equipmentCancelledBooking.findMany({
    where: { resolved },
    include: {
      user: {
        select: {
          firstName: true,
          lastName: true,
          email: true,
        },
      },
      equipment: {
        select: {
          id: true,
          name: true,
          price: true,
        },
      },
    },
    orderBy: {
      cancellationDate: "desc",
    },
  });
}
