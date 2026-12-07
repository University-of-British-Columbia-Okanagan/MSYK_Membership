import { useLoaderData, Form, useSearchParams } from "react-router-dom";
import {
  getEquipmentBookingsPage,
  getEquipmentAvailabilityList,
  toggleEquipmentAvailability,
} from "~/models/equipment.server";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import AdminAppSidebar from "~/components/ui/Dashboard/AdminAppSidebar";
import {
  ShadTable,
  type ColumnDefinition,
} from "~/components/ui/Dashboard/ShadTable";
import {
  formatBusinessDate,
  formatBusinessTime,
  parseBusinessDate,
} from "~/utils/business-time";
import {
  EQUIPMENT_BOOKINGS_PAGE_SIZE,
  equipmentBookingFiltersToParams,
  parseEquipmentBookingFilters,
  type EquipmentBookingFilters,
} from "~/utils/equipment-booking-filters";
import { getRoleUser } from "~/utils/session.server";
import { logger } from "~/logging/logger";

export async function loader({ request }: { request: Request }) {
  const roleUser = await getRoleUser(request);
  if (!roleUser || roleUser.roleName.toLowerCase() !== "admin") {
    logger.warn(`Unauthorized access attempt to all equipment bookings page`, {
      userId: roleUser?.userId ?? "unknown",
      role: roleUser?.roleName ?? "none",
      url: request.url,
    });
    throw new Response("Not Authorized", { status: 403 });
  }

  try {
    // One page of bookings inside a date window; this page used to load every
    // slot ever, free ones included, with no dates.
    const filters = parseEquipmentBookingFilters(new URL(request.url).searchParams);
    const [bookings, equipment] = await Promise.all([
      getEquipmentBookingsPage(filters),
      getEquipmentAvailabilityList(),
    ]);

    logger.info("Loaded all equipment bookings", {
      context: "equipment-admin-loader",
      total: bookings.total,
    });

    return { filters, equipment, ...bookings };
  } catch (error) {
    logger.error(`Failed to load equipment with bookings: ${error}`, {
      context: "equipment-admin-loader",
    });
    throw new Response("Failed to load equipment data", { status: 500 });
  }
}

export async function action({ request }: { request: Request }) {
  const roleUser = await getRoleUser(request);
  if (!roleUser || roleUser.roleName.toLowerCase() !== "admin") {
    throw new Response("Not Authorized", { status: 419 });
  }

  const formData = await request.formData();
  const equipmentId = Number(formData.get("equipmentId"));
  const newAvailability = formData.get("availability") === "true";

  try {
    await toggleEquipmentAvailability(equipmentId, newAvailability);

    logger.info(
      `[User: ${roleUser.userId}] toggled equipment ${equipmentId} to ${
        newAvailability ? "enabled" : "disabled"
      }`,
      {
        url: request.url,
      }
    );

    return null;
  } catch (error) {
    logger.error(`Error toggling equipment ${equipmentId}: ${error}`, {
      url: request.url,
    });

    throw new Response("Failed to update equipment availability", {
      status: 500,
    });
  }
}

type LoaderData = Awaited<ReturnType<typeof getEquipmentBookingsPage>> & {
  filters: EquipmentBookingFilters;
  equipment: Awaited<ReturnType<typeof getEquipmentAvailabilityList>>;
};
type BookingRow = LoaderData["rows"][number];

const DATE_FORMAT: Intl.DateTimeFormatOptions = {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
};
const TIME_FORMAT: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };

