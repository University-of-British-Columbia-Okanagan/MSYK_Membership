import React, { useState, useRef, useEffect } from "react";
import {
  redirect,
  useLoaderData,
  Form as RouterForm,
  useNavigate,
} from "react-router";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { getUser, getRoleUser } from "~/utils/session.server";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Info,
  ChevronDown,
  ChevronUp,
  Download,
  ArrowLeft,
} from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  membershipAgreementSchema,
  type MembershipAgreementFormValues,
} from "~/schemas/membershipAgreementSchema";
import {
  getMembershipPlanById,
  getUserActiveMembership,
  getUserMembershipForm,
  createMembershipForm,
  invalidateExistingMembershipForms,
  getUserActiveOrCancelledMemberships,
} from "~/models/membership.server";
import { getSavedPaymentMethod, getUserAccessSummary } from "~/models/user.server";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import AppSidebar from "~/components/ui/Dashboard/AppSidebar";
import AdminAppSidebar from "~/components/ui/Dashboard/AdminAppSidebar";
import GuestAppSidebar from "~/components/ui/Dashboard/GuestAppSidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { formatBusinessDateTime } from "~/utils/business-time";

export async function loader({
  request,
  params,
}: {
  request: Request;
  params: { membershipId: string };
}) {
  const user = await getUser(request);
  if (!user) throw redirect("/dashboard");

  const roleUser = await getRoleUser(request);
  const membershipId = Number(params.membershipId);
  if (isNaN(membershipId)) {
    throw new Response("Invalid membership ID", { status: 400 });
  }

  const membershipPlan = await getMembershipPlanById(membershipId);
  if (!membershipPlan) {
    throw new Response("Membership Plan not found", { status: 404 });
  }

  const userActiveMembership = await getUserActiveMembership(user.id);
  const userRecord = await getUserAccessSummary(user.id);
  const savedPaymentMethod = await getSavedPaymentMethod(user.id);
  const hasPaymentMethod =
    !!savedPaymentMethod?.stripeCustomerId &&
    !!savedPaymentMethod?.stripePaymentMethodId;

  const roleRedirect = !roleUser
    ? "/dashboard"
    : roleUser?.roleName?.toLowerCase() === "admin"
      ? "/dashboard/admin"
      : "/dashboard/user";

  // Get all user memberships (active or cancelled)
  const allUserMemberships = await getUserActiveOrCancelledMemberships(user.id);

  // If user has ANY cancelled membership (including this one), redirect
  // Cancelled memberships should resubscribe via payment page directly, not sign new agreement
  const hasCancelledMembership = allUserMemberships.some(
    (membership) => membership.status === "cancelled",
  );

  if (hasCancelledMembership) {
    throw redirect(roleRedirect);
  }

  // Existing check: If user is trying to access their own currently active membership plan
  if (
    userActiveMembership &&
    userActiveMembership.membershipPlanId === membershipId &&
    userActiveMembership.status === "active"
  ) {
    throw redirect(roleRedirect);
  }

  // Existing check: If membership requires admin permission and user doesn't have it
  if (
    membershipPlan.needAdminPermission &&
    ((userRecord?.roleLevel ?? 0) < 3 || userRecord?.allowLevel4 !== true)
  ) {
    throw redirect(roleRedirect);
  }

  // Existing check: If user has non-monthly billing cycle
  // if (
  //   userActiveMembership &&
  //   userActiveMembership.billingCycle &&
  //   userActiveMembership.billingCycle !== "monthly"
  // ) {
  //   throw redirect(roleRedirect);
  // }

  // Check if user already has a signed agreement for this membership (pending or active)
  const existingForm = await getUserMembershipForm(user.id, membershipId);

  return {
    user,
    roleUser,
    membershipPlan,
    userActiveMembership,
    userRecord,
    existingForm,
    isMembershipRevoked: userRecord?.membershipStatus === "revoked",
    membershipRevokedReason: userRecord?.membershipRevokedReason ?? null,
    membershipRevokedAt: userRecord?.membershipRevokedAt ?? null,
    hasPaymentMethod,
  };
}

