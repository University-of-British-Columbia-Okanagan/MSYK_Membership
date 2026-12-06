import { useEffect, useMemo, useState } from "react";
import { useFetcher } from "react-router";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  canRecordAttendance,
  groupOccurrencesIntoSessions,
  type SessionOccurrence,
  type WorkshopSession,
} from "~/utils/workshop-sessions";
import { formatBusinessDate, formatBusinessDateTime } from "~/utils/business-time";
import type { AttendeeOutcome, AttendeePreview } from "~/models/admin-attendees.server";

type PickedUser = { id: number; firstName: string; lastName: string; email: string };

export type AttendeeWorkshopOption = {
  id: number;
  name: string;
  type: string;
  occurrences: SessionOccurrence[];
};

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** View Users: the session is fixed and the admin picks people. */
  session?: { occurrenceId: number; label: string };
  /** User Management: the person is fixed and the admin picks a workshop and session. */
  user?: PickedUser;
  workshops?: AttendeeWorkshopOption[];
};

const ENDPOINT = "/api/admin/attendees";

const OUTCOME_TEXT: Record<AttendeeOutcome, string> = {
  new: "Will be recorded as passed.",
  pendingToPassed: "Their pending registration will be marked passed.",
  cancelledToPassed: "Their cancelled registration will be marked passed.",
  failedToPassed: "Their failed result will be changed to passed.",
  alreadyPassed: "Already passed this session, so nothing changes.",
};

export function formatSessionChoice(session: WorkshopSession) {
  return session.isMultiDay
    ? `${formatBusinessDate(session.startDate)} to ${formatBusinessDate(session.endDate)}, ${session.occurrenceIds.length} days`
    : formatBusinessDateTime(session.startDate);
}

