"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { EmployeeAvatar } from "@/components/EmployeeAvatar";
import { PageLoader } from "@/components/PageLoader";
import { ListSkeleton } from "@/components/Skeleton";
import { useAuth } from "@/context/AuthContext";
import {
  listEmployeeLateRecords,
  listMyLeaves,
  listNotifications,
  markNotificationRead,
} from "@/lib/attendanceService";
import { resolveSingleAvatarUrl } from "@/lib/avatarService";
import { sendTestPushToThisDevice } from "@/lib/pushService";
import { getSupabaseClient } from "@/lib/supabase";
import { formatIstTime } from "@/lib/timeUtils";
import type {
  AttendanceLeave,
  AttendanceLog,
  Employee,
  EmployeeLateRecord,
  ExceptionAttendanceLog,
  NotificationLog,
} from "@/types/attendance";

function fmtTime(iso?: string | null) {
  return formatIstTime(iso);
}

function fmtIstDateTime(iso: string) {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(dt);
}

export default function MyAttendancePage() {
  const router = useRouter();
  const { loading, profile } = useAuth();
  const [employee, setEmployee] = useState<Employee | null>(null);
  const [lateRecord, setLateRecord] = useState<EmployeeLateRecord | null>(null);
  const [notifications, setNotifications] = useState<NotificationLog[]>([]);
  const [normalLogs, setNormalLogs] = useState<AttendanceLog[]>([]);
  const [normalLimit, setNormalLimit] = useState(30);
  const [hasMoreNormal, setHasMoreNormal] = useState(false);
  const [exceptionLogs, setExceptionLogs] = useState<ExceptionAttendanceLog[]>(
    []
  );
  const [exceptionLimit, setExceptionLimit] = useState(30);
  const [hasMoreExceptions, setHasMoreExceptions] = useState(false);
  const [leaves, setLeaves] = useState<AttendanceLeave[]>([]);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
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
          .limit(normalLimit + 1),
        supabase
          .from("exception_attendance_logs")
          .select("*")
          .eq("employee_id", empId)
          .order("attendance_date", { ascending: false })
          .limit(exceptionLimit + 1),
      ]);

      const rec = records[0] ?? null;
      setLateRecord(rec);
      setEmployee(rec?.employee ?? null);
      if (rec?.employee.photo_url) {
        void resolveSingleAvatarUrl(rec.employee.photo_url).then((url) =>
          setAvatarUrl(url)
        );
      } else {
        setAvatarUrl(null);
      }
      setNotifications(alerts);
      setLeaves(myLeaves);
      const rawNormal = (nRes.data ?? []) as AttendanceLog[];
      setHasMoreNormal(rawNormal.length > normalLimit);
      setNormalLogs(rawNormal.slice(0, normalLimit));

      const rawExceptions = (eRes.data ?? []) as ExceptionAttendanceLog[];
      setHasMoreExceptions(rawExceptions.length > exceptionLimit);
      setExceptionLogs(rawExceptions.slice(0, exceptionLimit));
    } finally {
      setFetching(false);
    }
  }, [exceptionLimit, normalLimit, profile]);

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
    <div className="animate-vf-in mx-auto max-w-2xl space-y-6">
      <div className="flex items-center gap-4">
        {employee && (
          <EmployeeAvatar
            name={employee.full_name}
            src={avatarUrl}
            size="lg"
            ring={Boolean(avatarUrl)}
          />
        )}
        <div>
          <p className="vf-eyebrow">Personal History</p>
          <h1 className="font-display mt-1 text-3xl font-medium tracking-tight text-ink">
            My Attendance
          </h1>
          <p className="mt-0.5 text-sm text-ink-muted">
            {employee
              ? `${employee.full_name} (${employee.employee_code})`
              : profile.full_name}
          </p>
        </div>
      </div>

      {!fetching && !employee && (
        <p className="rounded-xl border border-moss/25 bg-white px-4 py-3 text-xs text-ink-soft shadow-sm">
          {profile.role === "owner" || profile.role === "admin"
            ? `Your account (${profile.email}) is not linked to an employee profile yet. Add yourself under Registration if you also want personal attendance tracking.`
            : `Your account is not linked to a staff profile yet. Please ask your supervisor or hub admin to link ${profile.email}.`}
        </p>
      )}

      {/* Personal Schedule & Late Track Record Summary */}
      {employee && lateRecord && (
        <div className="vf-card space-y-4 p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <p className="text-xs text-ink-muted">Shift</p>
              <p className="text-sm font-semibold text-ink">
                {employee.shift_start.slice(0, 5)} –{" "}
                {employee.shift_end.slice(0, 5)} ·{" "}
                {employee.working_days.join(", ")} (
                {employee.working_days.length} days/wk)
              </p>
            </div>
            <span className="rounded-full bg-forest/10 px-2.5 py-0.5 text-xs font-semibold text-forest">
              {employee.late_alert_exempt
                ? "Flexible timing"
                : `${lateRecord.punctualityPct}% On-Time`}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-6 pt-2">
            <div>
              <p className="text-xs text-ink-muted">Check-Ins</p>
              <p className="mt-0.5 text-2xl font-bold tabular-nums text-ink">
                {lateRecord.totalCheckIns}
              </p>
            </div>
            <div>
              <p className="text-xs text-ink-muted">On Time</p>
              <p className="mt-0.5 text-2xl font-bold tabular-nums text-forest">
                {lateRecord.onTimeCount}
              </p>
            </div>
            <div>
              <p className="text-xs text-ink-muted">Late</p>
              <p
                className={`mt-0.5 text-2xl font-bold tabular-nums ${
                  lateRecord.lateCount > 0 ? "text-danger" : "text-ink"
                }`}
              >
                {lateRecord.lateCount}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Employee's Own Late Notifications */}
      <div className="vf-card space-y-3 p-6">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-xl font-medium text-ink">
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
            className="text-xs font-semibold text-moss hover:underline"
          >
            Test phone alerts
          </button>
        </div>

        {pushFeedback && (
          <p className="border-l-2 border-moss pl-3 text-xs font-medium text-forest">
            {pushFeedback}
          </p>
        )}
        {fetching ? (
          <ListSkeleton rows={2} />
        ) : notifications.length === 0 ? (
          <p className="text-xs text-ink-muted">
            {employee?.late_alert_exempt
              ? "No late alerts — flexible timing enabled."
              : "No late arrival notices — great punctuality!"}
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {notifications.map((n) => (
              <li
                key={n.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5"
              >
                <div
                  className={`border-l-2 pl-3 ${
                    n.is_read ? "border-line" : "border-moss"
                  }`}
                >
                  <p
                    className={`text-sm ${
                      n.is_read ? "text-ink-soft" : "font-medium text-ink"
                    }`}
                  >
                    {n.message}
                  </p>
                  <p className="text-xs text-ink-muted">
                    {fmtIstDateTime(n.created_at)}
                  </p>
                </div>
                {!n.is_read && (
                  <button
                    type="button"
                    onClick={async () => {
                      await markNotificationRead(n.id);
                      await loadPersonalData();
                    }}
                    className="text-xs font-semibold text-moss hover:underline"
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
      <div className="vf-card space-y-3 p-6">
        <h2 className="font-display text-xl font-medium text-ink">
          Hub History
        </h2>
        {fetching ? (
          <ListSkeleton rows={3} />
        ) : normalLogs.length === 0 ? (
          <p className="text-xs text-ink-muted">No hub check-ins yet.</p>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {normalLogs.map((log) => (
              <li
                key={log.id}
                className="flex items-center justify-between py-3"
              >
                <div>
                  <p className="font-semibold text-ink">
                    {log.attendance_date}
                  </p>
                  <p className="text-xs text-ink-muted">
                    {log.location_label || log.hub_location || "VilFresh Hub"}
                  </p>
                </div>
                <div className="text-right text-xs">
                  <p className="text-ink-soft">
                    {fmtTime(log.check_in_at)} – {fmtTime(log.check_out_at)}
                  </p>
                  <span
                    className={
                      log.status === "late"
                        ? "font-semibold text-danger"
                        : log.status === "half_day"
                        ? "font-semibold text-[#8a6518]"
                        : "font-semibold text-forest"
                    }
                  >
                    {log.status === "late"
                      ? `Late${log.late_minutes ? ` (+${log.late_minutes}m)` : ""}`
                      : log.status === "half_day"
                      ? "Half Day"
                      : "On Time"}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
        {!fetching && hasMoreNormal && (
          <button
            type="button"
            onClick={() => setNormalLimit((prev) => prev + 30)}
            className="vf-btn-ghost w-full text-xs"
          >
            Load more hub history
          </button>
        )}
      </div>

      {/* Remote Exceptions */}
      <div className="vf-card space-y-3 p-6">
        <h2 className="font-display text-xl font-medium text-ink">
          Remote Check-Ins
        </h2>
        {fetching ? (
          <ListSkeleton rows={2} />
        ) : exceptionLogs.length === 0 ? (
          <p className="text-xs text-ink-muted">No remote exceptions submitted.</p>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {exceptionLogs.map((log) => (
              <li
                key={log.id}
                className="flex items-center justify-between py-3"
              >
                <div>
                  <p className="font-semibold text-ink">
                    {log.attendance_date} · {log.reason || "Remote Check-In"}
                  </p>
                  <p className="text-xs text-ink-muted">
                    {log.location_label || "GPS Recorded"}
                  </p>
                </div>
                <div className="text-right text-xs">
                  <p className="text-ink-soft">
                    {fmtTime(log.check_in_at)} – {fmtTime(log.check_out_at)}
                  </p>
                  <span
                    className={
                      log.status === "late"
                        ? "font-semibold text-danger"
                        : log.status === "half_day"
                        ? "font-semibold text-[#8a6518]"
                        : "font-semibold text-forest"
                    }
                  >
                    {log.status === "late"
                      ? `Late${log.late_minutes ? ` (+${log.late_minutes}m)` : ""}`
                      : log.status === "half_day"
                      ? "Half Day"
                      : "On Time"}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
        {!fetching && hasMoreExceptions && (
          <button
            type="button"
            onClick={() => setExceptionLimit((prev) => prev + 30)}
            className="vf-btn-ghost w-full text-xs"
          >
            Load more remote check-ins
          </button>
        )}
      </div>

      {leaves.length > 0 && (
        <div className="vf-card space-y-3 p-6">
          <h2 className="font-display text-xl font-medium text-ink">
            Leaves &amp; Holidays
          </h2>
          <ul className="divide-y divide-line text-sm">
            {leaves.map((l) => (
              <li
                key={l.id}
                className="flex items-center justify-between py-2.5"
              >
                <div>
                  <p className="font-semibold text-ink">
                    {l.leave_date}{" "}
                    <span className="text-xs font-medium capitalize text-moss">
                      · {l.leave_type.replace("_", " ")}
                    </span>
                  </p>
                  {l.note && (
                    <p className="text-xs text-ink-muted">{l.note}</p>
                  )}
                </div>
                <span className="text-xs text-ink-muted">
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
