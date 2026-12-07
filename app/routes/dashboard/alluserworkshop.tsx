import { useState, useEffect } from "react";
import { Outlet, Link, useFetcher, useSearchParams } from "react-router-dom";
import AppSidebar from "~/components/ui/Dashboard/AppSidebar";
import AdminAppSidebar from "~/components/ui/Dashboard/AdminAppSidebar";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { getRoleUser } from "~/utils/session.server";
import { useLoaderData, redirect } from "react-router";
import { logger } from "~/logging/logger";
import { FiSearch } from "react-icons/fi";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import {
  ShadTable,
  type ColumnDefinition,
} from "~/components/ui/Dashboard/ShadTable";
import {
  getRegistrationsPage,
  getPendingRegistrationIds,
  updateMultipleRegistrations,
} from "~/models/workshop.server";
import { ConfirmButton } from "~/components/ui/Dashboard/ConfirmButton";
import { formatBusinessDateTime } from "~/utils/business-time";
import {
  REGISTRATIONS_PAGE_SIZE,
  parseRegistrationFilters,
  registrationFiltersToParams,
  type RegistrationFilters,
} from "~/utils/registration-filters";

export async function loader({ request }: { request: Request }) {
  const roleUser = await getRoleUser(request);
  if (!roleUser || roleUser.roleName.toLowerCase() !== "admin") {
    logger.warn(`Unauthorized access attempt to all user workshop page`, {
      userId: roleUser?.userId ?? "unknown",
      role: roleUser?.roleName ?? "none",
      url: request.url,
    });
    return redirect("/dashboard/user");
  }

  // Filtered, sorted and paged in the database; this page used to load every
  // registration ever made and filter in the browser.
  const filters = parseRegistrationFilters(new URL(request.url).searchParams);
  const data = await getRegistrationsPage(filters);
  return { roleUser, filters, ...data };
}

export async function action({ request }: { request: Request }) {
  const roleUser = await getRoleUser(request);
  if (!roleUser?.userId) return redirect("/login");
  if (roleUser.roleName.toLowerCase() !== "admin") return redirect("/dashboard/user");

  const formData = await request.formData();
  const actionType = String(formData.get("actionType"));

  try {
    if (actionType === "updateResult") {
      const registrationId = Number(formData.get("registrationId"));
      const newResult = String(formData.get("newResult"));
      if (!Number.isInteger(registrationId) || !["passed", "failed", "pending"].includes(newResult)) {
        return { error: "Invalid result" };
      }
      await updateMultipleRegistrations([registrationId], newResult);
      logger.info(
        `Admin ${roleUser.userId} set registration ${registrationId} to ${newResult} from all registrations`,
        { url: request.url }
      );
      return { success: true, updated: 1 };
    }

    if (actionType === "passAll") {
      // The server re-reads the filters and finds the pending rows itself, so
      // Pass All never touches failed or cancelled rows, whatever is posted.
      const filters = parseRegistrationFilters(new URLSearchParams(String(formData.get("query") ?? "")));
      const ids = await getPendingRegistrationIds(filters);
      if (ids.length > 0) await updateMultipleRegistrations(ids, "passed");
      logger.info(
        `Admin ${roleUser.userId} passed ${ids.length} pending registration(s) from all registrations`,
        { registrationIds: ids, url: request.url }
      );
      return { success: true, updated: ids.length, passAll: true };
    }
  } catch (error) {
    logger.error(`All registrations ${actionType} failed: ${error}`, { url: request.url });
    return { error: "Failed to update results. Nothing was changed." };
  }

  return { error: "Unknown action" };
}

type LoaderData = Awaited<ReturnType<typeof getRegistrationsPage>> & {
  roleUser: { roleId: number; roleName: string; userId: number };
  filters: RegistrationFilters;
};
type RegistrationRow = LoaderData["rows"][number];

const TYPE_LABELS: Record<RegistrationFilters["type"], string> = {
  all: "All Types",
  orientation: "Orientation",
  workshop: "Workshop",
};
const RESULT_LABELS: Record<RegistrationFilters["result"], string> = {
  all: "All Results",
  passed: "Passed",
  failed: "Failed",
  pending: "Pending",
  cancelled: "Cancelled",
};
const SORT_LABELS: Record<RegistrationFilters["sort"], string> = {
  newest: "Newest session first",
  oldest: "Oldest session first",
  lastName: "Last Name (A–Z)",
  firstName: "First Name (A–Z)",
  registered: "Most recently registered",
};