export function AddAttendeesDialog({ open, onOpenChange, session, user, workshops = [] }: Props) {
  const searchFetcher = useFetcher<{ users: PickedUser[] }>();
  const previewFetcher = useFetcher<{ preview?: AttendeePreview; error?: string }>();
  const addFetcher = useFetcher<{ success?: boolean; recorded?: number; error?: string }>();

  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<PickedUser[]>(user ? [user] : []);
  const [workshopId, setWorkshopId] = useState("");
  const [occurrenceId, setOccurrenceId] = useState(session ? String(session.occurrenceId) : "");
  const [step, setStep] = useState<"choose" | "review">("choose");

  // Start clean every time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setPicked(user ? [user] : []);
    setWorkshopId("");
    setOccurrenceId(session ? String(session.occurrenceId) : "");
    setStep("choose");
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || user || query.trim().length < 2) return;
    const handle = setTimeout(
      () => searchFetcher.load(`${ENDPOINT}?q=${encodeURIComponent(query.trim())}`),
      250
    );
    return () => clearTimeout(handle);
  }, [query, open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (addFetcher.state === "idle" && addFetcher.data?.success) onOpenChange(false);
  }, [addFetcher.state, addFetcher.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const eligibleSessions = useMemo(() => {
    const workshop = workshops.find((w) => String(w.id) === workshopId);
    if (!workshop) return [];
    return groupOccurrencesIntoSessions(workshop.occurrences).filter((s) =>
      canRecordAttendance(s)
    );
  }, [workshops, workshopId]);

  const sortedWorkshops = useMemo(
    () =>
      [...workshops].sort(
        (a, b) =>
          Number(b.type.toLowerCase() === "orientation") -
            Number(a.type.toLowerCase() === "orientation") || a.name.localeCompare(b.name)
      ),
    [workshops]
  );

  const togglePick = (u: PickedUser, checked: boolean) =>
    setPicked((prev) =>
      checked ? [...prev.filter((p) => p.id !== u.id), u] : prev.filter((p) => p.id !== u.id)
    );

  const submit = (fetcher: typeof previewFetcher | typeof addFetcher, intent: string) =>
    fetcher.submit(
      {
        intent,
        occurrenceId,
        userIds: JSON.stringify(picked.map((p) => p.id)),
      },
      { method: "post", action: ENDPOINT }
    );

  const review = () => {
    setStep("review");
    submit(previewFetcher, "preview");
  };

  const preview = previewFetcher.data?.preview;
  const previewError = previewFetcher.data?.error;
  const busy = previewFetcher.state !== "idle" || addFetcher.state !== "idle";
  const canReview = picked.length > 0 && occurrenceId !== "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{user ? "Record a workshop" : "Add attendees"}</DialogTitle>
          <DialogDescription>
            {user
              ? `Record ${user.firstName} ${user.lastName} as having passed a session they attended without registering.`
              : `Record people who attended ${session?.label ?? "this session"} without registering. They are marked passed, with no payment.`}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
          {step === "choose" ? (
            <>
              {user && (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="attendee-workshop">Workshop or orientation</Label>
                    <select
                      id="attendee-workshop"
                      value={workshopId}
                      onChange={(e) => {
                        setWorkshopId(e.target.value);
                        setOccurrenceId("");
                      }}
                      className="w-full rounded-md border px-3 py-2 text-sm"
                    >
                      <option value="">Choose one</option>
                      {sortedWorkshops.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                          {w.type.toLowerCase() === "orientation" ? " (orientation)" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                  {workshopId && (
                    <div className="space-y-2">
                      <Label htmlFor="attendee-session">Session</Label>
                      {eligibleSessions.length === 0 ? (
                        <p className="text-sm leading-relaxed text-gray-500">
                          No sessions of this workshop have happened yet. Attendance can be
                          recorded from a session's last day onward.
                        </p>
                      ) : (
                        <select
                          id="attendee-session"
                          value={occurrenceId}
                          onChange={(e) => setOccurrenceId(e.target.value)}
                          className="w-full rounded-md border px-3 py-2 text-sm"
                        >
                          <option value="">Choose a session</option>
                          {eligibleSessions.map((s) => (
                            <option key={s.key} value={s.key}>
                              {formatSessionChoice(s)}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  )}
                </>
              )}

              {!user && (
                <div className="space-y-2">
                  <Label htmlFor="attendee-search">Find people by name or email</Label>
                  <Input
                    id="attendee-search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Type at least 2 letters"
                    autoComplete="off"
                  />
                  {query.trim().length >= 2 && (
                    <ul className="max-h-48 divide-y overflow-y-auto rounded-md border">
                      {(searchFetcher.data?.users ?? []).length === 0 ? (
                        <li className="px-3 py-2 text-sm text-gray-500">
                          {searchFetcher.state === "loading" ? "Searching..." : "No matches."}
                        </li>
                      ) : (
                        searchFetcher.data!.users.map((u) => {
                          const checked = picked.some((p) => p.id === u.id);
                          return (
                            <li key={u.id}>
                              <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-gray-50">
                                <Checkbox
                                  checked={checked}
                                  onCheckedChange={(c) => togglePick(u, c === true)}
                                />
                                <span className="min-w-0">
                                  <span className="font-medium">
                                    {u.firstName} {u.lastName}
                                  </span>
                                  <span className="block truncate text-gray-500">{u.email}</span>
                                </span>
                              </label>
                            </li>
                          );
                        })
                      )}
                    </ul>
                  )}
                  {picked.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {picked.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => togglePick(p, false)}
                          className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
                          aria-label={`Remove ${p.firstName} ${p.lastName}`}
                        >
                          {p.firstName} {p.lastName} ×
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-3 text-sm leading-relaxed">
              {previewFetcher.state !== "idle" && <p className="text-gray-500">Checking...</p>}
              {previewError && (
                <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-700">
                  {previewError}
                </p>
              )}
              {preview && previewFetcher.state === "idle" && (
                <>
                  <p>
                    <span className="font-medium">{preview.session.workshopName}</span>,{" "}
                    {preview.session.isMultiDay
                      ? `${formatBusinessDate(preview.session.startDate)} to ${formatBusinessDate(preview.session.endDate)} (every day)`
                      : formatBusinessDateTime(preview.session.startDate)}
                  </p>
                  {preview.capacity.after > preview.capacity.limit && (
                    <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-800">
                      This puts the session at {preview.capacity.after} of{" "}
                      {preview.capacity.limit} places. That is allowed for attendance
                      recorded after the fact.
                    </p>
                  )}
                  <ul className="divide-y rounded-md border">
                    {preview.attendees.map((a) => (
                      <li key={a.userId} className="space-y-1 px-3 py-2">
                        <div className="font-medium">
                          {a.firstName} {a.lastName}
                        </div>
                        <div className="text-gray-600">{OUTCOME_TEXT[a.outcome]}</div>
                        {a.passedElsewhereOn.length > 0 && (
                          <div className="text-amber-700">
                            Already passed this workshop on{" "}
                            {a.passedElsewhereOn.map((d) => formatBusinessDate(d)).join(", ")}.
                          </div>
                        )}
                        {a.missingPrerequisites.length > 0 && (
                          <div className="text-amber-700">
                            Has not passed: {a.missingPrerequisites.join(", ")}.
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {addFetcher.data?.error && (
                <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-700">
                  {addFetcher.data.error}
                </p>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          {step === "choose" ? (
            <Button
              type="button"
              onClick={review}
              disabled={!canReview}
              className="bg-indigo-500 text-white hover:bg-indigo-600"
            >
              Review
            </Button>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={() => setStep("choose")} disabled={busy}>
                Back
              </Button>
              <Button
                type="button"
                onClick={() => submit(addFetcher, "add")}
                disabled={busy || !preview || preview.attendees.every((a) => a.outcome === "alreadyPassed")}
                className="bg-indigo-500 text-white hover:bg-indigo-600"
              >
                {addFetcher.state !== "idle" ? "Saving..." : "Confirm and record"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