export default function AllEquipmentBookings() {
  const { filters, equipment, rows, total, page, pageCount } =
    useLoaderData() as unknown as LoaderData;
  const [, setSearchParams] = useSearchParams();

  // Any filter change returns to page 1.
  const applyFilters = (changes: Partial<EquipmentBookingFilters>) =>
    setSearchParams(equipmentBookingFiltersToParams({ ...filters, page: 1, ...changes }), {
      preventScrollReset: true,
    });

  const columns: ColumnDefinition<BookingRow>[] = [
    {
      header: "Date",
      render: (b) => (
        <span className="whitespace-nowrap">
          {formatBusinessDate(b.slot.startTime, "en-CA", DATE_FORMAT)}
        </span>
      ),
    },
    {
      header: "Time",
      render: (b) => (
        <span className="whitespace-nowrap">
          {formatBusinessTime(b.slot.startTime, "en-CA", TIME_FORMAT)} to{" "}
          {formatBusinessTime(b.slot.endTime, "en-CA", TIME_FORMAT)}
        </span>
      ),
    },
    { header: "Machine", render: (b) => b.equipment.name },
    {
      header: "Booked by",
      render: (b) =>
        b.bookedFor === "workshop" ? (
          <span>
            Reserved for workshop:{" "}
            <span className="font-medium">
              {b.workshop?.name ?? b.slot.workshopOccurrence?.workshop?.name ?? "Unknown"}
            </span>
          </span>
        ) : (
          <div className="leading-snug">
            <div className="font-medium">
              {b.user.firstName} {b.user.lastName}
            </div>
            <div className="text-xs text-gray-500">{b.user.email}</div>
          </div>
        ),
    },
    {
      header: "Status",
      render: (b) =>
        b.status === "cancelled" ? (
          <span className="text-gray-500">Cancelled</span>
        ) : b.bookedFor === "workshop" ? (
          "Reserved"
        ) : (
          "Booked"
        ),
    },
  ];

  const firstShown = total === 0 ? 0 : (page - 1) * EQUIPMENT_BOOKINGS_PAGE_SIZE + 1;
  const lastShown = Math.min(page * EQUIPMENT_BOOKINGS_PAGE_SIZE, total);
  const isDefaultView = equipmentBookingFiltersToParams({ ...filters, page: 1 }).toString() === "";
  const rangeLabel = `${formatBusinessDate(parseBusinessDate(filters.from), "en-CA", DATE_FORMAT)} to ${formatBusinessDate(parseBusinessDate(filters.to), "en-CA", DATE_FORMAT)}`;

  return (
    <SidebarProvider>
      <div className="absolute inset-0 flex">
        <AdminAppSidebar />
        <main className="flex-grow p-6 overflow-auto">
          <div className="flex items-center gap-4 mb-6 md:hidden">
            <SidebarTrigger />
            <h1 className="text-xl font-bold">All Bookings</h1>
          </div>
          <h1 className="text-2xl font-bold mb-4 hidden md:block">All Equipment Bookings</h1>

          <section aria-labelledby="machines-heading" className="mb-6 rounded-lg border p-4">
            <h2 id="machines-heading" className="mb-3 text-sm font-semibold text-gray-700">
              Machines
            </h2>
            {equipment.length === 0 ? (
              <p className="text-sm text-gray-500">No equipment found.</p>
            ) : (
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {equipment.map((eq) => (
                  <li
                    key={eq.id}
                    className="flex items-center justify-between gap-3 rounded-md bg-gray-50 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">{eq.name}</div>
                      <div className={`text-xs ${eq.availability ? "text-green-700" : "text-gray-500"}`}>
                        {eq.availability ? "Available" : "Disabled"}
                      </div>
                    </div>
                    <Form method="post">
                      <input type="hidden" name="equipmentId" value={eq.id} />
                      <input type="hidden" name="availability" value={(!eq.availability).toString()} />
                      <Button
                        type="submit"
                        size="sm"
                        variant={eq.availability ? "destructive" : "default"}
                      >
                        {eq.availability ? "Disable" : "Enable"}
                      </Button>
                    </Form>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div className="mb-4 flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm text-gray-600">
              From
              <Input
                type="date"
                value={filters.from}
                onChange={(e) => e.target.value && applyFilters({ from: e.target.value })}
                className="w-40"
              />
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-600">
              to
              <Input
                type="date"
                value={filters.to}
                onChange={(e) => e.target.value && applyFilters({ to: e.target.value })}
                className="w-40"
              />
            </label>
            <Select
              value={filters.equipmentId ? String(filters.equipmentId) : "all"}
              onValueChange={(v) => applyFilters({ equipmentId: v === "all" ? null : Number(v) })}
            >
              <SelectTrigger className="w-[200px]" aria-label="Machine">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All machines</SelectItem>
                {equipment.map((eq) => (
                  <SelectItem key={eq.id} value={String(eq.id)}>
                    {eq.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <label className="flex items-center gap-2 py-2 text-sm text-gray-700">
              <Checkbox
                checked={filters.showCancelled}
                onCheckedChange={(c) => applyFilters({ showCancelled: c === true })}
              />
              Show cancelled
            </label>
            {!isDefaultView && (
              <Button
                variant="ghost"
                size="sm"
                className="text-gray-500"
                onClick={() => setSearchParams(new URLSearchParams(), { preventScrollReset: true })}
              >
                Back to the next 14 days
              </Button>
            )}
          </div>

          <p className="mb-2 text-sm text-gray-600">
            {total === 0
              ? `No bookings from ${rangeLabel}.`
              : `Showing ${firstShown} to ${lastShown} of ${total} booking${total === 1 ? "" : "s"} from ${rangeLabel}`}
          </p>

          <div className="overflow-x-auto">
            <ShadTable columns={columns} data={rows} emptyMessage="No bookings in this range" />
          </div>

          {pageCount > 1 && (
            <div className="mt-2 flex items-center justify-between gap-3">
              <Button
                variant="outline"
                disabled={page <= 1}
                onClick={() => setSearchParams(equipmentBookingFiltersToParams({ ...filters, page: page - 1 }))}
              >
                Previous
              </Button>
              <span className="text-sm text-gray-600">
                Page {page} of {pageCount}
              </span>
              <Button
                variant="outline"
                disabled={page >= pageCount}
                onClick={() => setSearchParams(equipmentBookingFiltersToParams({ ...filters, page: page + 1 }))}
              >
                Next
              </Button>
            </div>
          )}
        </main>
      </div>
    </SidebarProvider>
  );
}
