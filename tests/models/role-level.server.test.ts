import { createDbMock } from "tests/helpers/db.mock";

jest.mock("~/utils/db.server", () => createDbMock());
jest.mock("~/services/access-control-sync.server", () => ({
  syncUserDoorAccess: jest.fn().mockResolvedValue(undefined),
}));

import { db } from "~/utils/db.server";
import { syncUserDoorAccess } from "~/services/access-control-sync.server";
import { recomputeUserRoleLevel } from "~/models/role-level.server";
import { ROLE_LEVEL_USER_SELECT } from "~/utils/role-level-rules";

const mockDb = db as any;
const row = (overrides: Record<string, unknown> = {}) => ({
  id: 3,
  roleLevel: 1,
  allowLevel4: false,
  userWorkshops: [],
  userMemberships: [],
  ...overrides,
});

describe("recomputeUserRoleLevel", () => {
  beforeEach(() => jest.clearAllMocks());

  it("loads the user with the shared select", async () => {
    mockDb.user.findUnique.mockResolvedValue(row());

    await recomputeUserRoleLevel(3);

    expect(mockDb.user.findUnique).toHaveBeenCalledWith({
      where: { id: 3 },
      select: ROLE_LEVEL_USER_SELECT,
    });
  });

  it("saves a changed level and syncs door access", async () => {
    mockDb.user.findUnique.mockResolvedValue(row({ userWorkshops: [{ id: 1 }] }));

    const result = await recomputeUserRoleLevel(3);

    expect(result).toEqual({ userId: 3, previousLevel: 1, level: 2 });
    expect(mockDb.user.update).toHaveBeenCalledWith({ where: { id: 3 }, data: { roleLevel: 2 } });
    expect(syncUserDoorAccess).toHaveBeenCalledWith(3);
  });

  it("does nothing when the level is already right", async () => {
    mockDb.user.findUnique.mockResolvedValue(row({ roleLevel: 2, userWorkshops: [{ id: 1 }] }));

    const result = await recomputeUserRoleLevel(3);

    expect(result).toEqual({ userId: 3, previousLevel: 2, level: 2 });
    expect(mockDb.user.update).not.toHaveBeenCalled();
    expect(syncUserDoorAccess).not.toHaveBeenCalled();
  });

  it("returns null for a user that no longer exists", async () => {
    mockDb.user.findUnique.mockResolvedValue(null);

    expect(await recomputeUserRoleLevel(99)).toBeNull();
    expect(mockDb.user.update).not.toHaveBeenCalled();
  });
});
