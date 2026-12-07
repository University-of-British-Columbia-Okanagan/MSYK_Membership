import { useState, useMemo, useEffect } from "react";
import {
  useLoaderData,
  redirect,
  useParams,
  useSearchParams,
  useFetcher,
  Link,
} from "react-router";
import { getRoleUser } from "~/utils/session.server";
import {
  getUserWorkshopRegistrationsByWorkshopId,
  cancelUserWorkshopRegistration,
  cancelMultiDayWorkshopRegistration,
  getWorkshopOccurrence,
  getWorkshopOccurrencesByConnectId,
  getUserWorkshopRegistrationInfo,
  getActiveOccurrencesForWorkshop,
  moveUserWorkshopRegistration,
  getWorkshopSummary,
  getWorkshopSessionInputs,
  getActiveOccurrenceIdsByUser,
  updateMultipleRegistrations,
} from "~/models/workshop.server";
import { db } from "~/utils/db.server";
import { AddAttendeesDialog } from "~/components/ui/Dashboard/AddAttendeesDialog";
import {
  ALL_SESSIONS,
  canRecordAttendance,
  groupOccurrencesIntoSessions,
  resolveSelectedSession,
  type WorkshopSession,
} from "~/utils/workshop-sessions";
import { getUserById } from "~/models/user.server";
import {
  sendAdminWorkshopCancellationEmail,
  sendAdminWorkshopMoveEmail,
} from "~/utils/email.server";
import { logger } from "~/logging/logger";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import AdminAppSidebar from "~/components/ui/Dashboard/AdminAppSidebar";
import AppSidebar from "~/components/ui/Dashboard/AppSidebar";
import { FiSearch, FiChevronDown, FiChevronRight } from "react-icons/fi";
import { ArrowLeft } from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { ConfirmButton } from "~/components/ui/Dashboard/ConfirmButton";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { MoreHorizontal } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  formatBusinessDate,
  formatBusinessDateTime,
  toBusinessDateInput,
} from "~/utils/business-time";

interface Registration {
  id: number;
  result: string;
  status: string;
  date: string | Date;
  paymentIntentId?: string | null;
  addedByAdminId?: number | null;
  user: { id: number; firstName: string; lastName: string; email: string };
  occurrence: {
    id: number;
    startDate: string;
    endDate: string;
    connectId: number | null;
  };
  workshop?: { name: string; type: string };
  priceVariation?: { id: number; name: string; price: number } | null;
}

interface OccurrenceSummary {
  id: number;
  startDate: string;
  endDate: string;
  totalRegistrations: number;
  variationCounts: Record<number, number>;
}

interface WorkshopOccurrencesData {
  workshopCapacity: number;
  hasPriceVariations: boolean;
  priceVariations: { id: number; name: string; capacity: number }[];
  occurrences: OccurrenceSummary[];
}

interface LoaderData {
  roleUser: {
    roleId: number;
    roleName: string;
    userId: number;
  };
  workshop: { id: number; name: string; type: string };
  sessions: WorkshopSession[];
  selectedSession: string | null;
  registrations: Registration[];
  workshopOccurrences: WorkshopOccurrencesData;
  activeOccurrenceIdsByUser: Record<number, number[]>;
}

interface GroupedRegistration {
  userId: number;
  userFirstName: string;
  userLastName: string;
  userEmail: string;
  connectId: number | null;
  isMultiDay: boolean;
  registrations: Registration[];
  allPassed: boolean;
  currentResult: string;
  priceVariation?: { id: number; name: string; price: number } | null;
}

export async function loader({
  request,
  params,
}: {
  request: Request;
  params: { workshopId: string };
}) {
  const roleUser = await getRoleUser(request);

  if (!roleUser || !roleUser.userId) {
    return redirect("/login");
  }

  if (roleUser.roleName.toLowerCase() !== "admin") {
    return redirect("/dashboard/user");
  }

  const workshopId = Number(params.workshopId);
  if (!Number.isInteger(workshopId)) return redirect("/dashboard/admin");

  const workshop = await getWorkshopSummary(workshopId);
  if (!workshop) return redirect("/dashboard/admin");

  const sessionInputs = await getWorkshopSessionInputs(workshopId);
  const sessions = groupOccurrencesIntoSessions(
    sessionInputs.occurrences,
    sessionInputs.registrations
  );
  const selectedSession = resolveSelectedSession(
    sessions,
    new URL(request.url).searchParams.get("occurrence")
  );
  const occurrenceIds =
    selectedSession && selectedSession !== ALL_SESSIONS
      ? sessions.find((s) => s.key === selectedSession)!.occurrenceIds
      : selectedSession === null
        ? []
        : undefined;

  const [registrations, workshopOccurrences] = await Promise.all([
    getUserWorkshopRegistrationsByWorkshopId(workshopId, { occurrenceIds }),
    getActiveOccurrencesForWorkshop(workshopId),
  ]);
  const activeOccurrenceIdsByUser = await getActiveOccurrenceIdsByUser(
    workshopId,
    Array.from(new Set(registrations.map((r) => r.userId)))
  );

  return {
    roleUser,
    workshop,
    sessions,
    selectedSession,
    registrations,
    workshopOccurrences,
    activeOccurrenceIdsByUser,
  };
}

