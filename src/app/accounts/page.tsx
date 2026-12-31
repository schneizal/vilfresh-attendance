"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, CheckCircle2, Trash2, X } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmployeeAvatar } from "@/components/EmployeeAvatar";
import { PageLoader } from "@/components/PageLoader";
import { ListSkeleton, TableSkeleton } from "@/components/Skeleton";
import { useAuth } from "@/context/AuthContext";
import { listEmployees } from "@/lib/attendanceService";
import { deleteStoredAvatar, resolveAvatarUrls } from "@/lib/avatarService";
import {
  deleteAccountInvite,
  getAppSettings,
  listAccountInvites,
  listAuditLogs,
  listProfiles,
  ownerDeactivateAccount,
  ownerReactivateAccount,
  ownerSetUserRole,
  ownerUpdateLateGrace,
  staffCreateAccount,
  staffReviewAccountRequest,
} from "@/lib/authService";
import { findDuplicateEnrolledEmployee } from "@/lib/faceRecognition";
import { getSupabaseClient } from "@/lib/supabase";
import { HUB_LOCATIONS } from "@/types/attendance";
import type { AccountInvite, AuditLog, UserProfile } from "@/types/auth";

export default function AccountsPage() {
  const router = useRouter();
  const { loading, profile } = useAuth();

  const [profiles, setProfiles] = useState<UserProfile[]>([]);
  const [invites, setInvites] = useState<AccountInvite[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [lateGraceMins, setLateGraceMins] = useState<number>(15);
  const [savingGrace, setSavingGrace] = useState(false);
  const [fetching, setFetching] = useState(true);

  const [createName, setCreateName] = useState("");
  const [createEmail, setCreateEmail] = useState("");
  const [createPassword, setCreatePassword] = useState("");
  const [createRole, setCreateRole] = useState<"owner" | "admin" | "employee">(
    "employee"
  );
  const [accountSearch, setAccountSearch] = useState("");
  const [avatarUrls, setAvatarUrls] = useState<Record<string, string>>({});
  const [lightboxReq, setLightboxReq] = useState<UserProfile | null>(null);
  const [reqShiftStartMap, setReqShiftStartMap] = useState<
    Record<string, string>
  >({});
  const [reqShiftEndMap, setReqShiftEndMap] = useState<Record<string, string>>(
    {}
  );
  const [reqHubMap, setReqHubMap] = useState<Record<string, string>>({});
  const [reqExemptMap, setReqExemptMap] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [deactivateTarget, setDeactivateTarget] = useState<UserProfile | null>(
    null
  );
  const [reactivateTarget, setReactivateTarget] = useState<UserProfile | null>(
    null
  );
  const [promoteOwnerTarget, setPromoteOwnerTarget] =
    useState<UserProfile | null>(null);
  const [demoteOwnerTarget, setDemoteOwnerTarget] =
    useState<UserProfile | null>(null);
  const [rejectTarget, setRejectTarget] = useState<UserProfile | null>(null);
  const [deleteInviteTarget, setDeleteInviteTarget] =
    useState<AccountInvite | null>(null);
  const [approveRejectedTarget, setApproveRejectedTarget] =
    useState<UserProfile | null>(null);
  const [rejShiftStart, setRejShiftStart] = useState("06:00");
  const [rejShiftEnd, setRejShiftEnd] = useState("14:00");
  const [rejHub, setRejHub] = useState<string>(HUB_LOCATIONS[0]);
  const [rejExempt, setRejExempt] = useState(false);
  const [rejRole, setRejRole] = useState<"admin" | "employee">("employee");
  const [approveRejectedError, setApproveRejectedError] = useState<
    string | null
  >(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  const isOwner = profile?.role === "owner";

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) {
      setFetching(true);
    }
    try {
      const [p, i, settings] = await Promise.all([
        listProfiles(),
        listAccountInvites(),
        getAppSettings(),
      ]);
      setProfiles(p);
      setInvites(i);
      setLateGraceMins(settings.late_grace_minutes);
      if (profile?.role === "owner") {
        const a = await listAuditLogs();
        setAuditLogs(a);
      }
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to load accounts.",
      });
    } finally {
      if (!silent) {
        setFetching(false);
      }
    }
  }, [profile?.role]);

  useEffect(() => {
    if (loading) return;
    if (!profile) {
      router.replace("/login");
      return;
    }
    if (profile.role !== "owner" && profile.role !== "admin") {
      router.replace("/remote");
      return;
    }
    void loadAll();
  }, [loadAll, loading, profile, router]);

  // Live updates when a new applicant requests access
  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase || !profile) return;

    const channel = supabase
      .channel("vilfresh-accounts-realtime")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "profiles" },
        () => void loadAll(true)
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [loadAll, profile]);

  const pendingProfiles = useMemo(
    () => profiles.filter((u) => u.approval_status === "pending"),
    [profiles]
  );

  useEffect(() => {
    const paths = pendingProfiles
      .map((u) => u.requested_avatar_path)
      .filter((p): p is string => Boolean(p));
    if (paths.length === 0) return;
    let active = true;
    void resolveAvatarUrls(paths).then((resolved) => {
      if (active) {
        setAvatarUrls((prev) => ({ ...prev, ...resolved }));
      }
    });
    return () => {
      active = false;
    };
  }, [pendingProfiles]);

  const reviewedProfiles = useMemo(() => {
    const q = accountSearch.trim().toLowerCase();
    return profiles
      .filter((u) => u.approval_status !== "pending")
      .filter(
        (u) =>
          !q ||
          u.full_name.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          u.role.toLowerCase().includes(q)
      );
  }, [accountSearch, profiles]);

  const handleReview = async (
    target: UserProfile,
    decision: "approve" | "reject",
    role: "admin" | "employee" = "employee"
  ) => {
    setReviewingId(target.id);
    setFeedback(null);
    try {
      const descriptors = target.requested_face_descriptors;
      if (
        decision === "approve" &&
        Array.isArray(descriptors) &&
        descriptors.length > 0
      ) {
        try {
          const activeEmps = await listEmployees();
          const duplicate = findDuplicateEnrolledEmployee(
            descriptors,
            activeEmps
          );
          if (duplicate) {
            setFeedback({
              type: "err",
              text: `Face match warning: ${target.full_name}'s face closely matches existing employee ${duplicate.full_name} (${duplicate.employee_code}). Please verify before approving.`,
            });
            setReviewingId(null);
            return;
          }
        } catch {
          // Non-fatal if duplicate check fails
        }
      }

      const customStart = reqShiftStartMap[target.id]?.trim() || "";
      const customEnd = reqShiftEndMap[target.id]?.trim() || "";
      const customExempt = Boolean(reqExemptMap[target.id]);
      const customHub =
        reqHubMap[target.id] ||
        (target.requested_hub &&
        HUB_LOCATIONS.includes(
          target.requested_hub as (typeof HUB_LOCATIONS)[number]
        )
          ? target.requested_hub
          : HUB_LOCATIONS[0]);

      if (decision === "approve" && !customExempt && (!customStart || !customEnd)) {
        setFeedback({
          type: "err",
          text: "Please enter both Check-In and Check-Out timings (or select Flexible timing) before approving.",
        });
        setReviewingId(null);
        return;
      }

      await staffReviewAccountRequest(
        target.id,
        decision,
        role,
        decision === "approve"
          ? {
              shift_start: customStart ? `${customStart}:00` : "06:00:00",
              shift_end: customEnd ? `${customEnd}:00` : "14:00:00",
              late_alert_exempt: customExempt,
              hub_location: customHub,
            }
          : undefined
      );

      if (decision === "reject" && target.requested_avatar_path) {
        await deleteStoredAvatar(target.requested_avatar_path);
      }

      setFeedback({
        type: "ok",
        text:
          decision === "approve"
            ? `Approved ${target.full_name} as ${role}${
                Array.isArray(descriptors) && descriptors.length > 0
                  ? " with face profile enrolled"
                  : ""
              }.`
            : `Declined ${target.full_name}'s request.`,
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Action failed.",
      });
    } finally {
      setReviewingId(null);
    }
  };

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const result = await staffCreateAccount({
        full_name: createName,
        email: createEmail,
        password: createPassword || undefined,
        role: isOwner ? createRole : "employee",
      });
      setCreateName("");
      setCreateEmail("");
      setCreatePassword("");
      setFeedback({
        type: "ok",
        text: result.message || "Account created.",
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to create account.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRoleToggle = async (
    target: UserProfile,
    newRole: "owner" | "admin" | "employee"
  ) => {
    setFeedback(null);
    try {
      await ownerSetUserRole(target.id, newRole);
      setFeedback({
        type: "ok",
        text: `${target.full_name} is now ${newRole}.`,
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Role update failed.",
      });
    }
  };

  const handleConfirmPromoteOwner = async () => {
    if (!promoteOwnerTarget) return;
    setDialogBusy(true);
    setFeedback(null);
    try {
      await ownerSetUserRole(promoteOwnerTarget.id, "owner");
      setFeedback({
        type: "ok",
        text: `${promoteOwnerTarget.full_name} is now an Owner.`,
      });
      setPromoteOwnerTarget(null);
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Promotion failed.",
      });
    } finally {
      setDialogBusy(false);
    }
  };

  const handleConfirmDemoteOwner = async () => {
    if (!demoteOwnerTarget) return;
    setDialogBusy(true);
    setFeedback(null);
    try {
      await ownerSetUserRole(demoteOwnerTarget.id, "admin");
      setFeedback({
        type: "ok",
        text: `${demoteOwnerTarget.full_name} is now an Admin.`,
      });
      setDemoteOwnerTarget(null);
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Role update failed.",
      });
      setDemoteOwnerTarget(null);
    } finally {
      setDialogBusy(false);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectTarget) return;
    setDialogBusy(true);
    try {
      await handleReview(rejectTarget, "reject");
      setRejectTarget(null);
    } finally {
      setDialogBusy(false);
    }
  };

  const handleConfirmDeleteInvite = async () => {
    if (!deleteInviteTarget) return;
    setDialogBusy(true);
    setFeedback(null);
    try {
      await deleteAccountInvite(deleteInviteTarget.id);
      setFeedback({
        type: "ok",
        text: `Revoked pending invite for ${deleteInviteTarget.email}.`,
      });
      setDeleteInviteTarget(null);
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to revoke invite.",
      });
      setDeleteInviteTarget(null);
    } finally {
      setDialogBusy(false);
    }
  };

  const handleApproveRejectedSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approveRejectedTarget) return;
    if (!rejExempt && (!rejShiftStart.trim() || !rejShiftEnd.trim())) {
      setApproveRejectedError(
        "Please enter both Check-In and Check-Out timings (or select Flexible timing)."
      );
      return;
    }
    setDialogBusy(true);
    setApproveRejectedError(null);
    setFeedback(null);
    try {
      await staffReviewAccountRequest(
        approveRejectedTarget.id,
        "approve",
        isOwner ? rejRole : "employee",
        {
          shift_start: rejShiftStart ? `${rejShiftStart}:00` : "06:00:00",
          shift_end: rejShiftEnd ? `${rejShiftEnd}:00` : "14:00:00",
          late_alert_exempt: rejExempt,
          hub_location: rejHub,
        }
      );
      setFeedback({
        type: "ok",
        text: `Approved ${approveRejectedTarget.full_name} as ${
          isOwner ? rejRole : "employee"
        }.`,
      });
      setApproveRejectedTarget(null);
      await loadAll();
    } catch (err) {
      setApproveRejectedError(
        err instanceof Error ? err.message : "Approval failed."
      );
    } finally {
      setDialogBusy(false);
    }
  };

  const handleConfirmDeactivate = async () => {
    if (!deactivateTarget) return;
    setDialogBusy(true);
    setFeedback(null);
    try {
      await ownerDeactivateAccount(deactivateTarget.id);
      setFeedback({
        type: "ok",
        text: `Deactivated ${deactivateTarget.full_name}. Past attendance logs preserved.`,
      });
      setDeactivateTarget(null);
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Deactivation failed.",
      });
    } finally {
      setDialogBusy(false);
    }
  };

  const handleConfirmReactivate = async () => {
    if (!reactivateTarget) return;
    setDialogBusy(true);
    setFeedback(null);
    try {
      await ownerReactivateAccount(reactivateTarget.id);
      setFeedback({
        type: "ok",
        text: `Reactivated ${reactivateTarget.full_name}. If linked to an employee profile, please re-scan their face under Registration.`,
      });
      setReactivateTarget(null);
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Reactivation failed.",
      });
    } finally {
      setDialogBusy(false);
    }
  };

  const handleUpdateGrace = async (minutes: number) => {
    setSavingGrace(true);
    setFeedback(null);
    try {
      const updated = await ownerUpdateLateGrace(minutes);
      setLateGraceMins(updated.late_grace_minutes);
      setFeedback({
        type: "ok",
        text:
          updated.late_grace_minutes < 0
            ? "Late alerts turned off globally."
            : updated.late_grace_minutes === 0
            ? "Late grace period set to 0 min (strict shift start)."
            : `Late grace period set to ${updated.late_grace_minutes} min.`,
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: "err",
        text:
          err instanceof Error
            ? err.message
            : "Could not update late grace period.",
      });
    } finally {
      setSavingGrace(false);
    }
  };

  if (
    loading ||
    !profile ||
    (profile.role !== "owner" && profile.role !== "admin")
  ) {
    return <PageLoader />;
  }

  return (
    <div className="animate-vf-in space-y-6">
      <div>
        <p className="vf-eyebrow">Access &amp; Policy</p>
        <h1 className="font-display mt-1 text-3xl font-medium tracking-tight text-ink">
          Accounts
        </h1>
        <p className="mt-0.5 text-sm text-ink-muted">
          {isOwner
            ? "Approvals, roles, late grace policy, and security activity."
            : "Approve requests and create employee accounts."}
        </p>
      </div>

      {feedback && (
        <p
          role={feedback.type === "err" ? "alert" : "status"}
          className={`rounded-xl border px-4 py-2.5 text-xs font-medium ${
            feedback.type === "ok"
              ? "border-moss/25 bg-white text-forest shadow-sm"
              : "border-danger/25 bg-red-50/80 text-danger"
          }`}
        >
          {feedback.text}
        </p>
      )}

      {/* 1. One-Tap Pending Approvals */}
      <div className="vf-card space-y-3 p-6">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-xl font-medium text-ink">
            Pending Approvals ({pendingProfiles.length})
          </h2>
        </div>

        {fetching ? (
          <ListSkeleton rows={2} />
        ) : pendingProfiles.length === 0 ? (
          <p className="text-xs text-ink-muted">
            No pending account requests right now.
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {pendingProfiles.map((req) => {
              const busyRow = reviewingId === req.id;
              const reqAvatarUrl = req.requested_avatar_path
                ? avatarUrls[req.requested_avatar_path]
                : undefined;
              const faceCount = Array.isArray(req.requested_face_descriptors)
                ? req.requested_face_descriptors.length
                : 0;
              const isFlexible = Boolean(reqExemptMap[req.id]);
              const shiftStartVal = reqShiftStartMap[req.id] ?? "";
              const shiftEndVal = reqShiftEndMap[req.id] ?? "";
              const timingsReady =
                isFlexible || (Boolean(shiftStartVal) && Boolean(shiftEndVal));

              return (
                <li key={req.id} className="space-y-3 py-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3.5">
                      <EmployeeAvatar
                        name={req.full_name}
                        src={reqAvatarUrl}
                        size="lg"
                        ring={Boolean(reqAvatarUrl)}
                        onClick={
                          reqAvatarUrl ? () => setLightboxReq(req) : undefined
                        }
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-semibold text-ink">
                            {req.full_name}
                          </p>
                          {faceCount > 0 ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-forest/10 px-2 py-0.5 text-[10px] font-semibold text-forest">
                              <CheckCircle2 className="h-3 w-3 text-moss" />
                              Face Scan ({faceCount}/4)
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-cream px-2 py-0.5 text-[10px] font-medium text-ink-muted">
                              No Face Scan
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-ink-muted">
                          {req.email}
                          {req.requested_phone
                            ? ` · ${req.requested_phone}`
                            : ""}
                        </p>
                        {(req.requested_department || req.requested_hub) && (
                          <p className="text-xs text-ink-muted">
                            {[req.requested_department, req.requested_hub]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <button
                        type="button"
                        disabled={busyRow || !timingsReady}
                        title={
                          !timingsReady
                            ? "Enter Check-In and Check-Out timings first"
                            : undefined
                        }
                        onClick={() =>
                          void handleReview(req, "approve", "employee")
                        }
                        className="vf-btn-primary min-h-[36px] px-3.5 py-1.5 text-xs"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Approve
                      </button>

                      {isOwner && (
                        <button
                          type="button"
                          disabled={busyRow || !timingsReady}
                          title={
                            !timingsReady
                              ? "Enter Check-In and Check-Out timings first"
                              : undefined
                          }
                          onClick={() =>
                            void handleReview(req, "approve", "admin")
                          }
                          className="vf-btn-ghost min-h-[36px] px-3 py-1.5 text-xs font-semibold text-forest disabled:opacity-50"
                        >
                          Approve as Admin
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={busyRow}
                        onClick={() => setRejectTarget(req)}
                        className="vf-btn-ghost min-h-[36px] px-3 py-1.5 text-xs text-ink-soft hover:text-danger"
                      >
                        <X className="h-3.5 w-3.5" />
                        Reject
                      </button>
                    </div>
                  </div>

                  <div className="grid gap-2.5 rounded-xl border border-line bg-cream/40 p-3.5 text-xs sm:grid-cols-4">
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-ink-soft">
                        Hub Location
                      </label>
                      <select
                        value={
                          reqHubMap[req.id] ??
                          (req.requested_hub &&
                          HUB_LOCATIONS.includes(
                            req.requested_hub as (typeof HUB_LOCATIONS)[number]
                          )
                            ? req.requested_hub
                            : HUB_LOCATIONS[0])
                        }
                        onChange={(e) =>
                          setReqHubMap((prev) => ({
                            ...prev,
                            [req.id]: e.target.value,
                          }))
                        }
                        className="vf-input py-1.5 text-xs"
                      >
                        {HUB_LOCATIONS.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-ink-soft">
                        Check-In {!isFlexible && <span className="text-danger">*</span>}
                      </label>
                      <input
                        type="time"
                        required={!isFlexible}
                        value={shiftStartVal}
                        onChange={(e) =>
                          setReqShiftStartMap((prev) => ({
                            ...prev,
                            [req.id]: e.target.value,
                          }))
                        }
                        className="vf-input py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-ink-soft">
                        Check-Out {!isFlexible && <span className="text-danger">*</span>}
                      </label>
                      <input
                        type="time"
                        required={!isFlexible}
                        value={shiftEndVal}
                        onChange={(e) =>
                          setReqShiftEndMap((prev) => ({
                            ...prev,
                            [req.id]: e.target.value,
                          }))
                        }
                        className="vf-input py-1.5 text-xs"
                      />
                    </div>
                    <label className="flex cursor-pointer items-center gap-2 self-end pb-2 text-xs text-ink-soft">
                      <input
                        type="checkbox"
                        checked={isFlexible}
                        onChange={(e) =>
                          setReqExemptMap((prev) => ({
                            ...prev,
                            [req.id]: e.target.checked,
                          }))
                        }
                        className="h-3.5 w-3.5 rounded accent-forest"
                      />
                      <span>Flexible timing</span>
                    </label>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* 2. Owner-Only Attendance Policy (Late Grace Window) */}
      {isOwner && (
        <div className="vf-card flex flex-wrap items-center justify-between gap-3 p-6">
          <div>
            <h2 className="font-display text-xl font-medium text-ink">
              Late Arrival Grace Period
            </h2>
            <p className="text-xs text-ink-muted">
              Grace window after shift start, or Off to disable late alerts.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {[-1, 0, 5, 10, 15, 30].map((mins) => {
              const selected = lateGraceMins === mins;
              return (
                <button
                  key={mins}
                  type="button"
                  disabled={savingGrace}
                  onClick={() => void handleUpdateGrace(mins)}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                    selected
                      ? "bg-forest text-white"
                      : "bg-cream text-ink-soft hover:bg-cream-d"
                  }`}
                >
                  {mins === -1 ? "Off" : `${mins} min`}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 3. Create Account (Owner & Admin) */}
      <form
        onSubmit={handleCreateAccount}
        className="vf-card space-y-4 p-6"
      >
        <div>
          <h2 className="font-display text-xl font-medium text-ink">
            Create Account
          </h2>
          <p className="text-xs text-ink-muted">
            Leave password blank for Google sign-in.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <input
            required
            value={createName}
            onChange={(e) => setCreateName(e.target.value)}
            placeholder="Full Name"
            className="vf-input"
          />
          <input
            type="email"
            required
            value={createEmail}
            onChange={(e) => setCreateEmail(e.target.value)}
            placeholder="email@gmail.com"
            className="vf-input"
          />
          <input
            type="password"
            minLength={6}
            value={createPassword}
            onChange={(e) => setCreatePassword(e.target.value)}
            placeholder="Password (optional)"
            className="vf-input"
          />
          {isOwner ? (
            <select
              value={createRole}
              onChange={(e) =>
                setCreateRole(e.target.value as "owner" | "admin" | "employee")
              }
              className="vf-input"
            >
              <option value="employee">Employee</option>
              <option value="admin">Administrator</option>
              <option value="owner">Owner</option>
            </select>
          ) : (
            <div className="flex items-center rounded-[10px] border border-line bg-cream px-3 py-2 text-sm text-ink-muted">
              Employee
            </div>
          )}
          <button
            type="submit"
            disabled={busy}
            className="vf-btn-primary"
          >
            {busy ? "Creating..." : "Create Account"}
          </button>
        </div>
      </form>

      {/* 3. Active & Reviewed Accounts */}
      <div className="vf-card space-y-4 p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-xl font-medium text-ink">
            Accounts ({reviewedProfiles.length})
          </h2>
          <input
            aria-label="Search accounts"
            value={accountSearch}
            onChange={(e) => setAccountSearch(e.target.value)}
            placeholder="Search name, email, role..."
            className="vf-input max-w-[220px] py-1.5 text-xs"
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line text-xs font-semibold text-ink-muted">
              <tr>
                <th className="py-2.5 pr-4">User</th>
                <th className="py-2.5 pr-4">Role</th>
                <th className="py-2.5 pr-4">Status</th>
                <th className="py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {fetching ? (
                <TableSkeleton cols={4} rows={3} />
              ) : reviewedProfiles.length === 0 ? (
                <tr>
                  <td
                    colSpan={4}
                    className="py-6 text-center text-xs text-ink-muted"
                  >
                    No accounts yet.
                  </td>
                </tr>
              ) : (
                reviewedProfiles.map((user) => (
                  <tr key={user.id}>
                    <td className="py-3 pr-4">
                      <p className="font-semibold text-ink">
                        {user.full_name}
                      </p>
                      <p className="text-xs text-ink-muted">{user.email}</p>
                    </td>
                    <td className="py-3 pr-4 text-xs font-semibold capitalize text-moss">
                      {user.role}
                    </td>
                    <td className="py-3 pr-4 text-xs text-ink-soft">
                      {user.approval_status === "rejected"
                        ? "Declined"
                        : user.is_active
                        ? "Active"
                        : "Deactivated"}
                    </td>
                    <td className="py-3 text-right text-xs">
                      {user.id === profile.id ? (
                        <span className="text-ink-muted">You (Owner)</span>
                      ) : user.approval_status === "rejected" ? (
                        <button
                          type="button"
                          onClick={() => {
                            setApproveRejectedTarget(user);
                            setApproveRejectedError(null);
                            setRejShiftStart("06:00");
                            setRejShiftEnd("14:00");
                            setRejExempt(false);
                            setRejRole("employee");
                            setRejHub(
                              user.requested_hub &&
                                HUB_LOCATIONS.includes(
                                  user.requested_hub as (typeof HUB_LOCATIONS)[number]
                                )
                                ? user.requested_hub
                                : HUB_LOCATIONS[0]
                            );
                          }}
                          className="font-semibold text-forest hover:underline"
                        >
                          Approve
                        </button>
                      ) : !user.is_active ? (
                        isOwner ? (
                          <button
                            type="button"
                            onClick={() => setReactivateTarget(user)}
                            className="font-semibold text-forest hover:underline"
                          >
                            Reactivate
                          </button>
                        ) : (
                          <span className="text-ink-muted">Removed</span>
                        )
                      ) : isOwner ? (
                        <div className="inline-flex flex-wrap items-center justify-end gap-3">
                          {user.role === "owner" ? (
                            <button
                              type="button"
                              onClick={() => setDemoteOwnerTarget(user)}
                              className="font-medium text-ink-soft hover:underline"
                            >
                              Make Admin
                            </button>
                          ) : user.role === "admin" ? (
                            <>
                              <button
                                type="button"
                                onClick={() => setPromoteOwnerTarget(user)}
                                className="font-semibold text-forest hover:underline"
                              >
                                Make Owner
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleRoleToggle(user, "employee")
                                }
                                className="font-medium text-ink-soft hover:underline"
                              >
                                Remove Admin
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleRoleToggle(user, "admin")
                                }
                                className="font-semibold text-forest hover:underline"
                              >
                                Make Admin
                              </button>
                              <button
                                type="button"
                                onClick={() => setPromoteOwnerTarget(user)}
                                className="font-semibold text-moss hover:underline"
                              >
                                Make Owner
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => setDeactivateTarget(user)}
                            className="font-semibold text-danger hover:underline"
                          >
                            Remove
                          </button>
                        </div>
                      ) : (
                        <span className="text-ink-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 4. Pre-Authorized Invites */}
      {invites.filter((i) => !i.accepted_at).length > 0 && (
        <div className="vf-card space-y-2 p-6">
          <h2 className="font-display text-xl font-medium text-ink">
            Pending Invites
          </h2>
          <ul className="divide-y divide-line text-sm">
            {invites
              .filter((i) => !i.accepted_at)
              .map((inv) => (
                <li
                  key={inv.id}
                  className="flex items-center justify-between py-2.5"
                >
                  <div>
                    <p className="font-semibold text-ink">
                      {inv.full_name}{" "}
                      <span className="text-xs font-medium capitalize text-moss">
                        ({inv.role})
                      </span>
                    </p>
                    <p className="text-xs text-ink-muted">{inv.email}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDeleteInviteTarget(inv)}
                    className="p-1.5 text-ink-muted hover:text-danger"
                    title="Revoke invite"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </li>
              ))}
          </ul>
        </div>
      )}

      {/* 5. Owner-Only Security Activity Log */}
      {isOwner && (
        <div className="vf-card space-y-2 p-6">
          <h2 className="font-display text-xl font-medium text-ink">
            Activity Log
          </h2>
          {auditLogs.length === 0 ? (
            <p className="text-xs text-ink-muted">No activity recorded yet.</p>
          ) : (
            <ul className="divide-y divide-line text-xs">
              {auditLogs.map((entry) => (
                <li
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                >
                  <div className="text-ink-soft">
                    <span className="font-semibold text-ink">
                      {entry.action}
                    </span>{" "}
                    · {entry.target_label}{" "}
                    <span className="text-ink-muted">
                      ({entry.actor_email || "system"})
                    </span>
                  </div>
                  <span className="text-ink-muted">
                    {new Date(entry.created_at).toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deactivateTarget)}
        title="Remove Account?"
        description={
          deactivateTarget
            ? `Remove ${deactivateTarget.full_name} (${deactivateTarget.email})? Login access will be revoked and face vectors wiped, while past attendance logs stay preserved for payroll.`
            : ""
        }
        confirmLabel="Remove Account"
        variant="danger"
        busy={dialogBusy}
        onConfirm={() => void handleConfirmDeactivate()}
        onCancel={() => setDeactivateTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(promoteOwnerTarget)}
        title="Promote to Owner?"
        description={
          promoteOwnerTarget
            ? `Give ${promoteOwnerTarget.full_name} (${promoteOwnerTarget.email}) full Owner privileges? Owners can create/manage other Owners, Admins, policies, and accounts.`
            : ""
        }
        confirmLabel="Promote to Owner"
        variant="primary"
        busy={dialogBusy}
        onConfirm={() => void handleConfirmPromoteOwner()}
        onCancel={() => setPromoteOwnerTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(reactivateTarget)}
        title="Reactivate Account?"
        description={
          reactivateTarget
            ? `Restore login access for ${reactivateTarget.full_name} (${reactivateTarget.email})? Note: if linked to an employee profile, they will need a fresh face scan on Registration before using the kiosk.`
            : ""
        }
        confirmLabel="Reactivate"
        variant="primary"
        busy={dialogBusy}
        onConfirm={() => void handleConfirmReactivate()}
        onCancel={() => setReactivateTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(demoteOwnerTarget)}
        title="Demote Owner to Admin?"
        description={
          demoteOwnerTarget
            ? `Remove Owner privileges from ${demoteOwnerTarget.full_name} (${demoteOwnerTarget.email}) and make them an Administrator?`
            : ""
        }
        confirmLabel="Make Admin"
        variant="danger"
        busy={dialogBusy}
        onConfirm={() => void handleConfirmDemoteOwner()}
        onCancel={() => setDemoteOwnerTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(rejectTarget)}
        title="Reject Account Request?"
        description={
          rejectTarget
            ? `Decline ${rejectTarget.full_name} (${rejectTarget.email})? Their uploaded verification photo and face scan will be deleted.`
            : ""
        }
        confirmLabel="Reject Request"
        variant="danger"
        busy={dialogBusy}
        onConfirm={() => void handleConfirmReject()}
        onCancel={() => setRejectTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteInviteTarget)}
        title="Revoke Pending Invite?"
        description={
          deleteInviteTarget
            ? `Revoke the pre-authorized invite for ${deleteInviteTarget.full_name} (${deleteInviteTarget.email})?`
            : ""
        }
        confirmLabel="Revoke Invite"
        variant="danger"
        busy={dialogBusy}
        onConfirm={() => void handleConfirmDeleteInvite()}
        onCancel={() => setDeleteInviteTarget(null)}
      />

      {/* Approve Previously Rejected Account Modal */}
      {approveRejectedTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="approve-rejected-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
          onClick={() => {
            if (!dialogBusy) setApproveRejectedTarget(null);
          }}
        >
          <form
            onSubmit={handleApproveRejectedSubmit}
            onClick={(e) => e.stopPropagation()}
            className="animate-vf-in vf-card w-full max-w-md space-y-4 p-6"
          >
            <div>
              <p className="vf-eyebrow">Restore &amp; Approve</p>
              <h2
                id="approve-rejected-title"
                className="font-display mt-1 text-2xl font-medium text-ink"
              >
                Approve {approveRejectedTarget.full_name}
              </h2>
              <p className="text-xs text-ink-muted">
                {approveRejectedTarget.email}
              </p>
            </div>

            {approveRejectedError && (
              <p
                role="alert"
                className="rounded-xl border border-danger/25 bg-red-50/80 px-3.5 py-2 text-xs font-medium text-danger"
              >
                {approveRejectedError}
              </p>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-ink-soft">
                  Hub Location
                </label>
                <select
                  value={rejHub}
                  onChange={(e) => setRejHub(e.target.value)}
                  className="vf-input py-1.5 text-xs"
                >
                  {HUB_LOCATIONS.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              {isOwner && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-ink-soft">
                    Role
                  </label>
                  <select
                    value={rejRole}
                    onChange={(e) =>
                      setRejRole(e.target.value as "admin" | "employee")
                    }
                    className="vf-input py-1.5 text-xs"
                  >
                    <option value="employee">Employee</option>
                    <option value="admin">Administrator</option>
                  </select>
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-semibold text-ink-soft">
                  Check-In {!rejExempt && <span className="text-danger">*</span>}
                </label>
                <input
                  type="time"
                  required={!rejExempt}
                  disabled={rejExempt}
                  value={rejShiftStart}
                  onChange={(e) => setRejShiftStart(e.target.value)}
                  className="vf-input py-1.5 text-xs disabled:opacity-50"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-ink-soft">
                  Check-Out {!rejExempt && <span className="text-danger">*</span>}
                </label>
                <input
                  type="time"
                  required={!rejExempt}
                  disabled={rejExempt}
                  value={rejShiftEnd}
                  onChange={(e) => setRejShiftEnd(e.target.value)}
                  className="vf-input py-1.5 text-xs disabled:opacity-50"
                />
              </div>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-soft">
              <input
                type="checkbox"
                checked={rejExempt}
                onChange={(e) => setRejExempt(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-forest"
              />
              <span>Flexible timing (exempt from late alerts)</span>
            </label>

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                disabled={dialogBusy}
                onClick={() => setApproveRejectedTarget(null)}
                className="vf-btn-ghost flex-1"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={dialogBusy}
                className="vf-btn-primary flex-1"
              >
                {dialogBusy ? "Approving..." : "Approve Account"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Verification Photo Lightbox */}
      {lightboxReq && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Verification photo for ${lightboxReq.full_name}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          onClick={() => setLightboxReq(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="animate-vf-pop vf-card w-full max-w-sm space-y-4 p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="vf-eyebrow">Verification Photo</p>
                <h3 className="font-display text-2xl font-medium text-ink">
                  {lightboxReq.full_name}
                </h3>
                <p className="text-xs text-ink-muted">{lightboxReq.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setLightboxReq(null)}
                className="rounded-full p-1.5 text-ink-muted hover:bg-cream hover:text-ink"
                aria-label="Close photo"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="overflow-hidden rounded-2xl border border-line bg-cream">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={
                  lightboxReq.requested_avatar_path
                    ? avatarUrls[lightboxReq.requested_avatar_path]
                    : ""
                }
                alt={lightboxReq.full_name}
                className="aspect-square w-full object-cover"
              />
            </div>
            {(lightboxReq.requested_department ||
              lightboxReq.requested_hub) && (
              <p className="text-center text-xs text-ink-soft">
                {[lightboxReq.requested_department, lightboxReq.requested_hub]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
