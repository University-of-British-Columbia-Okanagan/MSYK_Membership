// The single definition of how a role level is earned. Used by the 15s sync
// cron, by every admin action that changes an orientation result, and by the
// production dry-run script, so the three can never disagree.

export const ROLE_LEVEL_MEMBERSHIP_STATUSES = ["active", "ending", "cancelled"];

/** Prisma `select` that loads exactly what `deriveRoleLevel` needs. */
export const ROLE_LEVEL_USER_SELECT = {
  id: true,
  roleLevel: true,
  allowLevel4: true,
  userWorkshops: {
    where: {
      result: { equals: "passed", mode: "insensitive" as const },
      workshop: { type: { equals: "orientation", mode: "insensitive" as const } },
    },
    select: { id: true },
  },
  userMemberships: {
    where: { status: { in: ROLE_LEVEL_MEMBERSHIP_STATUSES } },
    select: { membershipPlan: { select: { needAdminPermission: true } } },
  },
};

export type RoleLevelInputs = {
  allowLevel4: boolean;
  userWorkshops: unknown[];
  userMemberships: Array<{ membershipPlan: { needAdminPermission: boolean } }>;
};

/**
 * Strict AND chain: 1 registered, 2 + passed orientation, 3 + membership,
 * 4 + a needAdminPermission plan and allowLevel4.
 */
export function deriveRoleLevel(user: RoleLevelInputs): number {
  const hasCompletedOrientation = user.userWorkshops.length > 0;
  const hasActiveMembership = user.userMemberships.length > 0;
  const hasAdminPermissionPlan = user.userMemberships.some(
    (m) => m.membershipPlan.needAdminPermission
  );

  if (hasCompletedOrientation && hasActiveMembership && hasAdminPermissionPlan && user.allowLevel4) {
    return 4;
  }
  if (hasCompletedOrientation && hasActiveMembership) return 3;
  if (hasCompletedOrientation) return 2;
  return 1;
}