export async function action({
  request,
  params,
}: {
  request: Request;
  params: { workshopId: string };
}) {
  const roleUser = await getRoleUser(request);
  if (!roleUser?.userId) return redirect("/login");
  if (roleUser.roleName.toLowerCase() !== "admin") return redirect("/dashboard/user");

  const formData = await request.formData();
  const actionType = formData.get("actionType") as string;

  if (actionType === "updateResults" || actionType === "passAll") {
    const workshopId = Number(params.workshopId);
    const newResult =
      actionType === "passAll" ? "passed" : String(formData.get("newResult"));
    if (!["passed", "failed", "pending"].includes(newResult)) {
      return { error: "Invalid result" };
    }
    let requestedIds: number[];
    try {
      requestedIds = (JSON.parse(String(formData.get("registrationIds"))) as unknown[])
        .map(Number)
        .filter(Number.isInteger);
    } catch {
      return { error: "Invalid registrations" };
    }

    // Only rows of this workshop; Pass All only ever touches pending rows.
    const rows = await db.userWorkshop.findMany({
      where: {
        id: { in: requestedIds },
        workshopId,
        ...(actionType === "passAll" ? { result: "pending" } : {}),
      },
      select: { id: true },
    });
    const ids = rows.map((r) => r.id);
    if (ids.length === 0) return { success: true, updated: 0 };

    try {
      await updateMultipleRegistrations(ids, newResult);
      logger.info(
        `Admin ${roleUser.userId} set ${ids.length} registration(s) to ${newResult} in workshop ${workshopId}`,
        { registrationIds: ids, url: request.url }
      );
      return { success: true, updated: ids.length };
    } catch (error) {
      logger.error(`Error updating registration results: ${error}`, { url: request.url });
      return { error: "Failed to update results" };
    }
  }

  if (actionType === "adminCancelRegistration") {
    const targetUserId = Number(formData.get("userId"));
    const workshopId = Number(params.workshopId);
    const isMultiDay = formData.get("isMultiDay") === "true";
    const occurrenceId = formData.get("occurrenceId") ? Number(formData.get("occurrenceId")) : undefined;
    const connectId = formData.get("connectId") ? Number(formData.get("connectId")) : undefined;

    try {
      const [workshop, targetUser] = await Promise.all([
        getWorkshopSummary(workshopId),
        getUserById(targetUserId),
      ]);

      if (!targetUser) throw new Error("User not found");
      if (!workshop) throw new Error("Workshop not found");

      if (isMultiDay && connectId) {
        const occurrences = await getWorkshopOccurrencesByConnectId(workshopId, connectId);

        const regInfo = await getUserWorkshopRegistrationInfo(targetUserId, workshopId);
        const priceVariationForEmail = regInfo?.priceVariation
          ? { name: regInfo.priceVariation.name, description: regInfo.priceVariation.description, price: regInfo.priceVariation.price }
          : null;

        await cancelMultiDayWorkshopRegistration({ workshopId, connectId, userId: targetUserId, cancelledByAdmin: true });

        const sessions = occurrences.map((occ) => ({
          startDate: new Date(occ.startDate),
          endDate: new Date(occ.endDate),
        }));

        sendAdminWorkshopCancellationEmail({
          userEmail: targetUser.email,
          workshopName: workshop.name,
          sessions,
          basePrice: workshop.price,
          priceVariation: priceVariationForEmail,
        }).catch((err) => logger.error(`Failed to send admin cancellation email: ${err}`, { url: request.url }));

      } else if (occurrenceId) {
        const occurrence = await getWorkshopOccurrence(workshopId, occurrenceId);

        const regInfo = await getUserWorkshopRegistrationInfo(targetUserId, workshopId);
        const priceVariationForEmail = regInfo?.priceVariation
          ? { name: regInfo.priceVariation.name, description: regInfo.priceVariation.description, price: regInfo.priceVariation.price }
          : null;

        await cancelUserWorkshopRegistration({ workshopId, occurrenceId, userId: targetUserId, cancelledByAdmin: true });

        sendAdminWorkshopCancellationEmail({
          userEmail: targetUser.email,
          workshopName: workshop.name,
          startDate: new Date(occurrence.startDate),
          endDate: new Date(occurrence.endDate),
          basePrice: workshop.price,
          priceVariation: priceVariationForEmail,
        }).catch((err) => logger.error(`Failed to send admin cancellation email: ${err}`, { url: request.url }));
      }

      logger.info(`Admin ${roleUser.userId} cancelled registration for user ${targetUserId} in workshop ${workshopId}`, { url: request.url });
      return { success: true, cancelled: true };
    } catch (error) {
      logger.error(`Error admin-cancelling registration: ${error}`, { url: request.url });
      // Both cancel functions refuse when nothing active is left, e.g. it was
      // already cancelled in another tab.
      const alreadyCancelled =
        error instanceof Error && error.message.startsWith("No active registration");
      return {
        error: alreadyCancelled
          ? "This registration was already cancelled. The list now shows the latest state."
          : "Failed to cancel registration",
      };
    }
  }

  if (actionType === "moveRegistration") {
    const targetUserId = Number(formData.get("userId"));
    const workshopId = Number(params.workshopId);
    const fromOccurrenceId = Number(formData.get("fromOccurrenceId"));
    const toOccurrenceId = Number(formData.get("toOccurrenceId"));

    try {
      const [workshop, targetUser] = await Promise.all([
        getWorkshopSummary(workshopId),
        getUserById(targetUserId),
      ]);

      if (!targetUser) throw new Error("User not found");
      if (!workshop) throw new Error("Workshop not found");

      const [fromOccurrence, toOccurrence] = await Promise.all([
        getWorkshopOccurrence(workshopId, fromOccurrenceId),
        getWorkshopOccurrence(workshopId, toOccurrenceId),
      ]);

      // moveUserWorkshopRegistration returns the source registration's priceVariation
      // directly, avoiding the unfiltered getUserWorkshopRegistrationInfo lookup
      const moveResult = await moveUserWorkshopRegistration({
        userId: targetUserId,
        workshopId,
        fromOccurrenceId,
        toOccurrenceId,
      });

      sendAdminWorkshopMoveEmail({
        userEmail: targetUser.email,
        workshopName: workshop.name,
        fromStartDate: new Date(fromOccurrence.startDate),
        fromEndDate: new Date(fromOccurrence.endDate),
        toStartDate: new Date(toOccurrence.startDate),
        toEndDate: new Date(toOccurrence.endDate),
        basePrice: workshop.price,
        priceVariation: moveResult.priceVariation,
      }).catch((err) => logger.error(`Failed to send move email: ${err}`, { url: request.url }));

      logger.info(
        `Admin ${roleUser.userId} moved user ${targetUserId} from occurrence ${fromOccurrenceId} to ${toOccurrenceId} in workshop ${workshopId}`,
        { url: request.url }
      );
      return { success: true, moved: true, toStartDate: toOccurrence.startDate };
    } catch (error) {
      logger.error(`Error moving registration: ${error}`, { url: request.url });
      const message = error instanceof Error ? error.message : "Failed to move registration";
      return { error: message };
    }
  }

  return { error: "Unknown action" };
}

