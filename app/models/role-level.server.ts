import { db } from "../utils/db.server";
import { syncUserDoorAccess } from "~/services/access-control-sync.server";
import { ROLE_LEVEL_USER_SELECT, deriveRoleLevel } from "~/utils/role-level-rules";

/**
 * Re-derives one user's role level from their rows and saves it, syncing door
 * access when it changes. Production does not run the 15s sync cron, so any
 * action that changes an orientation result must call this itself.
 */
export async function recomputeUserRoleLevel(userId: number) {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: ROLE_LEVEL_USER_SELECT,
  });
  if (!user) return null;

  const level = deriveRoleLevel(user);
  if (level !== user.roleLevel) {
    await db.user.update({ where: { id: userId }, data: { roleLevel: level } });
    await syncUserDoorAccess(userId);
  }
  return { userId, previousLevel: user.roleLevel, level };
}