export async function action({
  request,
  params,
}: {
  request: Request;
  params: { membershipId: string };
}) {
  const user = await getUser(request);
  if (!user) throw redirect("/login");

  const userRecord = await getUserAccessSummary(user.id);
  if (userRecord?.membershipStatus === "revoked") {
    throw new Response("Membership access revoked", { status: 403 });
  }

  const membershipId = Number(params.membershipId);
  const formData = await request.formData();
  const agreementSignature = formData.get("agreementSignature");

  const billingCycle = formData.get("billingCycle");
  const autoRenewParam = formData.get("autoRenew");
  const autoRenew =
    autoRenewParam === null
      ? true
      : autoRenewParam !== "false" && autoRenewParam !== "0";

  const rawValues: Record<string, any> = Object.fromEntries(formData.entries());

  // Ensure signature data is properly handled
  if (
    typeof agreementSignature === "string" &&
    agreementSignature.trim() !== "" &&
    agreementSignature !== "undefined"
  ) {
    rawValues.agreementSignature = agreementSignature;
  } else {
    rawValues.agreementSignature = undefined;
  }

  // Validate the form data
  const parsed = membershipAgreementSchema.safeParse(rawValues);

  if (!parsed.success) {
    const errors = parsed.error.flatten();
    return { errors: errors.fieldErrors };
  }

  try {
    // Check if there's an existing form
    const existingForm = await getUserMembershipForm(user.id, membershipId);

    if (existingForm) {
      // Invalidate existing forms using the server function
      await invalidateExistingMembershipForms(user.id, membershipId);
    }

    // Create new form with pending status
    await createMembershipForm(
      user.id,
      membershipId,
      rawValues.agreementSignature,
    );

    // Redirect to payment page
    const userActiveMembership = await getUserActiveMembership(user.id);
    let redirectPath = `/dashboard/payment/${membershipId}`;

    const params = new URLSearchParams();
    if (billingCycle) {
      params.set("billingCycle", billingCycle.toString());
    }
    params.set("autoRenew", autoRenew ? "true" : "false");

    // Add upgrade/downgrade query params if user has active membership
    if (userActiveMembership) {
      const membershipPlan = await getMembershipPlanById(membershipId);
      const currentPrice = userActiveMembership.membershipPlan.price;
      const newPrice = membershipPlan?.price || 0;

      if (newPrice < currentPrice) {
        params.set("downgrade", "true");
      } else if (newPrice > currentPrice) {
        params.set("upgrade", "true");
      }
    }

    if (params.toString()) {
      redirectPath += `?${params.toString()}`;
    }

    return redirect(redirectPath);
  } catch (error) {
    console.error("Error saving membership agreement:", error);
    return {
      errors: { database: ["Failed to save agreement. Please try again."] },
    };
  }
}