export default function WorkshopUsers() {
  const {
    roleUser,
    workshop,
    sessions,
    selectedSession,
    registrations,
    workshopOccurrences,
    activeOccurrenceIdsByUser,
  } = useLoaderData<LoaderData>();
  const { workshopId } = useParams();
  const [, setSearchParams] = useSearchParams();

  const isAdmin =
    roleUser &&
    roleUser.roleId === 2 &&
    roleUser.roleName.toLowerCase() === "admin";

  const [searchUser, setSearchUser] = useState("");
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [resultFilter, setResultFilter] = useState("all");
  const [dateFilter, setDateFilter] = useState("");
  const [sortBy, setSortBy] = useState<
    "lastName" | "firstName" | "occurrenceDate" | "registrationDate"
  >("lastName");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [cancelError, setCancelError] = useState<string | null>(null);

  // Move dialog state
  const [moveGroup, setMoveGroup] = useState<GroupedRegistration | null>(null);
  const [moveTargetId, setMoveTargetId] = useState<string>("");
  const [moveError, setMoveError] = useState<string | null>(null);

  const workshopName = workshop?.name ?? "This Workshop";
  const workshopType = workshop?.type ?? "";

  const isOrientation = workshopType.toLowerCase() === "orientation";

  // Every session's registrations, not just the one on screen, so the move
  // dialog never offers an occurrence the user already holds.
  const activeOccurrencesByUser = useMemo(() => {
    const map = new Map<number, Set<number>>();
    Object.entries(activeOccurrenceIdsByUser).forEach(([userId, ids]) =>
      map.set(Number(userId), new Set(ids))
    );
    return map;
  }, [activeOccurrenceIdsByUser]);

  // Given a group, return the occurrences the user can be moved to
  const getAvailableTargetOccurrences = (group: GroupedRegistration): OccurrenceSummary[] => {
    const fromOccurrenceId = group.registrations[0].occurrence.id;
    const userOccurrences = activeOccurrencesByUser.get(group.userId) ?? new Set<number>();

    return workshopOccurrences.occurrences.filter((occ) => {
      if (occ.id === fromOccurrenceId) return false;
      if (userOccurrences.has(occ.id)) return false;
      if (occ.totalRegistrations >= workshopOccurrences.workshopCapacity) return false;
      if (group.priceVariation) {
        const varCap =
          workshopOccurrences.priceVariations.find((v) => v.id === group.priceVariation!.id)
            ?.capacity ?? 0;
        const varCount = occ.variationCounts[group.priceVariation.id] ?? 0;
        if (varCount >= varCap) return false;
      }
      return true;
    });
  };

  const groupedRegistrations = useMemo(() => {
    const groups = new Map<string, GroupedRegistration>();

    registrations.forEach((reg) => {
      const connectId = reg.occurrence.connectId;
      const key = `${reg.user.id}-${connectId || reg.occurrence.id}`;

      if (!groups.has(key)) {
        const isMultiDay = connectId !== null;
        groups.set(key, {
          userId: reg.user.id,
          userFirstName: reg.user.firstName,
          userLastName: reg.user.lastName,
          userEmail: reg.user.email,
          connectId: connectId,
          isMultiDay: isMultiDay,
          registrations: [],
          allPassed: true,
          currentResult: reg.result,
          priceVariation: reg.priceVariation,
        });
      }

      const group = groups.get(key)!;
      group.registrations.push(reg);

      if (reg.result !== "passed") {
        group.allPassed = false;
      }
    });

    return Array.from(groups.values());
  }, [registrations]);

  const getGroupEffectiveResult = (group: GroupedRegistration): string => {
    const results = group.registrations.map((r) => r.result);
    if (results.every((r) => r === "cancelled")) return "cancelled";
    const nonCancelled = results.filter((r) => r !== "cancelled");
    if (nonCancelled.length === 0) return "cancelled";
    if (nonCancelled.some((r) => r === "failed")) return "failed";
    if (nonCancelled.every((r) => r === "passed")) return "passed";
    return "pending";
  };

  const filteredGroups = useMemo(() => {
    return groupedRegistrations.filter((group) => {
      const userName =
        `${group.userFirstName} ${group.userLastName}`.toLowerCase();
      if (searchUser !== "" && !userName.includes(searchUser.toLowerCase()))
        return false;

      if (resultFilter !== "all") {
        if (getGroupEffectiveResult(group) !== resultFilter) return false;
      }

      if (dateFilter) {
        const hasMatchingDate = group.registrations.some((reg) => {
          return toBusinessDateInput(reg.occurrence.startDate) === dateFilter;
        });
        if (!hasMatchingDate) return false;
      }

      return true;
    });
  }, [groupedRegistrations, searchUser, resultFilter, dateFilter]);

  const sortedGroups = useMemo(() => {
    return filteredGroups.slice().sort((a, b) => {
      let cmp = 0;
      if (sortBy === "occurrenceDate") {
        cmp =
          new Date(a.registrations[0].occurrence.startDate).getTime() -
          new Date(b.registrations[0].occurrence.startDate).getTime();
      } else if (sortBy === "registrationDate") {
        cmp =
          new Date(a.registrations[0].date as string).getTime() -
          new Date(b.registrations[0].date as string).getTime();
      } else if (sortBy === "firstName") {
        cmp =
          a.userFirstName.localeCompare(b.userFirstName) ||
          a.userLastName.localeCompare(b.userLastName);
      } else {
        cmp =
          a.userLastName.localeCompare(b.userLastName) ||
          a.userFirstName.localeCompare(b.userFirstName);
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [filteredGroups, sortBy, sortDir]);

  const toggleGroup = (key: string) => {
    setExpandedGroups((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(key)) {
        newSet.delete(key);
      } else {
        newSet.add(key);
      }
      return newSet;
    });
  };

  // Fetchers rather than fetch(): a plain POST to the page URL returns the page's
  // HTML, so the action's error never reached the banner and failures looked like success.
  const cancelFetcher = useFetcher<{ success?: boolean; cancelled?: boolean; error?: string }>();
  const moveFetcher = useFetcher<{
    success?: boolean;
    moved?: boolean;
    toStartDate?: string;
    error?: string;
  }>();
  const moveLoading = moveFetcher.state !== "idle";
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    if (cancelFetcher.state !== "idle" || !cancelFetcher.data) return;
    if (cancelFetcher.data.error) {
      setCancelError(cancelFetcher.data.error);
    } else if (cancelFetcher.data.cancelled) {
      setSuccessMessage("Registration cancelled. A cancellation email was sent to the member.");
    }
  }, [cancelFetcher.state, cancelFetcher.data]);

  useEffect(() => {
    if (moveFetcher.state !== "idle" || !moveFetcher.data) return;
    if (moveFetcher.data.error) {
      setMoveError(moveFetcher.data.error);
    } else if (moveFetcher.data.moved) {
      setMoveGroup(null);
      setMoveTargetId("");
      setSuccessMessage(
        moveFetcher.data.toStartDate
          ? `Moved to ${formatBusinessDateTime(moveFetcher.data.toStartDate)}. The member was emailed.`
          : "Registration moved. The member was emailed."
      );
    }
  }, [moveFetcher.state, moveFetcher.data]);

  const handleAdminCancelRegistration = (group: GroupedRegistration) => {
    setCancelError(null);
    setSuccessMessage(null);
    const formData = new FormData();
    formData.append("actionType", "adminCancelRegistration");
    formData.append("userId", String(group.userId));
    formData.append("isMultiDay", String(group.isMultiDay));
    if (group.isMultiDay && group.connectId !== null) {
      formData.append("connectId", String(group.connectId));
    } else {
      formData.append("occurrenceId", String(group.registrations[0].occurrence.id));
    }
    cancelFetcher.submit(formData, { method: "post" });
  };

  const handleMoveRegistration = () => {
    if (!moveGroup || !moveTargetId) return;
    setMoveError(null);
    setSuccessMessage(null);
    const formData = new FormData();
    formData.append("actionType", "moveRegistration");
    formData.append("userId", String(moveGroup.userId));
    formData.append("fromOccurrenceId", String(moveGroup.registrations[0].occurrence.id));
    formData.append("toOccurrenceId", moveTargetId);
    moveFetcher.submit(formData, { method: "post" });
  };

  const [resultError, setResultError] = useState<string | null>(null);
  // Bumped when a save fails so every result dropdown re-reads the saved value.
  const [resultsVersion, setResultsVersion] = useState(0);

  // A fetcher, not fetch(): a plain POST to the page URL gets the page's HTML
  // back, so an error from the action never reached the banner.
  const resultsFetcher = useFetcher<{ success?: boolean; error?: string }>();
  useEffect(() => {
    if (resultsFetcher.state === "idle" && resultsFetcher.data?.error) {
      setResultError(resultsFetcher.data.error);
      setResultsVersion((v) => v + 1);
    }
  }, [resultsFetcher.state, resultsFetcher.data]);

  const submitResults = (
    actionType: "passAll" | "updateResults",
    registrationIds: number[],
    newResult?: string
  ) => {
    setResultError(null);
    setSuccessMessage(null);
    const formData = new FormData();
    formData.append("actionType", actionType);
    formData.append("registrationIds", JSON.stringify(registrationIds));
    if (newResult) formData.append("newResult", newResult);
    resultsFetcher.submit(formData, { method: "post" });
  };

  const handlePassAll = async () => {
    const registrationIds = sortedGroups.flatMap((group) =>
      group.registrations
        .filter((reg) => reg.result === "pending")
        .map((reg) => reg.id)
    );
    if (registrationIds.length === 0) return;
    submitResults("passAll", registrationIds);
  };

  const handleUpdateGroupResult = async (
    group: GroupedRegistration,
    newResult: string
  ) => {
    submitResults(
      "updateResults",
      group.registrations.map((reg) => reg.id),
      newResult
    );
  };

  const attendeesFetcher = useFetcher<{ success?: boolean; error?: string }>();
  useEffect(() => {
    if (attendeesFetcher.state === "idle" && attendeesFetcher.data?.error) {
      setResultError(attendeesFetcher.data.error);
    }
  }, [attendeesFetcher.state, attendeesFetcher.data]);

  const handleRemoveAdminAdded = (group: GroupedRegistration) => {
    setResultError(null);
    setSuccessMessage(null);
    attendeesFetcher.submit(
      {
        intent: "remove",
        workshopId: String(workshop.id),
        registrationIds: JSON.stringify(group.registrations.map((r) => r.id)),
      },
      { method: "post", action: "/api/admin/attendees" }
    );
  };

  const [addAttendeesOpen, setAddAttendeesOpen] = useState(false);
  const currentSession =
    selectedSession && selectedSession !== ALL_SESSIONS
      ? sessions.find((s) => s.key === selectedSession) ?? null
      : null;
  const currentSessionRecordable = currentSession ? canRecordAttendance(currentSession) : false;

  const formatSessionLabel = (session: WorkshopSession) => {
    const when = session.isMultiDay
      ? `${formatBusinessDate(session.startDate)} to ${formatBusinessDate(session.endDate)}, ${session.occurrenceIds.length} days`
      : formatBusinessDateTime(session.startDate);
    const status = session.cancelled ? ", cancelled" : "";
    return `${when} (${session.registeredCount} registered${status})`;
  };

  // Available occurrences for the currently-open move dialog
  const moveAvailableOccurrences = moveGroup
    ? getAvailableTargetOccurrences(moveGroup)
    : [];

  return (
    <SidebarProvider>
      <div className="absolute inset-0 flex">
        {isAdmin ? <AdminAppSidebar /> : <AppSidebar />}
        <main className="flex-grow p-6 overflow-auto">
          {/* Mobile Header with Sidebar Trigger */}
          <div className="flex items-center gap-4 mb-6 md:hidden">
            <SidebarTrigger />
            <h1 className="text-xl font-bold">Workshop Users</h1>
          </div>

          {/* Back to Workshop Button */}
          <div className="mb-6 flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              onClick={() =>
                (window.location.href = `/dashboard/workshops/${workshopId}`)
              }
              className="flex items-center gap-2 text-gray-600 hover:text-gray-800"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to Workshop
            </Button>
            <Button asChild variant="outline" className="text-gray-600 hover:text-gray-800">
              <Link to="/dashboard/admin/workshop/users">View all registrations</Link>
            </Button>
          </div>

          <h1 className="text-2xl font-bold mb-4 hidden md:block">
            Users Registered for {workshopName}
          </h1>
          <div className="flex flex-col gap-2 mb-6 sm:flex-row sm:items-center">
            <label
              htmlFor="session-picker"
              className="text-sm font-medium text-gray-700 whitespace-nowrap"
            >
              Session:
            </label>
            {sessions.length === 0 ? (
              <p className="text-sm text-gray-500">
                This workshop has no sessions yet.
              </p>
            ) : (
              <Select
                value={selectedSession ?? ALL_SESSIONS}
                onValueChange={(value) =>
                  setSearchParams({ occurrence: value }, { preventScrollReset: true })
                }
              >
                <SelectTrigger id="session-picker" className="w-full sm:w-[28rem]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_SESSIONS}>All sessions</SelectItem>
                  {sessions.map((session) => (
                    <SelectItem key={session.key} value={session.key}>
                      {formatSessionLabel(session)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-6">
            <FiSearch className="text-gray-500" />
            <Input
              placeholder="Search by first/last name"
              value={searchUser}
              onChange={(e) => setSearchUser(e.target.value)}
              className="w-full md:w-64"
            />
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <div>
                    <ConfirmButton
                      confirmTitle="Confirm Pass All"
                      confirmDescription="Are you sure you want to mark all filtered registrations as passed?"
                      onConfirm={handlePassAll}
                      buttonLabel="Pass All"
                      buttonClassName="bg-indigo-500 hover:bg-indigo-600 text-white"
                    />
                  </div>
                </TooltipTrigger>
                <TooltipContent>
                  <p>Passes all users with status "pending"</p>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
            {currentSession && (
              <Button
                type="button"
                variant="outline"
                onClick={() => setAddAttendeesOpen(true)}
                disabled={!currentSessionRecordable}
                className="whitespace-nowrap"
              >
                Add attendees
              </Button>
            )}
          </div>

          {currentSession && !currentSessionRecordable && (
            <p className="-mt-4 mb-6 text-sm leading-relaxed text-gray-500">
              {currentSession.anyDayCancelled
                ? "Attendance cannot be recorded on a cancelled session."
                : "Attendance can be recorded from this session's last day onward."}
            </p>
          )}
          {currentSession && (
            <AddAttendeesDialog
              open={addAttendeesOpen}
              onOpenChange={setAddAttendeesOpen}
              session={{
                occurrenceId: Number(currentSession.key),
                label: `${workshopName} on ${formatSessionLabel(currentSession).replace(/ \(.*\)$/, "")}`,
              }}
            />
          )}

          {/* Filter / Sort Controls */}
          <div className="flex flex-wrap items-center gap-3 mb-6">
            <div className="flex items-center gap-2">
              <span className="text-sm text-gray-600 whitespace-nowrap">
                Result:
              </span>
              <Select value={resultFilter} onValueChange={setResultFilter}>
                <SelectTrigger className="w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Results</SelectItem>
                  <SelectItem value="passed">Passed</SelectItem>
                  <SelectItem value="failed">Failed</SelectItem>
                  <SelectItem value="pending">Pending</SelectItem>
                  <SelectItem value="cancelled">Cancelled</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-sm text-gray-600 whitespace-nowrap">
                Date:
              </span>
              <Input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="w-40"
              />
              {dateFilter && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setDateFilter("")}
                  className="h-8 px-2 text-gray-500"
                >
                  Clear
                </Button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-sm text-gray-600 whitespace-nowrap">
                Sort:
              </span>
              <Select
                value={sortBy}
                onValueChange={(v) =>
                  setSortBy(
                    v as "lastName" | "firstName" | "occurrenceDate" | "registrationDate"
                  )
                }
              >
                <SelectTrigger className="w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="lastName">Last Name (A–Z)</SelectItem>
                  <SelectItem value="firstName">First Name (A–Z)</SelectItem>
                  <SelectItem value="registrationDate">
                    Registration Date
                  </SelectItem>
                  <SelectItem value="occurrenceDate">
                    Occurrence Date(s)
                  </SelectItem>
                </SelectContent>
              </Select>
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  setSortDir((d) => (d === "asc" ? "desc" : "asc"))
                }
                className="h-8 px-2 text-gray-500"
              >
                {sortDir === "asc" ? "↑ Asc" : "↓ Desc"}
              </Button>
            </div>

            {(resultFilter !== "all" || dateFilter) && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setResultFilter("all");
                  setDateFilter("");
                }}
                className="h-8 text-gray-500"
              >
                Clear filters
              </Button>
            )}
          </div>

          {successMessage && (
            <div
              role="status"
              className="mb-4 px-4 py-3 rounded-lg bg-green-50 border border-green-200 text-green-800 text-sm leading-relaxed"
            >
              {successMessage}
            </div>
          )}

          {cancelError && (
            <div role="alert" className="mb-4 px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm leading-relaxed">
              {cancelError}
            </div>
          )}

          {resultError && (
            <div className="mb-4 px-4 py-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm">
              {resultError}
            </div>
          )}

          {/* Grouped Registrations Table */}
          <div className="border rounded-lg overflow-x-auto">
            <table className="w-full min-w-[700px]">
              <thead className="bg-gray-50 border-b">
                <tr>
                  <th className="px-4 py-3 text-left text-sm font-medium text-gray-700">
                    First Name
                  </th>
                  <th className="px-4 py-3 text-left text-sm font-medium text-gray-700">
                    Last Name
                  </th>
                  <th className="px-4 py-3 text-left text-sm font-medium text-gray-700">
                    Email
                  </th>
                  <th className="px-4 py-3 text-left text-sm font-medium text-gray-700 hidden md:table-cell">
                    Price Variation
                  </th>
                  <th className="px-4 py-3 text-left text-sm font-medium text-gray-700">
                    Result
                  </th>
                  <th className="px-4 py-3 text-left text-sm font-medium text-gray-700 hidden md:table-cell">
                    Registration Date
                  </th>
                  <th className="px-4 py-3 text-left text-sm font-medium text-gray-700">
                    Occurrence Date(s)
                  </th>
                  <th className="px-4 py-3 text-left text-sm font-medium text-gray-700 sticky right-0 bg-gray-50 border-l border-gray-200">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {sortedGroups.length === 0 ? (
                  <tr>
                    <td
                      colSpan={8}
                      className="px-4 py-8 text-center text-gray-500"
                    >
                      {groupedRegistrations.length === 0
                        ? "No users registered for this workshop"
                        : "No users match the current filters"}
                    </td>
                  </tr>
                ) : (
                  sortedGroups.map((group) => {
                    const groupKey = `${group.userId}-${group.connectId || group.registrations[0].occurrence.id}`;
                    const isExpanded = expandedGroups.has(groupKey);
                    const firstReg = group.registrations[0];
                    const effectiveResult = getGroupEffectiveResult(group);
                    const isActive = effectiveResult !== "cancelled";
                    // Only rows an admin recorded can be removed; anything a member
                    // registered for goes through the normal cancellation and refund flow.
                    const addedByAdmin = group.registrations.every((r) => r.addedByAdminId != null);
                    const canMove =
                      isActive &&
                      !group.isMultiDay &&
                      getAvailableTargetOccurrences(group).length > 0;

                    return (
                      <tr key={groupKey} className="hover:bg-gray-50 group">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            {group.isMultiDay && (
                              <button
                                onClick={() => toggleGroup(groupKey)}
                                className="text-gray-500 hover:text-gray-700"
                              >
                                {isExpanded ? (
                                  <FiChevronDown size={16} />
                                ) : (
                                  <FiChevronRight size={16} />
                                )}
                              </button>
                            )}
                            <span>{group.userFirstName}</span>
                            {addedByAdmin && (
                              <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[0.65rem] font-medium text-indigo-700 whitespace-nowrap">
                                Added by admin
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3">{group.userLastName}</td>
                        <td className="px-4 py-3 text-sm">{group.userEmail}</td>
                        <td className="px-4 py-3 hidden md:table-cell">
                          {group.priceVariation
                            ? `${group.priceVariation.name} ($${group.priceVariation.price})`
                            : "N/A"}
                        </td>
                        <td className="px-4 py-3">
                          {firstReg.status === "Cancelled" ||
                          firstReg.result === "cancelled" ? (
                            <span className="text-gray-500">Cancelled</span>
                          ) : isOrientation ? (
                            <div className="flex items-center gap-2">
                              {/* Keyed on the saved result: the page now refreshes in place
                                  instead of reloading, and defaultValue only applies on mount. */}
                              <Select
                                key={`${firstReg.result}-${resultsVersion}`}
                                defaultValue={firstReg.result}
                                onValueChange={(value) =>
                                  handleUpdateGroupResult(group, value)
                                }
                              >
                                <SelectTrigger className="w-32">
                                  <SelectValue placeholder="Select result" />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="passed">Passed</SelectItem>
                                  <SelectItem value="failed">Failed</SelectItem>
                                  <SelectItem value="pending">
                                    Pending
                                  </SelectItem>
                                </SelectContent>
                              </Select>
                              {group.isMultiDay && (
                                <span className="text-xs text-gray-500">
                                  ({group.registrations.length} dates)
                                </span>
                              )}
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <span>{firstReg.result || "Pending"}</span>
                              {group.isMultiDay && (
                                <span className="text-xs text-gray-500">
                                  ({group.registrations.length} dates)
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 hidden md:table-cell">
                          {firstReg.date
                            ? formatBusinessDateTime(firstReg.date)
                            : "N/A"}
                        </td>
                        <td className="px-4 py-3">
                          {group.isMultiDay ? (
                            <div className="text-sm">
                              <div>
                                {formatBusinessDate(group.registrations[0].occurrence.startDate)}{" "}
                                -{" "}
                                {formatBusinessDate(
                                  group.registrations[
                                    group.registrations.length - 1
                                  ].occurrence.endDate
                                )}
                              </div>
                              {isExpanded && (
                                <div className="mt-2 space-y-1 text-xs text-gray-600 pl-4 border-l-2 border-gray-200">
                                  {group.registrations.map((reg, idx) => (
                                    <div key={reg.id}>
                                      Day {idx + 1}:{" "}
                                      {formatBusinessDateTime(reg.occurrence.startDate)}{" "}
                                      -{" "}
                                      {formatBusinessDateTime(reg.occurrence.endDate)}
                                      <span
                                        className={`ml-2 px-1 rounded ${
                                          reg.result === "passed"
                                            ? "bg-green-100 text-green-800"
                                            : reg.result === "failed"
                                              ? "bg-red-100 text-red-800"
                                              : "bg-yellow-100 text-yellow-800"
                                        }`}
                                      >
                                        {reg.result}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="text-sm">
                              {formatBusinessDateTime(firstReg.occurrence.startDate)}{" "}
                              -{" "}
                              {formatBusinessDateTime(firstReg.occurrence.endDate)}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 sticky right-0 bg-white group-hover:bg-gray-50 border-l border-gray-200">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="sm" className="h-8 w-8 p-0">
                                <MoreHorizontal className="h-4 w-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {isActive ? (
                                <>
                                  {canMove && (
                                    <DropdownMenuItem
                                      onSelect={() => {
                                        setMoveGroup(group);
                                        setMoveTargetId("");
                                        setMoveError(null);
                                      }}
                                    >
                                      Move to Different Date
                                    </DropdownMenuItem>
                                  )}
                                  {addedByAdmin ? (
                                  <ConfirmButton
                                    confirmTitle="Remove attendance"
                                    confirmDescription={`Remove ${group.userFirstName} ${group.userLastName} from this session? Use this only if they were added by mistake. No email is sent.`}
                                    onConfirm={() => handleRemoveAdminAdded(group)}
                                    buttonLabel="Remove (added by mistake)"
                                    buttonClassName="w-full justify-start px-2 py-1.5 text-sm text-red-600 hover:text-red-700 hover:bg-red-50 bg-transparent border-0 shadow-none font-normal rounded-sm h-auto"
                                  />
                                  ) : (
                                  <ConfirmButton
                                    confirmTitle="Cancel Registration"
                                    confirmDescription={
                                      group.isMultiDay
                                        ? `Cancel ${group.userFirstName} ${group.userLastName}'s registration for all ${group.registrations.length} session(s)? A cancellation email will be sent to them.`
                                        : `Cancel ${group.userFirstName} ${group.userLastName}'s registration? A cancellation email will be sent to them.`
                                    }
                                    onConfirm={() => handleAdminCancelRegistration(group)}
                                    buttonLabel="Cancel Registration"
                                    buttonClassName="w-full justify-start px-2 py-1.5 text-sm text-red-600 hover:text-red-700 hover:bg-red-50 bg-transparent border-0 shadow-none font-normal rounded-sm h-auto"
                                  />
                                  )}
                                </>
                              ) : (
                                <DropdownMenuItem disabled className="text-gray-400">
                                  Registration cancelled
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Move Registration Dialog */}
          <Dialog
            open={moveGroup !== null}
            onOpenChange={(open) => {
              if (!open) {
                setMoveGroup(null);
                setMoveTargetId("");
                setMoveError(null);
              }
            }}
          >
            <DialogContent className="w-[calc(100%-2rem)] sm:w-full mx-auto sm:max-w-lg rounded-lg overflow-visible">
              <DialogHeader>
                <DialogTitle>
                  Move {moveGroup?.userFirstName} {moveGroup?.userLastName}&apos;s Registration
                </DialogTitle>
              </DialogHeader>

              {moveGroup && (
                <div className="space-y-4 py-2">
                  <div className="rounded-md bg-gray-50 border border-gray-200 p-3 text-sm text-gray-700 space-y-1">
                    <div>
                      <span className="font-medium">Current date: </span>
                      {formatBusinessDateTime(moveGroup.registrations[0].occurrence.startDate)}{" "}
                      &ndash;{" "}
                      {formatBusinessDateTime(moveGroup.registrations[0].occurrence.endDate)}
                    </div>
                    {moveGroup.priceVariation && (
                      <div>
                        <span className="font-medium">Pricing option: </span>
                        {moveGroup.priceVariation.name} (${moveGroup.priceVariation.price})
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-sm font-medium text-gray-700">
                      Move to
                    </label>
                    {moveAvailableOccurrences.length === 0 ? (
                      <p className="text-sm text-gray-500 mt-1">
                        No available dates to move this registration to.
                      </p>
                    ) : (
                      <Select value={moveTargetId} onValueChange={setMoveTargetId}>
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="Select a date…" />
                        </SelectTrigger>
                        <SelectContent className="z-[200] max-h-60 overflow-y-auto">
                          {moveAvailableOccurrences.map((occ) => {
                            const spotsLeft =
                              workshopOccurrences.workshopCapacity - occ.totalRegistrations;
                            return (
                              <SelectItem key={occ.id} value={String(occ.id)}>
                                {formatBusinessDateTime(occ.startDate)} &ndash;{" "}
                                {formatBusinessDateTime(occ.endDate)}
                                {" "}({spotsLeft} spot{spotsLeft !== 1 ? "s" : ""} left)
                              </SelectItem>
                            );
                          })}
                        </SelectContent>
                      </Select>
                    )}
                  </div>

                  {moveError && (
                    <p className="text-sm text-red-600">{moveError}</p>
                  )}
                </div>
              )}

              <DialogFooter className="gap-2 sm:gap-0">
                <Button
                  variant="outline"
                  onClick={() => {
                    setMoveGroup(null);
                    setMoveTargetId("");
                    setMoveError(null);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  onClick={handleMoveRegistration}
                  disabled={!moveTargetId || moveLoading || moveAvailableOccurrences.length === 0}
                >
                  {moveLoading ? "Moving…" : "Move Registration"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </main>
      </div>
    </SidebarProvider>
  );
}