export default function AllUserWorkshop() {
  const { roleUser, filters, rows, total, pendingCount, page, pageCount } =
    useLoaderData() as unknown as LoaderData;
  const [, setSearchParams] = useSearchParams();

  const isAdmin =
    roleUser &&
    roleUser.roleId === 2 &&
    roleUser.roleName.toLowerCase() === "admin";

  // Any filter change returns to page 1; replace keeps typing out of history.
  const applyFilters = (changes: Partial<RegistrationFilters>, replace = false) =>
    setSearchParams(registrationFiltersToParams({ ...filters, page: 1, ...changes }), {
      replace,
      preventScrollReset: true,
    });

  // Text boxes update the URL shortly after typing stops, not on every key.
  const [nameInput, setNameInput] = useState(filters.name);
  const [workshopInput, setWorkshopInput] = useState(filters.workshop);
  useEffect(() => setNameInput(filters.name), [filters.name]);
  useEffect(() => setWorkshopInput(filters.workshop), [filters.workshop]);
  useEffect(() => {
    if (nameInput.trim() === filters.name && workshopInput.trim() === filters.workshop) return;
    const handle = setTimeout(
      () => applyFilters({ name: nameInput.trim(), workshop: workshopInput.trim() }, true),
      300
    );
    return () => clearTimeout(handle);
  }, [nameInput, workshopInput]); // eslint-disable-line react-hooks/exhaustive-deps

  const resultsFetcher = useFetcher<{ success?: boolean; updated?: number; passAll?: boolean; error?: string }>();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  // Bumped on a failed save so every result dropdown re-reads its saved value.
  const [resultsVersion, setResultsVersion] = useState(0);
  useEffect(() => {
    if (resultsFetcher.state !== "idle" || !resultsFetcher.data) return;
    if (resultsFetcher.data.error) {
      setError(resultsFetcher.data.error);
      setResultsVersion((v) => v + 1);
    } else if (resultsFetcher.data.passAll) {
      const n = resultsFetcher.data.updated ?? 0;
      setSuccess(`Marked ${n} pending registration${n === 1 ? "" : "s"} as passed.`);
    }
  }, [resultsFetcher.state, resultsFetcher.data]);

  const submit = (fields: Record<string, string>) => {
    setError(null);
    setSuccess(null);
    resultsFetcher.submit(fields, { method: "post" });
  };

  const handlePassAll = () =>
    submit({
      actionType: "passAll",
      query: registrationFiltersToParams(filters).toString(),
    });

  const columns: ColumnDefinition<RegistrationRow>[] = [
    {
      header: "First Name",
      render: (reg) => reg.user.firstName,
    },
    {
      header: "Last Name",
      render: (reg) => reg.user.lastName,
    },
    {
      header: "Workshop Name",
      render: (reg) => (
        <Link
          to={`/dashboard/admin/workshop/${reg.workshop.id}/users?occurrence=${reg.occurrence.id}`}
          className="text-indigo-600 hover:underline"
          title="Open this session's View Users page"
        >
          {reg.workshop.name}
        </Link>
      ),
    },
    {
      header: "Workshop Type",
      render: (reg) => reg.workshop.type,
    },
    {
      header: "Result",
      render: (reg) => {
        if (reg.result === "cancelled") {
          return <span className="text-gray-500">Cancelled</span>;
        }
        if (reg.workshop.type.toLowerCase() === "orientation") {
          return (
            <Select
              key={`${reg.id}-${reg.result}-${resultsVersion}`}
              defaultValue={reg.result}
              onValueChange={(value) =>
                submit({
                  actionType: "updateResult",
                  registrationId: String(reg.id),
                  newResult: value,
                })
              }
            >
              <SelectTrigger className="w-32">
                <SelectValue placeholder="Select result" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="passed">Passed</SelectItem>
                <SelectItem value="failed">Failed</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
              </SelectContent>
            </Select>
          );
        }
        return reg.result || "Pending";
      },
    },
    {
      header: "Registration Date",
      render: (reg) => (reg.date ? formatBusinessDateTime(reg.date) : "N/A"),
    },
    {
      header: "Occurrence Start Time",
      render: (reg) =>
        reg.occurrence?.startDate
          ? formatBusinessDateTime(reg.occurrence.startDate)
          : "N/A",
    },
    {
      header: "Occurrence End Time",
      render: (reg) =>
        reg.occurrence?.endDate
          ? formatBusinessDateTime(reg.occurrence.endDate)
          : "N/A",
    },
  ];

  const firstShown = total === 0 ? 0 : (page - 1) * REGISTRATIONS_PAGE_SIZE + 1;
  const lastShown = Math.min(page * REGISTRATIONS_PAGE_SIZE, total);
  const hasFilters = registrationFiltersToParams({ ...filters, sort: "newest", page: 1 }).toString() !== "";

  return (
    <SidebarProvider>
      <div className="absolute inset-0 flex">
        {isAdmin ? <AdminAppSidebar /> : <AppSidebar />}
        <main className="flex-grow p-6 overflow-auto">
          {/* Mobile Header with Sidebar Trigger */}
          <div className="flex items-center gap-4 mb-6 md:hidden">
            <SidebarTrigger />
            <h1 className="text-xl font-bold">All Registrations</h1>
          </div>

          <h1 className="text-2xl font-bold mb-4 hidden md:block">
            User Workshop Registrations
          </h1>

          <div className="flex flex-wrap items-center gap-3 mb-4">
            <Select
              value={filters.type}
              onValueChange={(v) => applyFilters({ type: v as RegistrationFilters["type"] })}
            >
              <SelectTrigger className="w-[160px]" aria-label="Workshop type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(TYPE_LABELS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={filters.result}
              onValueChange={(v) => applyFilters({ result: v as RegistrationFilters["result"] })}
            >
              <SelectTrigger className="w-[150px]" aria-label="Result">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(RESULT_LABELS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <FiSearch className="text-gray-500 shrink-0" />
              <Input
                placeholder="Search by first or last name"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                className="w-full sm:w-56"
              />
            </div>
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <FiSearch className="text-gray-500 shrink-0" />
              <Input
                placeholder="Search by workshop name"
                value={workshopInput}
                onChange={(e) => setWorkshopInput(e.target.value)}
                className="w-full sm:w-56"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 mb-4">
            <label className="flex items-center gap-2 text-sm text-gray-600">
              Sessions from
              <Input
                type="date"
                value={filters.from}
                onChange={(e) => applyFilters({ from: e.target.value })}
                className="w-40"
              />
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-600">
              to
              <Input
                type="date"
                value={filters.to}
                onChange={(e) => applyFilters({ to: e.target.value })}
                className="w-40"
              />
            </label>
            <Select
              value={filters.sort}
              onValueChange={(v) => applyFilters({ sort: v as RegistrationFilters["sort"] })}
            >
              <SelectTrigger className="w-[220px]" aria-label="Sort">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(SORT_LABELS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {hasFilters && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setSearchParams(new URLSearchParams(), { preventScrollReset: true })}
                className="text-gray-500"
              >
                Clear filters
              </Button>
            )}
            <ConfirmButton
              confirmTitle="Confirm Pass All"
              confirmDescription={`Mark ${pendingCount} pending registration${pendingCount === 1 ? "" : "s"} matching these filters as passed? Passed, failed and cancelled registrations are not changed.`}
              onConfirm={handlePassAll}
              buttonLabel={`Pass All (${pendingCount} pending)`}
              buttonClassName="bg-indigo-500 hover:bg-indigo-600 text-white"
              disabled={pendingCount === 0 || resultsFetcher.state !== "idle"}
            />
          </div>

          {success && (
            <div role="status" className="mb-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm leading-relaxed text-green-800">
              {success}
            </div>
          )}
          {error && (
            <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm leading-relaxed text-red-700">
              {error}
            </div>
          )}

          <p className="mb-2 text-sm text-gray-600">
            {total === 0
              ? "No registrations match these filters."
              : `Showing ${firstShown} to ${lastShown} of ${total} registration${total === 1 ? "" : "s"}`}
          </p>

          <div className="overflow-x-auto">
            <ShadTable columns={columns} data={rows} emptyMessage="No registrations found" />
          </div>

          {pageCount > 1 && (
            <div className="mt-2 flex items-center justify-between gap-3">
              <Button
                variant="outline"
                disabled={page <= 1}
                onClick={() =>
                  setSearchParams(registrationFiltersToParams({ ...filters, page: page - 1 }))
                }
              >
                Previous
              </Button>
              <span className="text-sm text-gray-600">
                Page {page} of {pageCount}
              </span>
              <Button
                variant="outline"
                disabled={page >= pageCount}
                onClick={() =>
                  setSearchParams(registrationFiltersToParams({ ...filters, page: page + 1 }))
                }
              >
                Next
              </Button>
            </div>
          )}
          <Outlet />
        </main>
      </div>
    </SidebarProvider>
  );
}
