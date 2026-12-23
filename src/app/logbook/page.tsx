"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Download, ExternalLink, Loader2, RefreshCw, X } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import {
  getWeekdayForIsoDate,
  listAttendanceLogs,
  listAttendanceRange,
  listEmployeeLateRecords,
  listExceptionLogs,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  updateExceptionApproval,
} from "@/lib/attendanceService";
import { recordAuditEntry } from "@/lib/authService";
import { buildGoogleMapsUrl } from "@/lib/locationService";
import { sendTestPushToThisDevice } from "@/lib/pushService";
import { getSupabaseClient } from "@/lib/supabase";
import type {
  AttendanceLog,
  EmployeeLateRecord,
  ExceptionAttendanceLog,
  NotificationLog,
} from "@/types/attendance";

function todayIsoDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
    2,
    "0"
  )}-${String(now.getDate()).padStart(2, "0")}`;
}

function firstOfMonthIsoDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
    2,
    "0"
  )}-01`;
}

function formatTime(iso?: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

type LogbookTab = "normal" | "absent" | "exceptions" | "track_record" | "alerts";

export default function LogbookPage() {
  const router = useRouter();
  const { loading: authLoading, profile, kioskSession } = useAuth();
  const [activeTab, setActiveTab] = useState<LogbookTab>("normal");
  const [selectedDate, setSelectedDate] = useState(todayIsoDate);
  const [search, setSearch] = useState("");
  const [logs, setLogs] = useState<AttendanceLog[]>([]);
  const [exceptionLogs, setExceptionLogs] = useState<ExceptionAttendanceLog[]>(
    []
  );
  const [lateRecords, setLateRecords] = useState<EmployeeLateRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pushFeedback, setPushFeedback] = useState<string | null>(null);

  // Monthly / Date-range payroll export
  const [showPayroll, setShowPayroll] = useState(false);
  const [payrollFrom, setPayrollFrom] = useState(firstOfMonthIsoDate);
  const [payrollTo, setPayrollTo] = useState(todayIsoDate);
  const [exportingPayroll, setExportingPayroll] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [fetchedLogs, fetchedExceptions, fetchedRecords, fetchedAlerts] =
        await Promise.all([
          listAttendanceLogs(selectedDate),
          listExceptionLogs(selectedDate),
          listEmployeeLateRecords(),
          listNotifications(),
        ]);
      setLogs(fetchedLogs);
      setExceptionLogs(fetchedExceptions);
      setLateRecords(fetchedRecords);
      setNotifications(fetchedAlerts);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load attendance logbook."
      );
    } finally {
      setLoading(false);
    }
  }, [selectedDate]);

  useEffect(() => {
    if (authLoading) return;
    if (kioskSession) {
      router.replace("/kiosk");
      return;
    }
    if (!profile) {
      router.replace("/login");
      return;
    }
    if (profile.role !== "owner" && profile.role !== "admin") {
      router.replace("/remote");
      return;
    }
    void loadData();
  }, [authLoading, kioskSession, loadData, profile, router]);

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) return;

    const channel = supabase
      .channel("vilfresh-logbook-realtime")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "attendance_logs" },
        () => void loadData()
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "exception_attendance_logs" },
        () => void loadData()
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "notification_logs" },
        () => void loadData()
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [loadData]);

  // Scheduled employees absent on selectedDate (neither normal nor remote check-in)
  const absentEmployees = useMemo(() => {
    const dayOfWeek = getWeekdayForIsoDate(selectedDate);
    const presentIds = new Set<string>([
      ...logs.map((l) => l.employee_id),
      ...exceptionLogs.map((l) => l.employee_id),
    ]);
    const q = search.trim().toLowerCase();

    return lateRecords
      .map((r) => r.employee)
      .filter((emp) => emp.working_days.includes(dayOfWeek))
      .filter((emp) => !presentIds.has(emp.id))
      .filter((emp) => {
        if (!q) return true;
        return (
          emp.full_name.toLowerCase().includes(q) ||
          emp.employee_code.toLowerCase().includes(q) ||
          emp.department.toLowerCase().includes(q)
        );
      });
  }, [exceptionLogs, lateRecords, logs, search, selectedDate]);

  const filteredNormalLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter((log) => {
      const name = log.employee?.full_name?.toLowerCase() ?? "";
      const code = log.employee?.employee_code?.toLowerCase() ?? "";
      const loc = (log.location_label ?? log.hub_location ?? "").toLowerCase();
      return name.includes(q) || code.includes(q) || loc.includes(q);
    });
  }, [logs, search]);

  const filteredExceptionLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return exceptionLogs;
    return exceptionLogs.filter((log) => {
      const name = log.employee?.full_name?.toLowerCase() ?? "";
      const code = log.employee?.employee_code?.toLowerCase() ?? "";
      const reason = (log.reason ?? "").toLowerCase();
      const loc = (log.location_label ?? "").toLowerCase();
      return (
        name.includes(q) ||
        code.includes(q) ||
        reason.includes(q) ||
        loc.includes(q)
      );
    });
  }, [exceptionLogs, search]);

  const filteredLateRecords = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return lateRecords;
    return lateRecords.filter((r) => {
      const name = r.employee.full_name.toLowerCase();
      const code = r.employee.employee_code.toLowerCase();
      const dept = r.employee.department.toLowerCase();
      return name.includes(q) || code.includes(q) || dept.includes(q);
    });
  }, [lateRecords, search]);

  const unreadAlertsCount = useMemo(
    () => notifications.filter((n) => !n.is_read).length,
    [notifications]
  );

  const stats = useMemo(
    () => ({
      total: lateRecords.length,
      present: logs.length,
      absent: absentEmployees.length,
      lateToday: logs.filter((l) => l.status === "late").length,
    }),
    [absentEmployees.length, lateRecords.length, logs]
  );

  const handleApproval = async (
    id: string,
    status: "approved" | "rejected"
  ) => {
    try {
      await updateExceptionApproval(id, status);
      await recordAuditEntry(
        status === "approved" ? "approve_exception" : "reject_exception",
        id,
        { status }
      );
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update approval status."
      );
    }
  };

  const handlePayrollExport = async () => {
    setExportingPayroll(true);
    setError(null);
    try {
      const rangeLogs = await listAttendanceRange(payrollFrom, payrollTo);
      const headers = [
        "Date",
        "Code",
        "Name",
        "Department",
        "Hub",
        "Location",
        "Check-In",
        "Check-Out",
        "Status",
        "Late Mins",
      ];
      const rows = rangeLogs.map((log) => [
        log.attendance_date,
        log.employee?.employee_code ?? "",
        log.employee?.full_name ?? "",
        log.employee?.department ?? "",
        log.hub_location ?? log.employee?.hub_location ?? "",
        log.location_label ?? "",
        formatTime(log.check_in_at),
        formatTime(log.check_out_at),
        log.status,
        log.late_minutes ?? 0,
      ]);
      downloadCsv(
        headers,
        rows,
        `vilfresh-payroll-${payrollFrom}-to-${payrollTo}.csv`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to export payroll CSV."
      );
    } finally {
      setExportingPayroll(false);
    }
  };

  const handleExportCsv = () => {
    if (activeTab === "normal") {
      const headers = [
        "Date",
        "Code",
        "Name",
        "Location",
        "Latitude",
        "Longitude",
        "Check-In",
        "Check-Out",
        "Status",
        "Late Mins",
      ];
      const rows = filteredNormalLogs.map((log) => [
        log.attendance_date,
        log.employee?.employee_code ?? "",
        log.employee?.full_name ?? "",
        log.location_label ?? log.hub_location ?? "",
        log.latitude ?? "",
        log.longitude ?? "",
        formatTime(log.check_in_at),
        formatTime(log.check_out_at),
        log.status,
        log.late_minutes ?? 0,
      ]);
      downloadCsv(headers, rows, `vilfresh-logbook-${selectedDate}.csv`);
    } else if (activeTab === "absent") {
      const headers = ["Date", "Code", "Name", "Department", "Hub", "Scheduled Shift"];
      const rows = absentEmployees.map((emp) => [
        selectedDate,
        emp.employee_code,
        emp.full_name,
        emp.department,
        emp.hub_location,
        `${emp.shift_start.slice(0, 5)} - ${emp.shift_end.slice(0, 5)}`,
      ]);
      downloadCsv(headers, rows, `vilfresh-absent-${selectedDate}.csv`);
    } else if (activeTab === "exceptions") {
      const headers = [
        "Date",
        "Code",
        "Name",
        "Exact Location",
        "Reason",
        "Check-In",
        "Check-Out",
        "Approval",
      ];
      const rows = filteredExceptionLogs.map((log) => [
        log.attendance_date,
        log.employee?.employee_code ?? "",
        log.employee?.full_name ?? "",
        log.location_label ?? "",
        log.reason ?? "",
        formatTime(log.check_in_at),
        formatTime(log.check_out_at),
        log.approval_status,
      ]);
      downloadCsv(headers, rows, `vilfresh-exceptions-${selectedDate}.csv`);
    } else {
      const headers = [
        "Code",
        "Name",
        "Check-In Time",
        "Check-Out Time",
        "Working Days",
        "Total Check-Ins",
        "On Time",
        "Times Late",
        "Punctuality %",
      ];
      const rows = filteredLateRecords.map((r) => [
        r.employee.employee_code,
        r.employee.full_name,
        r.employee.shift_start.slice(0, 5),
        r.employee.shift_end.slice(0, 5),
        r.employee.working_days.join(" "),
        r.totalCheckIns,
        r.onTimeCount,
        r.lateCount,
        `${r.punctualityPct}%`,
      ]);
      downloadCsv(headers, rows, `vilfresh-late-track-record.csv`);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-gray-900">Attendance Logbook</h1>
          <p className="text-sm text-gray-500">
            Daily check-ins, absent staff, remote exceptions, and payroll export.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>

          <button
            type="button"
            onClick={() => setShowPayroll((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-green-600/30 px-3 py-1.5 text-xs font-medium text-green-700 hover:bg-green-50"
          >
            <Download className="h-3.5 w-3.5" />
            Payroll Export
          </button>

          {activeTab !== "alerts" && (
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700"
            >
              <Download className="h-3.5 w-3.5" />
              Export Tab CSV
            </button>
          )}
        </div>
      </div>

      {/* Inline Monthly / Date-Range Payroll Exporter */}
      {showPayroll && (
        <div className="flex flex-wrap items-end gap-3 border-y border-gray-200 py-4 text-xs">
          <div>
            <label className="mb-1 block font-medium text-gray-600">
              From Date
            </label>
            <input
              type="date"
              value={payrollFrom}
              onChange={(e) => setPayrollFrom(e.target.value)}
              className="rounded-lg border border-gray-300 px-2.5 py-1.5 focus:border-green-600 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block font-medium text-gray-600">
              To Date
            </label>
            <input
              type="date"
              value={payrollTo}
              onChange={(e) => setPayrollTo(e.target.value)}
              className="rounded-lg border border-gray-300 px-2.5 py-1.5 focus:border-green-600 focus:outline-none"
            />
          </div>
          <button
            type="button"
            disabled={exportingPayroll}
            onClick={() => void handlePayrollExport()}
            className="rounded-lg bg-green-600 px-3.5 py-2 font-medium text-white hover:bg-green-700 disabled:opacity-50"
          >
            {exportingPayroll ? "Exporting..." : "Download Payroll CSV"}
          </button>
        </div>
      )}

      {/* Simple clean stat strip */}
      <div className="grid grid-cols-2 gap-6 border-y border-gray-200 py-4 sm:grid-cols-4">
        <div>
          <p className="text-xs text-gray-500">Registered Staff</p>
          <p className="mt-0.5 text-2xl font-bold text-gray-900">{stats.total}</p>
        </div>
        <div>
          <p className="text-xs text-gray-500">Present ({selectedDate})</p>
          <p className="mt-0.5 text-2xl font-bold text-green-700">
            {stats.present}
          </p>
        </div>
        <div>
          <p className="text-xs text-gray-500">Absent ({getWeekdayForIsoDate(selectedDate)})</p>
          <p
            className={`mt-0.5 text-2xl font-bold ${
              stats.absent > 0 ? "text-red-600" : "text-gray-900"
            }`}
          >
            {stats.absent}
          </p>
        </div>
        <div>
          <p className="text-xs text-gray-500">Late Today</p>
          <p className="mt-0.5 text-2xl font-bold text-gray-900">
            {stats.lateToday}
          </p>
        </div>
      </div>

      {/* Simple underline tabs + inline filters */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-gray-200">
        <div className="flex gap-5 overflow-x-auto text-sm font-medium">
          {(
            [
              ["normal", `Present (${logs.length})`],
              ["absent", `Absent (${absentEmployees.length})`],
              ["exceptions", `Exceptions (${exceptionLogs.length})`],
              ["track_record", `Track Record (${lateRecords.length})`],
              [
                "alerts",
                unreadAlertsCount > 0
                  ? `Late Alerts (${unreadAlertsCount})`
                  : "Late Alerts",
              ],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setActiveTab(key)}
              className={`-mb-px shrink-0 whitespace-nowrap border-b-2 pb-2.5 transition ${
                activeTab === key
                  ? "border-green-600 text-green-700"
                  : "border-transparent text-gray-500 hover:text-gray-900"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {activeTab !== "alerts" && (
          <div className="flex flex-wrap items-center gap-2 pb-2">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, code..."
              className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs focus:border-green-600 focus:outline-none"
            />
            {(activeTab === "normal" ||
              activeTab === "absent" ||
              activeTab === "exceptions") && (
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs focus:border-green-600 focus:outline-none"
              />
            )}
          </div>
        )}
      </div>

      {error && (
        <p className="border-l-2 border-red-600 pl-3 text-xs text-red-700">
          {error}
        </p>
      )}

      {/* Tab Content */}
      <div className="overflow-x-auto">
        {activeTab === "normal" && (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 text-xs font-medium text-gray-500">
              <tr>
                <th className="py-2.5 pr-4">Employee</th>
                <th className="py-2.5 pr-4">Location</th>
                <th className="py-2.5 pr-4">Check-In</th>
                <th className="py-2.5 pr-4">Check-Out</th>
                <th className="py-2.5 pr-4">Status</th>
                <th className="py-2.5">Match</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-gray-400">
                    <Loader2 className="mx-auto h-4 w-4 animate-spin" />
                  </td>
                </tr>
              ) : filteredNormalLogs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-sm text-gray-400">
                    No attendance records for {selectedDate}.
                  </td>
                </tr>
              ) : (
                filteredNormalLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="py-3 pr-4">
                      <p className="font-medium text-gray-900">
                        {log.employee?.full_name ?? "Unknown"}
                      </p>
                      <p className="text-xs text-gray-500">
                        {log.employee?.employee_code ?? log.employee_id.slice(0, 8)}
                      </p>
                    </td>
                    <td className="py-3 pr-4 text-xs">
                      <p className="text-gray-700">
                        {log.location_label || log.hub_location || "—"}
                      </p>
                      {log.latitude != null && log.longitude != null && (
                        <a
                          href={buildGoogleMapsUrl(log.latitude, log.longitude)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-green-700 hover:underline"
                        >
                          Map <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </td>
                    <td className="py-3 pr-4 text-gray-900">
                      {formatTime(log.check_in_at)}
                    </td>
                    <td className="py-3 pr-4 text-gray-600">
                      {formatTime(log.check_out_at)}
                    </td>
                    <td className="py-3 pr-4 text-xs capitalize">
                      {log.status === "late" ? (
                        <span className="font-medium text-red-600">
                          Late
                          {log.late_minutes ? ` (+${log.late_minutes}m)` : ""}
                        </span>
                      ) : (
                        <span className="font-medium text-green-700">
                          On Time
                        </span>
                      )}
                    </td>
                    <td className="py-3 text-xs text-gray-500">
                      {log.confidence_score
                        ? `${Math.round(log.confidence_score * 100)}%`
                        : "Manual"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {activeTab === "absent" && (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 text-xs font-medium text-gray-500">
              <tr>
                <th className="py-2.5 pr-4">Employee</th>
                <th className="py-2.5 pr-4">Department / Hub</th>
                <th className="py-2.5 pr-4">Scheduled Shift</th>
                <th className="py-2.5">Contact</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {absentEmployees.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-10 text-center text-sm text-gray-400">
                    All scheduled employees for {getWeekdayForIsoDate(selectedDate)} ({selectedDate}) have checked in.
                  </td>
                </tr>
              ) : (
                absentEmployees.map((emp) => (
                  <tr key={emp.id}>
                    <td className="py-3 pr-4">
                      <p className="font-medium text-gray-900">
                        {emp.full_name}
                      </p>
                      <p className="text-xs text-gray-500">
                        {emp.employee_code}
                      </p>
                    </td>
                    <td className="py-3 pr-4 text-xs text-gray-700">
                      <p>{emp.department}</p>
                      <p className="text-gray-400">{emp.hub_location}</p>
                    </td>
                    <td className="py-3 pr-4 text-xs text-gray-700">
                      {emp.shift_start.slice(0, 5)} – {emp.shift_end.slice(0, 5)}
                    </td>
                    <td className="py-3 text-xs text-gray-500">
                      {emp.phone || emp.email || "—"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {activeTab === "exceptions" && (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 text-xs font-medium text-gray-500">
              <tr>
                <th className="py-2.5 pr-4">Employee</th>
                <th className="py-2.5 pr-4">GPS Location</th>
                <th className="py-2.5 pr-4">Reason</th>
                <th className="py-2.5 pr-4">In / Out</th>
                <th className="py-2.5">Approval</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-gray-400">
                    <Loader2 className="mx-auto h-4 w-4 animate-spin" />
                  </td>
                </tr>
              ) : filteredExceptionLogs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-sm text-gray-400">
                    No remote exceptions for {selectedDate}.
                  </td>
                </tr>
              ) : (
                filteredExceptionLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="py-3 pr-4">
                      <p className="font-medium text-gray-900">
                        {log.employee?.full_name ?? "Unknown"}
                      </p>
                      <p className="text-xs text-gray-500">
                        {log.employee?.employee_code ?? log.employee_id.slice(0, 8)}
                      </p>
                    </td>
                    <td className="py-3 pr-4 text-xs">
                      <p className="text-gray-700">
                        {log.location_label || "GPS Recorded"}
                      </p>
                      {log.latitude != null && log.longitude != null && (
                        <a
                          href={buildGoogleMapsUrl(log.latitude, log.longitude)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-green-700 hover:underline"
                        >
                          View Map <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </td>
                    <td className="max-w-[200px] py-3 pr-4 text-xs text-gray-600">
                      {log.reason || "Remote Check-In"}
                    </td>
                    <td className="py-3 pr-4 text-xs text-gray-700">
                      {formatTime(log.check_in_at)} /{" "}
                      {formatTime(log.check_out_at)}
                    </td>
                    <td className="py-3">
                      <div className="flex items-center gap-2 text-xs">
                        <span
                          className={`capitalize ${
                            log.approval_status === "approved"
                              ? "font-medium text-green-700"
                              : log.approval_status === "rejected"
                              ? "font-medium text-red-600"
                              : "text-gray-600"
                          }`}
                        >
                          {log.approval_status}
                        </span>
                        {log.approval_status === "pending" && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                void handleApproval(log.id, "approved")
                              }
                              className="rounded bg-green-600 p-1 text-white hover:bg-green-700"
                              title="Approve"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void handleApproval(log.id, "rejected")
                              }
                              className="rounded border border-gray-300 p-1 text-gray-600 hover:text-red-600"
                              title="Reject"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {activeTab === "track_record" && (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 text-xs font-medium text-gray-500">
              <tr>
                <th className="py-2.5 pr-4">Employee</th>
                <th className="py-2.5 pr-4">Schedule &amp; Working Days</th>
                <th className="py-2.5 pr-4">Total Days</th>
                <th className="py-2.5 pr-4">On Time</th>
                <th className="py-2.5 pr-4">Times Late</th>
                <th className="py-2.5 text-right">Punctuality</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filteredLateRecords.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-sm text-gray-400">
                    No employees found.
                  </td>
                </tr>
              ) : (
                filteredLateRecords.map((rec) => (
                  <tr key={rec.employee.id}>
                    <td className="py-3 pr-4">
                      <p className="font-medium text-gray-900">
                        {rec.employee.full_name}
                      </p>
                      <p className="text-xs text-gray-500">
                        {rec.employee.employee_code} · {rec.employee.department}
                      </p>
                    </td>
                    <td className="py-3 pr-4 text-xs">
                      <p className="font-medium text-gray-800">
                        {rec.employee.shift_start.slice(0, 5)} –{" "}
                        {rec.employee.shift_end.slice(0, 5)}
                      </p>
                      <p className="text-gray-500">
                        {rec.employee.working_days.join(", ")} (
                        {rec.employee.working_days.length}d/wk){" "}
                        <Link
                          href="/employees"
                          className="text-green-700 hover:underline"
                        >
                          Edit
                        </Link>
                      </p>
                    </td>
                    <td className="py-3 pr-4 text-gray-800">
                      {rec.totalCheckIns}
                    </td>
                    <td className="py-3 pr-4 text-green-700">
                      {rec.onTimeCount}
                    </td>
                    <td className="py-3 pr-4">
                      <span
                        className={
                          rec.lateCount > 0
                            ? "font-semibold text-red-600"
                            : "text-gray-600"
                        }
                      >
                        {rec.lateCount}
                      </span>
                    </td>
                    <td className="py-3 text-right text-xs font-medium text-gray-800">
                      {rec.punctualityPct}%
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {activeTab === "alerts" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-gray-500">
                Automatic phone &amp; desktop push notifications sent when an
                employee checks in late or submits a remote exception.
              </p>
              <div className="flex items-center gap-3">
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
                {unreadAlertsCount > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      await markAllNotificationsRead();
                      await loadData();
                    }}
                    className="text-xs font-medium text-gray-600 hover:text-gray-900"
                  >
                    Mark all read
                  </button>
                )}
              </div>
            </div>

            {pushFeedback && (
              <p className="border-l-2 border-green-600 pl-3 text-xs text-green-800">
                {pushFeedback}
              </p>
            )}

            {notifications.length === 0 ? (
              <p className="py-10 text-center text-sm text-gray-400">
                No late arrival notifications yet.
              </p>
            ) : (
              <ul className="divide-y divide-gray-100">
                {notifications.map((n) => (
                  <li
                    key={n.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div
                      className={`border-l-2 pl-3 ${
                        n.is_read ? "border-gray-200" : "border-green-600"
                      }`}
                    >
                      <p
                        className={`text-sm ${
                          n.is_read
                            ? "text-gray-600"
                            : "font-medium text-gray-900"
                        }`}
                      >
                        {n.message}
                      </p>
                      <p className="mt-0.5 text-xs text-gray-400">
                        {new Date(n.created_at).toLocaleString()} ·{" "}
                        {n.recipient}
                      </p>
                    </div>
                    {!n.is_read && (
                      <button
                        type="button"
                        onClick={async () => {
                          await markNotificationRead(n.id);
                          await loadData();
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
        )}
      </div>
    </div>
  );
}

function downloadCsv(
  headers: string[],
  rows: (string | number)[][],
  filename: string
) {
  const csv = [headers, ...rows]
    .map((row) =>
      row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(",")
    )
    .join("\n");

  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