// Digital Signature Pad Component (copied from register.tsx with correct positioning)
const DigitalSignaturePad: React.FC<{
  value: string | null;
  onChange: (value: string | null) => void;
  error?: string;
  disabled?: boolean;
}> = ({ value, onChange, error, disabled = false }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [hasSignature, setHasSignature] = useState(false);

  const startDrawing = (e: React.MouseEvent | React.TouchEvent) => {
    if (disabled) return;
    setIsDrawing(true);
    const canvas = canvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;

    const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
    const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;

    const x = (clientX - rect.left) * scaleX;
    const y = (clientY - rect.top) * scaleY;

    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.beginPath();
      ctx.moveTo(x, y);
    }
  };

  const draw = (e: React.MouseEvent | React.TouchEvent) => {
    if (!isDrawing || disabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;

    const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
    const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;

    const x = (clientX - rect.left) * scaleX;
    const y = (clientY - rect.top) * scaleY;

    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.lineTo(x, y);
      ctx.stroke();
    }
  };

  const stopDrawing = () => {
    if (isDrawing) {
      setIsDrawing(false);
      setHasSignature(true);
      const canvas = canvasRef.current;
      if (canvas) {
        const dataURL = canvas.toDataURL();
        onChange(dataURL);
      }
    }
  };

  const clearSignature = () => {
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        setHasSignature(false);
        onChange(null);
      }
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.strokeStyle = "#000";
        ctx.lineWidth = 2;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
      }
    }
  }, []);

  // Handle touch events to prevent scrolling
  const handleTouchStart = (e: React.TouchEvent) => {
    e.preventDefault();
    startDrawing(e);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    e.preventDefault();
    draw(e);
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    e.preventDefault();
    stopDrawing();
  };

  return (
    <div className="border border-gray-300 rounded-lg p-4">
      <canvas
        ref={canvasRef}
        width={400}
        height={200}
        className={`border border-gray-200 rounded w-full ${disabled ? "cursor-not-allowed bg-gray-100" : "cursor-crosshair"} touch-none`}
        onMouseDown={startDrawing}
        onMouseMove={draw}
        onMouseUp={stopDrawing}
        onMouseLeave={stopDrawing}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        title={
          disabled
            ? "Please download and view the membership agreement first"
            : ""
        }
        style={{ maxWidth: "100%" }}
      />
      <div className="flex justify-between items-center mt-2">
        <Button
          type="button"
          onClick={clearSignature}
          variant="outline"
          size="sm"
          disabled={disabled}
        >
          Clear
        </Button>
        {error && <p className="text-sm text-red-500">{error}</p>}
      </div>
      <p className="text-xs text-gray-500 mt-2">
        Signature is auto-saved when you finish drawing.
      </p>
      {hasSignature && (
        <p className="text-xs text-green-600 mt-1">✓ Signature captured</p>
      )}
    </div>
  );
};

