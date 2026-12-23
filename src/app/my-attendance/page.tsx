"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { PageLoader } from "@/components/PageLoader";
import { ListSkeleton } from "@/components/Skeleton";
import { useAuth } from "@/context/AuthContext";
import {
  listEmployeeLateRecords,
  listMyLeaves,
  listNotifications,
  markNotificationRead,
} from "@/lib/attendanceService";
import { sendTestPushToThisDevice } from "@/lib/pushService";
import { getSupabaseClient } from "@/lib/supabase";
import type {
  AttendanceLeave,
  AttendanceLog,
  Employee,
  EmployeeLateRecord,
  ExceptionAttendanceLog,
  NotificationLog,
} from "@/types/attendance";

function fmtTime(iso?: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function MyAttendancePage() {
  const router = useRouter();
  const { loading, profile } = useAuth();
  const [employee, setEmployee] = useState<Employee | null>(null);
  const [lateRecord, setLateRecord] = useState<EmployeeLateRecord | null>(null);
  const [notifications, setNotifications] = useState<NotificationLog[]>([]);
  const [normalLogs, setNormalLogs] = useState<AttendanceLog[]>([]);
  const [exceptionLogs, setExceptionLogs] = useState<ExceptionAttendanceLog[]>(
    []
  );
  const [leaves, setLeaves] = useState<AttendanceLeave[]>([]);
  const [fetching, setFetching] = useState(true);
  const [pushFeedback, setPushFeedback] = useState<string | null>(null);

  const loadPersonalData = useCallback(async () => {
    if (!profile) return;
    setFetching(true);
    try {
      const supabase = getSupabaseClient();
      if (!supabase) return;

      let empId = profile.employee_id ?? null;

      if (!empId) {
        const { data: byEmail } = await supabase
          .from("employees")
          .select("id")
          .ilike("email", profile.email)
          .eq("is_active", true)
          .maybeSingle();
        empId = (byEmail as { id?: string } | null)?.id ?? null;
      }

      if (!empId) {
        setEmployee(null);
        setLateRecord(null);
        setNormalLogs([]);
        setExceptionLogs([]);
        setLeaves([]);
        setNotifications([]);
        return;
      }

      const [records, alerts, myLeaves, nRes, eRes] = await Promise.all([
        listEmployeeLateRecords(empId),
        listNotifications(empId),
        listMyLeaves(empId),
        supabase
          .from("attendance_logs")
          .select("*")
          .eq("employee_id", empId)
          .order("attendance_date", { ascending: false })
          .limit(30),
        supabase
          .from("exception_attendance_logs")
          .select("*")
          .eq("employee_id", empId)
          .order("attendance_date", { ascending: false })
          .limit(30),
      ]);

      const rec = records[0] ?? null;
      setLateRecord(rec);
      setEmployee(rec?.employee ?? null);
      setNotifications(alerts);
      setLeaves(myLeaves);
      setNormalLogs((nRes.data ?? []) as AttendanceLog[]);
      setExceptionLogs((eRes.data ?? []) as ExceptionAttendanceLog[]);
    } finally {
      setFetching(false);
    }
  }, [profile]);

  useEffect(() => {
    if (loading) return;
    if (!profile) {
      router.replace("/login");
      return;
    }
    void loadPersonalData();
  }, [loadPersonalData, loading, profile, router]);

  if (loading || !profile) {
    return <PageLoader />;
  }

  return (
    <div className="animate-vf-in mx-auto max-w-2xl space-y-8">
      <div>
        <h1 className="text-xl font-bold text-gray-900">
          My Attendance
        </h1>
        <p className="text-sm text-gray-500">
          {employee
            ? `${employee.full_name} (${employee.employee_code})`
            : profile.full_name}
        </p>
      </div>

      {!fetching && !employee && (
        <p className="border-l-2 border-green-600 pl-3 text-xs text-gray-600">
          Your employee schedule is not linked yet. Ask an Admin to register you
          with {profile.email}.
        </p>
      )}

      {/* Personal Schedule & Late Track Record Summary */}
      {employee && lateRecord && (
        <div className="space-y-4 border-y border-gray-200 py-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <p className="text-xs text-gray-500">Shift</p>
              <p className="text-sm font-semibold text-gray-900">
                {employee.shift_start.slice(0, 5)} –{" "}
                {employee.shift_end.slice(0, 5)} ·{" "}
                {employee.working_days.join(", ")} (
                {employee.working_days.length} days/wk)
              </p>
            </div>
            <span className="text-xs font-medium text-green-700">
              {employee.late_alert_exempt
                ? "Flexible timing"
                : `${lateRecord.punctualityPct}% On-Time`}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-6 pt-2">
            <div>
              <p className="text-xs text-gray-500">Check-Ins</p>
              <p className="mt-0.5 text-2xl font-bold tabular-nums text-gray-900">
                {lateRecord.totalCheckIns}
              </p>
            </div>
            <div>
              <p className="text-xs text-gray-500">On Time</p>
              <p className="mt-0.5 text-2xl font-bold tabular-nums text-green-700">
                {lateRecord.onTimeCount}
              </p>
            </div>
            <div>
              <p className="text-xs text-gray-500">Late</p>
              <p
                className={`mt-0.5 text-2xl font-bold tabular-nums ${
                  lateRecord.lateCount > 0 ? "text-red-600" : "text-gray-900"
                }`}
              >
                {lateRecord.lateCount}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Employee's Own Late Notifications */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-gray-900">
            Late Alerts ({notifications.filter((n) => !n.is_read).length})
          </h2>
          <button
            type="button"
            onClick={async () => {
              setPushFeedback(null);
              try {
                const msg = await sendTestPushToThisDevice();
                setPushFeedback(msg);
              } catch (err) {
                setPushFeedback(
                  err instanceof Error ? err.message : "Test push failed."
                );
              }
            }}
            className="text-xs font-medium text-green-700 hover:underline"
          >
            Send test push
          </button>
        </div>

        {pushFeedback && (
          <p className="border-l-2 border-green-600 pl-3 text-xs text-green-800">
            {pushFeedback}
          </p>
        )}
        {fetching ? (
          <ListSkeleton rows={2} />
        ) : notifications.length === 0 ? (
          <p className="text-xs text-gray-400">
            {employee?.late_alert_exempt
              ? "No late alerts — flexible timing enabled."
              : "No late arrival notices — great punctuality!"}
          </p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {notifications.map((n) => (
              <li
                key={n.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5"
              >
                <div
                  className={`border-l-2 pl-3 ${
                    n.is_read ? "border-gray-200" : "border-green-600"
                  }`}
                >
                  <p
                    className={`text-sm ${
                      n.is_read ? "text-gray-600" : "font-medium text-gray-900"
                    }`}
                  >
                    {n.message}
                  </p>
                  <p className="text-xs text-gray-400">
                    {new Date(n.created_at).toLocaleString()}
                  </p>
                </div>
                {!n.is_read && (
                  <button
                    type="button"
                    onClick={async () => {
                      await markNotificationRead(n.id);
                      await loadPersonalData();
                    }}
                    className="text-xs font-medium text-green-700 hover:underline"
                  >
                    Mark read
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Hub Attendance History */}
      <div className="space-y-3 border-t border-gray-200 pt-6">
        <h2 className="text-sm font-semibold text-gray-900">
          Hub History
        </h2>
        {fetching ? (
          <ListSkeleton rows={3} />
        ) : normalLogs.length === 0 ? (
          <p className="text-xs text-gray-400">No hub check-ins yet.</p>
        ) : (
          <ul className="divide-y divide-gray-100 text-sm">
            {normalLogs.map((log) => (
              <li
                key={log.id}
                className="flex items-center justify-between py-3"
              >
                <div>
                  <p className="font-medium text-gray-900">
                    {log.attendance_date}
                  </p>
                  <p className="text-xs text-gray-500">
                    {log.location_label || log.hub_location || "VilFresh Hub"}
                  </p>
                </div>
                <div className="text-right text-xs">
                  <p className="text-gray-800">
                    {fmtTime(log.check_in_at)} – {fmtTime(log.check_out_at)}
                  </p>
                  <span
                    className={
                      log.status === "late"
                        ? "font-medium text-red-600"
                        : "font-medium text-green-700"
                    }
                  >
                    {log.status === "late"
                      ? `Late${log.late_minutes ? ` (+${log.late_minutes}m)` : ""}`
                      : "On Time"}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Remote Exceptions */}
      <div className="space-y-3 border-t border-gray-200 pt-6">
        <h2 className="text-sm font-semibold text-gray-900">
          Remote Check-Ins
        </h2>
        {fetching ? (
          <ListSkeleton rows={2} />
        ) : exceptionLogs.length === 0 ? (
          <p className="text-xs text-gray-400">No remote exceptions submitted.</p>
        ) : (
          <ul className="divide-y divide-gray-100 text-sm">
            {exceptionLogs.map((log) => (
              <li
                key={log.id}
                className="flex items-center justify-between py-3"
              >
                <div>
                  <p className="font-medium text-gray-900">
                    {log.attendance_date} · {log.reason || "Remote Check-In"}
                  </p>
                  <p className="text-xs text-gray-500">
                    {log.location_label || "GPS Recorded"}
                  </p>
                </div>
                <div className="text-right text-xs">
                  <p className="text-gray-800">
                    {fmtTime(log.check_in_at)} – {fmtTime(log.check_out_at)}
                  </p>
                  <span
                    className={`capitalize ${
                      log.approval_status === "approved"
                        ? "font-medium text-green-700"
                        : log.approval_status === "rejected"
                        ? "font-medium text-red-600"
                        : "text-gray-500"
                    }`}
                  >
                    {log.approval_status}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {leaves.length > 0 && (
        <div className="space-y-3 border-t border-gray-200 pt-6">
          <h2 className="text-sm font-semibold text-gray-900">
            Leaves &amp; Holidays
          </h2>
          <ul className="divide-y divide-gray-100 text-sm">
            {leaves.map((l) => (
              <li
                key={l.id}
                className="flex items-center justify-between py-2.5"
              >
                <div>
                  <p className="font-medium text-gray-900">
                    {l.leave_date}{" "}
                    <span className="text-xs font-medium capitalize text-green-700">
                      · {l.leave_type.replace("_", " ")}
                    </span>
                  </p>
                  {l.note && (
                    <p className="text-xs text-gray-500">{l.note}</p>
                  )}
                </div>
                <span className="text-xs text-gray-400">
                  {l.scope === "company" ? "Company" : "Personal"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
