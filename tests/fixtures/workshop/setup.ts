import { createDbMock } from "tests/helpers/db.mock";

// Setup all module mocks for workshop tests
jest.mock("~/utils/db.server", () => createDbMock());
jest.mock("~/utils/session.server");
jest.mock("~/models/equipment.server");
jest.mock("~/utils/googleCalendar.server");
// Role level recomputes sync Brivo door access; never reach the real service from a unit test.
jest.mock("~/services/access-control-sync.server", () => ({
  syncUserDoorAccess: jest.fn().mockResolvedValue(undefined),
}));
// Without this the real sync ran and sent live requests to the Stripe test account
// from every workshop suite, logging after the suite had finished.
jest.mock("~/services/stripe-sync.server", () => ({
  syncWorkshopToStripe: jest.fn().mockResolvedValue(undefined),
  archiveStripeProduct: jest.fn().mockResolvedValue(undefined),
}));

// Re-export commonly used imports for convenience
export { db } from "~/utils/db.server";
export { getUser } from "~/utils/session.server";
export {
  createEquipmentSlotsForOccurrence,
  bulkBookEquipment,
} from "~/models/equipment.server";
export {
  createEventForOccurrence,
  updateEventForOccurrence,
  deleteEventForOccurrence,
} from "~/utils/googleCalendar.server";

/**
 * Helper to get typed mock functions for workshop tests
 */
export const getWorkshopMocks = () => {
  const { db } = require("~/utils/db.server");
  const { createEquipmentSlotsForOccurrence } = require("~/models/equipment.server");
  const {
    createEventForOccurrence,
    updateEventForOccurrence,
    deleteEventForOccurrence,
  } = require("~/utils/googleCalendar.server");

  return {
    db,
    mockCreateEquipmentSlotsForOccurrence: createEquipmentSlotsForOccurrence as jest.Mock,
    mockCreateEventForOccurrence: createEventForOccurrence as jest.Mock,
    mockUpdateEventForOccurrence: updateEventForOccurrence as jest.Mock,
    mockDeleteEventForOccurrence: deleteEventForOccurrence as jest.Mock,
  };
};