export default function MembershipDetails() {
  const {
    user,
    roleUser,
    membershipPlan,
    userActiveMembership,
    userRecord,
    existingForm,
    isMembershipRevoked,
    membershipRevokedReason,
    membershipRevokedAt,
    hasPaymentMethod,
  } = useLoaderData<typeof loader>();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [agreementDocumentViewed, setAgreementDocumentViewed] = useState(false);
  const [showNewSignature, setShowNewSignature] = useState(false);

  const [selectedBillingCycle, setSelectedBillingCycle] = useState<
    "monthly" | "quarterly" | "semiannually" | "yearly"
  >("monthly");
  const [autoRenew, setAutoRenew] = useState(hasPaymentMethod);

  const form = useForm<MembershipAgreementFormValues>({
    resolver: zodResolver(membershipAgreementSchema),
    defaultValues: {
      agreementSignature: "",
    },
  });

  // Determine which agreement document to use
  const agreementDocument = membershipPlan.needAdminPermission
    ? "msyk-membership-agreement-24-7"
    : "msyk-membership-agreement";

  const handleSubmit = async (data: MembershipAgreementFormValues) => {
    setLoading(true);
    // Form will be submitted via RouterForm
  };

  const handleFormSubmit = (event: React.FormEvent) => {
    setLoading(true);
    const form = event.currentTarget as HTMLFormElement;
    const formData = new FormData(form);
    formData.set("billingCycle", selectedBillingCycle);
    formData.set("autoRenew", autoRenew ? "true" : "false");
    // Let the RouterForm handle the actual submission
  };

  const downloadAgreement = () => {
    window.open(`/documents/${agreementDocument}.pdf`, "_blank");
    setAgreementDocumentViewed(true);
  };

  // Handle continuing with existing signature
  const handleContinueWithExisting = () => {
    setLoading(true);
    // Navigate directly to payment
    let redirectPath = `/dashboard/payment/${membershipPlan.id}`;

    const params = new URLSearchParams();
    params.set("billingCycle", selectedBillingCycle);
    params.set("autoRenew", autoRenew ? "true" : "false");

    // Add upgrade/downgrade query params if user has active membership
    if (userActiveMembership) {
      // This now refers to the one from useLoaderData
      const currentPrice = userActiveMembership.membershipPlan.price;
      const newPrice = membershipPlan.price;

      if (newPrice < currentPrice) {
        params.set("downgrade", "true");
      } else if (newPrice > currentPrice) {
        params.set("upgrade", "true");
      }
    }

    if (params.toString()) {
      redirectPath += `?${params.toString()}`;
    }

    window.location.href = redirectPath;
  };

  // Determine membership action type
  let actionType = "Subscribe to";
  if (userActiveMembership) {
    const currentPrice = userActiveMembership.membershipPlan.price;
    const newPrice = membershipPlan.price;
    if (newPrice > currentPrice) {
      actionType = "Upgrade to";
    } else if (newPrice < currentPrice) {
      actionType = "Downgrade to";
    } else {
      actionType = "Switch to";
    }
  }

  return (
    <SidebarProvider>
      <div className="absolute inset-0 flex">
        {!user ? (
          <GuestAppSidebar />
        ) : roleUser?.roleName === "Admin" ? (
          <AdminAppSidebar />
        ) : (
          <AppSidebar />
        )}

        <main className="flex-1 overflow-y-auto p-8 bg-gray-50">
          <div className="max-w-4xl mx-auto">
            {/* Mobile Header with Sidebar Trigger */}
            <div className="flex items-center gap-4 mb-6 md:hidden bg-white p-4 rounded-lg shadow-md">
              <SidebarTrigger />
              <h1 className="text-xl font-bold">Membership Details</h1>
            </div>

            <div className="mb-6">
              <Button
                variant="outline"
                onClick={() => navigate("/dashboard/memberships")}
                className="flex items-center gap-2 text-gray-600 hover:text-gray-800"
              >
                <ArrowLeft className="h-4 w-4" />
                Back to Memberships
              </Button>
            </div>

            <div className="bg-white rounded-lg shadow-md p-8">
              <h1 className="text-3xl font-bold text-black mb-6 text-center hidden md:block">
                {actionType} {membershipPlan.title}
              </h1>
              <h1 className="text-2xl font-bold text-black mb-6 text-center md:hidden">
                {actionType} {membershipPlan.title}
              </h1>

              {/* Membership Plan Details */}
              <div className="mb-8 p-6 bg-gray-50 rounded-lg">
                <h2 className="text-xl font-semibold mb-4">Plan Details</h2>
                <p className="text-gray-700 mb-2">
                  <strong>Price:</strong> CA$
                  {membershipPlan.price.toFixed(2)}/month
                </p>
                <p className="text-gray-700 mb-2">
                  <strong>Description:</strong> {membershipPlan.description}
                </p>
                <p className="text-gray-700 mb-2">
                  <strong>Features:</strong>
                </p>
                <ul className="list-none space-y-2">
                  {Array.isArray(membershipPlan.feature)
                    ? (membershipPlan.feature as string[]).map(
                        (feature: string, index: number) => (
                          <li
                            key={index}
                            className="flex items-center text-gray-700"
                          >
                            <span className="text-indigo-500 mr-2">→</span>{" "}
                            {feature}
                          </li>
                        ),
                      )
                    : Object.values(
                        membershipPlan.feature as Record<string, string>,
                      ).map((feature, index) => (
                        <li
                          key={index}
                          className="flex items-center text-gray-700"
                        >
                          <span className="text-indigo-500 mr-2">→</span>{" "}
                          {String(feature)}
                        </li>
                      ))}
                </ul>
              </div>

              {/* Warning for users with non-monthly billing trying to upgrade/downgrade */}
              {userActiveMembership &&
                userActiveMembership.billingCycle !== "monthly" && (
                  <div className="mb-6 p-4 bg-red-50 border-2 border-red-300 rounded-lg">
                    <p className="text-red-900 font-semibold mb-2">
                      Cannot Upgrade or Downgrade
                    </p>
                    <p className="text-sm text-red-800">
                      You are currently on a{" "}
                      <strong>{userActiveMembership.billingCycle}</strong>{" "}
                      billing cycle. You cannot upgrade or downgrade until your
                      current billing period ends. Please cancel your membership
                      and wait for it to expire before subscribing to a
                      different plan.
                    </p>
                  </div>
                )}

              {/* Billing Cycle Selection */}
              {(membershipPlan.price3Months ||
                membershipPlan.price6Months ||
                membershipPlan.priceYearly) && (
                <div className="mb-8 p-6 bg-gray-50 rounded-lg">
                  <h2 className="text-xl font-semibold mb-4">
                    Select Billing Cycle
                  </h2>

                  {/* Warning for new subscribers selecting non-monthly billing cycles */}
                  {!userActiveMembership &&
                    selectedBillingCycle !== "monthly" && (
                      <div className="mb-4 p-3 bg-yellow-50 border border-yellow-200 rounded">
                        <p className="text-sm text-gray-700">
                          <strong>Important:</strong> If you select a
                          non-monthly billing cycle, you will not be able to
                          upgrade or downgrade your subscription until the
                          billing period ends. You will need to cancel and
                          resubscribe to change plans.
                        </p>
                      </div>
                    )}

                  {/* Warning for non-monthly billing cycles when upgrading/downgrading */}
                  {/* {userActiveMembership &&
                    userActiveMembership.billingCycle !== "monthly" && (
                      <div className="mb-4 p-3 bg-red-50 border border-red-300 rounded">
                        <p className="text-sm text-red-800">
                          <strong>Important:</strong> You are currently on a{" "}
                          <strong>{userActiveMembership.billingCycle}</strong>{" "}
                          billing cycle. You cannot upgrade or downgrade until
                          your current billing period ends. Please cancel your
                          membership and wait for it to expire before
                          subscribing to a different plan.
                        </p>
                      </div>
                    )} */}

                  {/* Warning for monthly users upgrading/downgrading */}
                  {userActiveMembership &&
                    userActiveMembership.billingCycle === "monthly" && (
                      <div className="mb-4 p-3 bg-amber-50 border border-amber-300 rounded">
                        <p className="text-sm text-amber-800">
                          <strong>Important:</strong> When upgrading or
                          downgrading your membership, you can only select{" "}
                          <strong>monthly billing</strong>. Other billing cycles
                          are not available for membership changes.
                        </p>
                      </div>
                    )}

                  <div className="space-y-3">
                    {/* Monthly Option */}
                    <label
                      className={`flex items-center justify-between p-4 border-2 rounded-lg ${
                        userActiveMembership &&
                        userActiveMembership.billingCycle !== "monthly"
                          ? "border-gray-200 bg-gray-100 cursor-not-allowed opacity-60"
                          : "border-gray-300 cursor-pointer hover:border-indigo-500"
                      } transition-colors`}
                    >
                      <div className="flex items-center space-x-3">
                        <input
                          type="radio"
                          name="billingCycle"
                          value="monthly"
                          checked={selectedBillingCycle === "monthly"}
                          onChange={(e) =>
                            setSelectedBillingCycle(
                              e.target.value as
                                | "monthly"
                                | "quarterly"
                                | "semiannually"
                                | "yearly",
                            )
                          }
                          disabled={
                            !!(
                              userActiveMembership &&
                              userActiveMembership.billingCycle !== "monthly"
                            )
                          }
                          className="w-4 h-4 text-indigo-600"
                        />
                        <div>
                          <p className="font-semibold text-gray-900">
                            Every 1 Month
                          </p>
                        </div>
                      </div>
                      <div className="text-right">
                        <p className="font-bold text-gray-900">
                          CA${membershipPlan.price.toFixed(2)}/mo
                        </p>
                      </div>
                    </label>

                    {membershipPlan.price3Months && (
                      <label
                        className={`flex items-center justify-between p-4 border-2 rounded-lg ${
                          userActiveMembership
                            ? "border-gray-200 bg-gray-100 cursor-not-allowed opacity-60"
                            : "border-gray-300 cursor-pointer hover:border-indigo-500"
                        } transition-colors`}
                      >
                        <div className="flex items-center space-x-3">
                          <input
                            type="radio"
                            name="billingCycle"
                            value="quarterly"
                            checked={selectedBillingCycle === "quarterly"}
                            onChange={(e) =>
                              setSelectedBillingCycle(
                                e.target.value as
                                  | "monthly"
                                  | "quarterly"
                                  | "semiannually"
                                  | "yearly",
                              )
                            }
                            disabled={!!userActiveMembership}
                            className="w-4 h-4 text-indigo-600"
                          />
                          <div>
                            <p className="font-semibold text-gray-900">
                              Every 3 Months
                            </p>
                            {((membershipPlan.price * 3 -
                              membershipPlan.price3Months) /
                              (membershipPlan.price * 3)) *
                              100 >
                              0 && (
                              <p className="text-sm text-gray-600">
                                Save{" "}
                                {(
                                  ((membershipPlan.price * 3 -
                                    membershipPlan.price3Months) /
                                    (membershipPlan.price * 3)) *
                                  100
                                ).toFixed(0)}
                                %
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="font-bold text-gray-900">
                            CA${membershipPlan.price3Months.toFixed(2)}
                          </p>
                          <p className="text-sm text-gray-600">
                            (CA${(membershipPlan.price3Months / 3).toFixed(2)}
                            /mo)
                          </p>
                        </div>
                      </label>
                    )}

                    {/* 6 Months Option */}
                    {membershipPlan.price6Months && (
                      <label
                        className={`flex items-center justify-between p-4 border-2 rounded-lg ${
                          userActiveMembership
                            ? "border-gray-200 bg-gray-100 cursor-not-allowed opacity-60"
                            : "border-gray-300 cursor-pointer hover:border-indigo-500"
                        } transition-colors`}
                      >
                        <div className="flex items-center space-x-3">
                          <input
                            type="radio"
                            name="billingCycle"
                            value="semiannually"
                            checked={selectedBillingCycle === "semiannually"}
                            onChange={(e) =>
                              setSelectedBillingCycle(
                                e.target.value as
                                  | "monthly"
                                  | "quarterly"
                                  | "semiannually"
                                  | "yearly",
                              )
                            }
                            disabled={!!userActiveMembership}
                            className="w-4 h-4 text-indigo-600"
                          />
                          <div>
                            <p className="font-semibold text-gray-900">
                              Every 6 Months
                            </p>
                            {((membershipPlan.price * 6 -
                              membershipPlan.price6Months) /
                              (membershipPlan.price * 6)) *
                              100 >
                              0 && (
                              <p className="text-sm text-gray-600">
                                Save{" "}
                                {(
                                  ((membershipPlan.price * 6 -
                                    membershipPlan.price6Months) /
                                    (membershipPlan.price * 6)) *
                                  100
                                ).toFixed(0)}
                                %
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="font-bold text-gray-900">
                            CA${membershipPlan.price6Months.toFixed(2)}
                          </p>
                          <p className="text-sm text-gray-600">
                            (CA${(membershipPlan.price6Months / 6).toFixed(2)}
                            /mo)
                          </p>
                        </div>
                      </label>
                    )}

                    {/* Yearly Option */}
                    {membershipPlan.priceYearly && (
                      <label
                        className={`flex items-center justify-between p-4 border-2 rounded-lg ${
                          userActiveMembership
                            ? "border-gray-200 bg-gray-100 cursor-not-allowed opacity-60"
                            : "border-gray-300 cursor-pointer hover:border-indigo-500"
                        } transition-colors`}
                      >
                        <div className="flex items-center space-x-3">
                          <input
                            type="radio"
                            name="billingCycle"
                            value="yearly"
                            checked={selectedBillingCycle === "yearly"}
                            onChange={(e) =>
                              setSelectedBillingCycle(
                                e.target.value as
                                  | "monthly"
                                  | "quarterly"
                                  | "semiannually"
                                  | "yearly",
                              )
                            }
                            disabled={!!userActiveMembership}
                            className="w-4 h-4 text-indigo-600"
                          />
                          <div>
                            <p className="font-semibold text-gray-900">
                              Every 12 Months
                            </p>
                            {((membershipPlan.price * 12 -
                              membershipPlan.priceYearly) /
                              (membershipPlan.price * 12)) *
                              100 >
                              0 && (
                              <p className="text-sm text-gray-600">
                                Save{" "}
                                {(
                                  ((membershipPlan.price * 12 -
                                    membershipPlan.priceYearly) /
                                    (membershipPlan.price * 12)) *
                                  100
                                ).toFixed(0)}
                                %
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="font-bold text-gray-900">
                            CA${membershipPlan.priceYearly.toFixed(2)}
                          </p>
                          {((membershipPlan.price * 12 -
                            membershipPlan.priceYearly) /
                            (membershipPlan.price * 12)) *
                            100 >
                            0 && (
                            <p className="text-sm text-gray-600">
                              (CA$
                              {(membershipPlan.priceYearly / 12).toFixed(2)}
                              /mo)
                            </p>
                          )}
                        </div>
                      </label>
                    )}
                  </div>

                </div>
              )}

              <div className="mb-8 rounded-lg border border-gray-200 bg-white p-4">
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="flex items-start gap-3">
                        <Checkbox
                          checked={autoRenew}
                          onCheckedChange={(value) =>
                            setAutoRenew(value === true)
                          }
                          disabled={!hasPaymentMethod}
                          className="mt-1 h-4 w-4 border-2 border-indigo-600 text-indigo-600 data-[state=checked]:bg-indigo-600 data-[state=checked]:border-indigo-600 data-[state=checked]:text-white"
                        />
                        <span>
                          <span className="text-sm font-semibold text-gray-900">
                            Auto-renew at the end of the term
                          </span>
                          <span className="block text-sm font-bold italic text-gray-800 mt-2">
                            To enable auto-renew you must first add a Payment Method in your Profile.
                          </span>
                          <span className="block text-sm text-gray-600 mt-2">
                            Check this box if you want your membership to renew automatically at the end of the term. If you do not want your membership to auto-renew please leave this box blank. Please note: Memberships are non-refundable. The renewal term will be the same as your current subscription. (Ex. If you registered for a 3 month membership it will renew for another 3 months.)
                          </span>
                        </span>
                      </span>
                    </TooltipTrigger>
                    {!hasPaymentMethod && (
                      <TooltipContent>
                        <p>Add a payment method to use auto-renew.</p>
                      </TooltipContent>
                    )}
                  </Tooltip>
                </TooltipProvider>
              </div>

              {isMembershipRevoked ? (
                <Alert
                  variant="destructive"
                  className="border-red-300 bg-red-50 text-red-900"
                >
                  <AlertTitle>Membership access revoked</AlertTitle>
                  <AlertDescription>
                    <p className="mb-2">
                      You cannot complete this agreement because your membership
                      access has been revoked by an administrator.
                    </p>
                    {membershipRevokedReason && (
                      <p className="mb-2">
                        <span className="font-semibold">Reason:</span>{" "}
                        {membershipRevokedReason}
                      </p>
                    )}
                    {membershipRevokedAt && (
                      <p className="text-sm">
                        Since{" "}
                        {formatBusinessDateTime(membershipRevokedAt, undefined, {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </p>
                    )}
                    <p className="mt-2 text-sm">
                      Contact Makerspace staff if you believe this is an error.
                    </p>
                  </AlertDescription>
                </Alert>
              ) : existingForm && !showNewSignature ? (
                <div className="mb-6">
                  <Alert className="mb-4">
                    <Info className="h-4 w-4" />
                    <AlertDescription>
                      You have already signed the membership agreement for this
                      plan.
                    </AlertDescription>
                  </Alert>

                  <div className="space-y-4">
                    <Button
                      onClick={handleContinueWithExisting}
                      disabled={
                        loading ||
                        !!(
                          userActiveMembership &&
                          userActiveMembership.billingCycle !== "monthly"
                        )
                      }
                      className="w-full bg-indigo-500 hover:bg-indigo-600 text-white py-3 px-4 rounded-lg font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {loading ? "Processing..." : "Continue to Payment"}
                    </Button>

                    <Button
                      onClick={() => setShowNewSignature(true)}
                      variant="outline"
                      className="w-full"
                    >
                      Provide New Signature
                    </Button>
                  </div>
                </div>
              ) : (
                // ORIGINAL FORM SECTION
                <Form {...form}>
                  <RouterForm method="post" onSubmit={handleFormSubmit}>
                    {/* Membership Agreement Section */}
                    <div className="mb-6">
                      <FormLabel className="text-base text-gray-900">
                        Membership Agreement{" "}
                        <span className="text-red-500">*</span>
                      </FormLabel>
                      {/* Plain div, not FormDescription: that renders a <p>,
                          which cannot legally contain the list below */}
                      <div className="text-sm text-gray-600 mb-4">
                        <div className="font-semibold mb-2">
                          To sign the Membership Agreement:
                        </div>
                        <ol className="list-decimal list-inside space-y-1 ml-2">
                          <li>
                            First click the "Download the Membership Agreement"
                            button. You will see that you can now add a
                            signature.
                          </li>
                          <li>
                            Review the Membership Agreement file that downloads.
                          </li>
                          <li>
                            Go back to the member platform page and sign the
                            Signature area.
                          </li>
                          <li>Click the "Continue to Payment" button.</li>
                        </ol>
                      </div>

                      <div className="mb-4">
                        <Button
                          type="button"
                          onClick={downloadAgreement}
                          className="bg-blue-500 hover:bg-blue-600 text-white px-4 py-2 rounded-lg flex items-center"
                        >
                          <Download className="w-4 h-4 mr-2" />
                          Download Membership Agreement
                        </Button>
                        {agreementDocumentViewed && (
                          <p className="text-green-600 text-sm mt-2">
                            ✓ Agreement document downloaded
                          </p>
                        )}
                      </div>

                      <FormField
                        control={form.control}
                        name="agreementSignature"
                        render={({ field }) => (
                          <FormItem>
                            <FormControl>
                              <div>
                                <DigitalSignaturePad
                                  value={field.value ?? null}
                                  onChange={field.onChange}
                                  disabled={!agreementDocumentViewed}
                                />
                                <input
                                  type="hidden"
                                  name="agreementSignature"
                                  value={field.value || ""}
                                />
                              </div>
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </div>

                    <input
                      type="hidden"
                      name="billingCycle"
                      value={selectedBillingCycle}
                    />
                    <input
                      type="hidden"
                      name="autoRenew"
                      value={autoRenew ? "true" : "false"}
                    />

                    {/* Submit Button */}
                    <button
                      type="submit"
                      disabled={
                        loading ||
                        !agreementDocumentViewed ||
                        !!(
                          userActiveMembership &&
                          userActiveMembership.billingCycle !== "monthly"
                        )
                      }
                      className="w-full bg-indigo-500 hover:bg-indigo-600 text-white py-3 px-4 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed transition-colors font-semibold"
                    >
                      {loading ? "Processing..." : "Continue to Payment"}
                    </button>

                    {/* Cancel button if showing new signature */}
                    {existingForm && showNewSignature && (
                      <Button
                        type="button"
                        onClick={() => setShowNewSignature(false)}
                        variant="outline"
                        className="w-full mt-4"
                      >
                        Cancel - Use Existing Signature
                      </Button>
                    )}
                  </RouterForm>
                </Form>
              )}
            </div>
          </div>
        </main>
      </div>
    </SidebarProvider>
  );
}
