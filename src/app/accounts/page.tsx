"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, Trash2, X } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ListSkeleton, TableSkeleton } from "@/components/Skeleton";
import { useAuth } from "@/context/AuthContext";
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
import { getSupabaseClient } from "@/lib/supabase";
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
  const [createRole, setCreateRole] = useState<"admin" | "employee">("employee");
  const [busy, setBusy] = useState(false);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [deactivateTarget, setDeactivateTarget] = useState<UserProfile | null>(
    null
  );
  const [reactivateTarget, setReactivateTarget] = useState<UserProfile | null>(
    null
  );
  const [dialogBusy, setDialogBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  const isOwner = profile?.role === "owner";

  const loadAll = useCallback(async () => {
    setFetching(true);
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
      setFetching(false);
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
        () => void loadAll()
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

  const reviewedProfiles = useMemo(
    () => profiles.filter((u) => u.approval_status !== "pending"),
    [profiles]
  );

  const handleReview = async (
    target: UserProfile,
    decision: "approve" | "reject",
    role: "admin" | "employee" = "employee"
  ) => {
    setReviewingId(target.id);
    setFeedback(null);
    try {
      await staffReviewAccountRequest(target.id, decision, role);
      setFeedback({
        type: "ok",
        text:
          decision === "approve"
            ? `Approved ${target.full_name} as ${role}.`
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
    newRole: "admin" | "employee"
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
          updated.late_grace_minutes === 0
            ? "Late arrival grace period set to None (strict shift start)."
            : `Late arrival grace period updated to ${updated.late_grace_minutes} minutes.`,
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
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-green-600" />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-xl font-bold text-gray-900">
          Accounts &amp; Approvals
        </h1>
        <p className="text-sm text-gray-500">
          {isOwner
            ? "Approve requests in one tap, create accounts, manage roles, and review activity."
            : "Approve employee account requests in one tap and create new employee accounts."}
        </p>
      </div>

      {feedback && (
        <p
          className={`border-l-2 pl-3 text-xs font-medium ${
            feedback.type === "ok"
              ? "border-green-600 text-green-800"
              : "border-red-600 text-red-700"
          }`}
        >
          {feedback.text}
        </p>
      )}

      {/* 1. One-Tap Pending Approvals */}
      <div className="space-y-3 border-t border-gray-200 pt-5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-gray-900">
            Pending Approvals ({pendingProfiles.length})
          </h2>
          {pendingProfiles.length > 0 && (
            <span className="text-xs font-medium text-green-700">
              Tap once to approve
            </span>
          )}
        </div>

        {fetching ? (
          <ListSkeleton rows={2} />
        ) : pendingProfiles.length === 0 ? (
          <p className="text-xs text-gray-400">
            No pending account requests right now.
          </p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {pendingProfiles.map((req) => {
              const busyRow = reviewingId === req.id;
              return (
                <li
                  key={req.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0 border-l-2 border-green-600 pl-3">
                    <p className="text-sm font-medium text-gray-900">
                      {req.full_name}
                    </p>
                    <p className="text-xs text-gray-500">
                      {req.email}
                      {req.requested_phone ? ` · ${req.requested_phone}` : ""}
                    </p>
                    {(req.requested_department || req.requested_hub) && (
                      <p className="text-xs text-gray-400">
                        {[req.requested_department, req.requested_hub]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <button
                      type="button"
                      disabled={busyRow}
                      onClick={() =>
                        void handleReview(req, "approve", "employee")
                      }
                      className="inline-flex items-center gap-1 rounded-lg bg-green-600 px-3 py-1.5 font-medium text-white hover:bg-green-700 disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Approve
                    </button>

                    {isOwner && (
                      <button
                        type="button"
                        disabled={busyRow}
                        onClick={() =>
                          void handleReview(req, "approve", "admin")
                        }
                        className="rounded-lg border border-green-600/30 px-2.5 py-1.5 font-medium text-green-700 hover:bg-green-50 disabled:opacity-50"
                      >
                        Approve as Admin
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={busyRow}
                      onClick={() => void handleReview(req, "reject")}
                      className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1.5 font-medium text-gray-600 hover:text-red-600 disabled:opacity-50"
                    >
                      <X className="h-3.5 w-3.5" />
                      Reject
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* 2. Owner-Only Attendance Policy (Late Grace Window) */}
      {isOwner && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 pt-5">
          <div>
            <h2 className="text-sm font-semibold text-gray-900">
              Late Arrival Grace Period
            </h2>
            <p className="text-xs text-gray-500">
              Minutes allowed after shift start before a check-in is marked Late.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {[0, 5, 10, 15, 30].map((mins) => {
              const selected = lateGraceMins === mins;
              return (
                <button
                  key={mins}
                  type="button"
                  disabled={savingGrace}
                  onClick={() => void handleUpdateGrace(mins)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
                    selected
                      ? "bg-green-600 text-white"
                      : "border border-gray-200 text-gray-600 hover:bg-gray-50"
                  }`}
                >
                  {mins === 0 ? "None" : `${mins} min`}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 3. Create Account (Owner & Admin) */}
      <form
        onSubmit={handleCreateAccount}
        className="space-y-3 border-y border-gray-200 py-5"
      >
        <div>
          <h2 className="text-sm font-semibold text-gray-900">
            Create Account
          </h2>
          <p className="text-xs text-gray-500">
            Leave password blank for Google Gmail sign-in, or enter an initial
            password to create the login immediately.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <input
            required
            value={createName}
            onChange={(e) => setCreateName(e.target.value)}
            placeholder="Full Name"
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
          />
          <input
            type="email"
            required
            value={createEmail}
            onChange={(e) => setCreateEmail(e.target.value)}
            placeholder="email@gmail.com"
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
          />
          <input
            type="password"
            minLength={6}
            value={createPassword}
            onChange={(e) => setCreatePassword(e.target.value)}
            placeholder="Password (optional)"
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
          />
          {isOwner ? (
            <select
              value={createRole}
              onChange={(e) =>
                setCreateRole(e.target.value as "admin" | "employee")
              }
              className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
            >
              <option value="employee">Employee</option>
              <option value="admin">Administrator</option>
            </select>
          ) : (
            <div className="flex items-center rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-500">
              Employee
            </div>
          )}
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
          >
            {busy ? "Creating..." : "Create Account"}
          </button>
        </div>
      </form>

      {/* 3. Active & Reviewed Accounts */}
      <div className="space-y-3">
        <h2 className="text-sm font-semibold text-gray-900">
          Accounts ({reviewedProfiles.length})
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 text-xs font-medium text-gray-500">
              <tr>
                <th className="py-2.5 pr-4">User</th>
                <th className="py-2.5 pr-4">Role</th>
                <th className="py-2.5 pr-4">Status</th>
                <th className="py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {fetching ? (
                <TableSkeleton cols={4} rows={3} />
              ) : reviewedProfiles.length === 0 ? (
                <tr>
                  <td
                    colSpan={4}
                    className="py-6 text-center text-xs text-gray-400"
                  >
                    No accounts yet.
                  </td>
                </tr>
              ) : (
                reviewedProfiles.map((user) => (
                  <tr key={user.id}>
                    <td className="py-3 pr-4">
                      <p className="font-medium text-gray-900">
                        {user.full_name}
                      </p>
                      <p className="text-xs text-gray-500">{user.email}</p>
                    </td>
                    <td className="py-3 pr-4 text-xs font-medium capitalize text-green-700">
                      {user.role}
                    </td>
                    <td className="py-3 pr-4 text-xs text-gray-600">
                      {user.approval_status === "rejected"
                        ? "Declined"
                        : user.is_active
                        ? "Active"
                        : "Deactivated"}
                    </td>
                    <td className="py-3 text-right text-xs">
                      {user.role === "owner" ? (
                        <span className="text-gray-400">Owner</span>
                      ) : user.approval_status === "rejected" ? (
                        <button
                          type="button"
                          onClick={() =>
                            void handleReview(user, "approve", "employee")
                          }
                          className="font-medium text-green-700 hover:underline"
                        >
                          Approve
                        </button>
                      ) : !user.is_active ? (
                        isOwner ? (
                          <button
                            type="button"
                            onClick={() => setReactivateTarget(user)}
                            className="font-medium text-green-700 hover:underline"
                          >
                            Reactivate
                          </button>
                        ) : (
                          <span className="text-gray-400">Removed</span>
                        )
                      ) : isOwner ? (
                        <div className="inline-flex items-center gap-3">
                          {user.role === "employee" ? (
                            <button
                              type="button"
                              onClick={() =>
                                void handleRoleToggle(user, "admin")
                              }
                              className="font-medium text-green-700 hover:underline"
                            >
                              Make Admin
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                void handleRoleToggle(user, "employee")
                              }
                              className="font-medium text-gray-600 hover:underline"
                            >
                              Remove Admin
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setDeactivateTarget(user)}
                            className="font-medium text-red-600 hover:underline"
                          >
                            Remove
                          </button>
                        </div>
                      ) : (
                        <span className="text-gray-400">—</span>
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
        <div className="space-y-2 border-t border-gray-200 pt-6">
          <h2 className="text-sm font-semibold text-gray-900">
            Pre-Authorized (Awaiting First Sign-In)
          </h2>
          <ul className="divide-y divide-gray-100 text-sm">
            {invites
              .filter((i) => !i.accepted_at)
              .map((inv) => (
                <li
                  key={inv.id}
                  className="flex items-center justify-between py-2.5"
                >
                  <div>
                    <p className="font-medium text-gray-900">
                      {inv.full_name}{" "}
                      <span className="text-xs capitalize text-green-700">
                        ({inv.role})
                      </span>
                    </p>
                    <p className="text-xs text-gray-500">{inv.email}</p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await deleteAccountInvite(inv.id);
                      await loadAll();
                    }}
                    className="p-1.5 text-gray-400 hover:text-red-600"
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
        <div className="space-y-2 border-t border-gray-200 pt-6">
          <h2 className="text-sm font-semibold text-gray-900">
            Security Activity Log
          </h2>
          {auditLogs.length === 0 ? (
            <p className="text-xs text-gray-400">No activity recorded yet.</p>
          ) : (
            <ul className="divide-y divide-gray-100 text-xs">
              {auditLogs.map((entry) => (
                <li
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                >
                  <div className="text-gray-700">
                    <span className="font-medium text-gray-900">
                      {entry.action}
                    </span>{" "}
                    · {entry.target_label}{" "}
                    <span className="text-gray-400">
                      ({entry.actor_email || "system"})
                    </span>
                  </div>
                  <span className="text-gray-400">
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
    </div>
  );
}
