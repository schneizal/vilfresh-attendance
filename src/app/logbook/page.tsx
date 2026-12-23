"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Check,
  Download,
  ExternalLink,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { TableSkeleton } from "@/components/Skeleton";
import { useAuth } from "@/context/AuthContext";
import {
  buildPayrollExportData,
  createLeaveOrHoliday,
  deleteLeaveOrHoliday,
  getWeekdayForIsoDate,
  listAttendanceLogs,
  listEmployeeLateRecords,
  listExceptionLogs,
  listLeavesForDate,
  listNotifications,
  manualUpsertAttendanceLog,
  markAllNotificationsRead,
  markNotificationRead,
  updateExceptionApproval,
} from "@/lib/attendanceService";
import { recordAuditEntry } from "@/lib/authService";
import { buildGoogleMapsUrl } from "@/lib/locationService";
import { sendTestPushToThisDevice } from "@/lib/pushService";
import { getSupabaseClient } from "@/lib/supabase";
import type {
  AttendanceLeave,
  AttendanceLog,
  EmployeeLateRecord,
  ExceptionAttendanceLog,
  LeaveType,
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

function toInputTimeHHMM(iso?: string | null): string {
  if (!iso) return "";
  const dt = new Date(iso);
  const h = String(dt.getHours()).padStart(2, "0");
  const m = String(dt.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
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
  const [leaves, setLeaves] = useState<AttendanceLeave[]>([]);
  const [lateRecords, setLateRecords] = useState<EmployeeLateRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [pushFeedback, setPushFeedback] = useState<string | null>(null);

  // Manual Entry / Edit Attendance modal
  const [manualOpen, setManualOpen] = useState(false);
  const [manualLogId, setManualLogId] = useState<string | undefined>(undefined);
  const [manualEmpId, setManualEmpId] = useState("");
  const [manualDate, setManualDate] = useState(todayIsoDate);
  const [manualIn, setManualIn] = useState("06:00");
  const [manualOut, setManualOut] = useState("");
  const [manualNotes, setManualNotes] = useState("");
  const [savingManual, setSavingManual] = useState(false);

  // Leave & Holiday inline controls
  const [holidayNote, setHolidayNote] = useState("");
  const [showHolidayForm, setShowHolidayForm] = useState(false);
  const [leaveEmpId, setLeaveEmpId] = useState<string | null>(null);
  const [leaveType, setLeaveType] = useState<LeaveType>("paid_leave");
  const [leaveNote, setLeaveNote] = useState("");
  const [savingLeave, setSavingLeave] = useState(false);

  // Monthly / Date-range payroll export
  const [showPayroll, setShowPayroll] = useState(false);
  const [payrollFrom, setPayrollFrom] = useState(firstOfMonthIsoDate);
  const [payrollTo, setPayrollTo] = useState(todayIsoDate);
  const [exportingPayroll, setExportingPayroll] = useState<
    "summary" | "detailed" | null
  >(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [
        fetchedLogs,
        fetchedExceptions,
        fetchedLeaves,
        fetchedRecords,
        fetchedAlerts,
      ] = await Promise.all([
        listAttendanceLogs(selectedDate),
        listExceptionLogs(selectedDate),
        listLeavesForDate(selectedDate),
        listEmployeeLateRecords(),
        listNotifications(),
      ]);
      setLogs(fetchedLogs);
      setExceptionLogs(fetchedExceptions);
      setLeaves(fetchedLeaves);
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
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "attendance_leaves" },
        () => void loadData()
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [loadData]);

  const companyHoliday = useMemo(
    () => leaves.find((l) => l.scope === "company") ?? null,
    [leaves]
  );

  // Scheduled employees absent on selectedDate (neither normal, remote, leave, nor holiday)
  const absentEmployees = useMemo(() => {
    if (companyHoliday) return [];
    const dayOfWeek = getWeekdayForIsoDate(selectedDate);
    const presentOrLeaveIds = new Set<string>([
      ...logs.map((l) => l.employee_id),
      ...exceptionLogs.map((l) => l.employee_id),
      ...leaves
        .filter((l) => l.scope === "employee" && l.employee_id)
        .map((l) => l.employee_id as string),
    ]);
    const q = search.trim().toLowerCase();

    return lateRecords
      .map((r) => r.employee)
      .filter((emp) => emp.working_days.includes(dayOfWeek))
      .filter((emp) => !presentOrLeaveIds.has(emp.id))
      .filter((emp) => {
        if (!q) return true;
        return (
          emp.full_name.toLowerCase().includes(q) ||
          emp.employee_code.toLowerCase().includes(q) ||
          emp.department.toLowerCase().includes(q)
        );
      });
  }, [companyHoliday, exceptionLogs, lateRecords, leaves, logs, search, selectedDate]);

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

  const openNewManualEntry = () => {
    setManualLogId(undefined);
    setManualEmpId(lateRecords[0]?.employee.id ?? "");
    setManualDate(selectedDate);
    setManualIn("06:00");
    setManualOut("");
    setManualNotes("");
    setError(null);
    setInfoMsg(null);
    setManualOpen(true);
  };

  const openEditManualEntry = (log: AttendanceLog) => {
    setManualLogId(log.id);
    setManualEmpId(log.employee_id);
    setManualDate(log.attendance_date);
    setManualIn(toInputTimeHHMM(log.check_in_at));
    setManualOut(toInputTimeHHMM(log.check_out_at));
    setManualNotes(log.notes ?? "");
    setError(null);
    setInfoMsg(null);
    setManualOpen(true);
  };

  const handleSaveManualEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const emp = lateRecords.find((r) => r.employee.id === manualEmpId)?.employee;
    if (!emp) {
      setError("Select an employee first.");
      return;
    }
    setSavingManual(true);
    setError(null);
    setInfoMsg(null);
    try {
      await manualUpsertAttendanceLog({
        logId: manualLogId,
        employee: emp,
        attendance_date: manualDate,
        check_in_time: manualIn,
        check_out_time: manualOut || null,
        notes: manualNotes,
      });
      setManualOpen(false);
      setInfoMsg(
        manualLogId
          ? `Updated attendance entry for ${emp.full_name}.`
          : `Saved manual attendance for ${emp.full_name}.`
      );
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to save attendance entry."
      );
    } finally {
      setSavingManual(false);
    }
  };

  const handleMarkCompanyHoliday = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingLeave(true);
    setError(null);
    try {
      await createLeaveOrHoliday({
        leave_date: selectedDate,
        scope: "company",
        leave_type: "holiday",
        note: holidayNote || "Company Holiday",
      });
      setHolidayNote("");
      setShowHolidayForm(false);
      setInfoMsg(`Marked ${selectedDate} as a company holiday.`);
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to mark holiday."
      );
    } finally {
      setSavingLeave(false);
    }
  };

  const handleSaveEmployeeLeave = async (employeeId: string) => {
    setSavingLeave(true);
    setError(null);
    try {
      await createLeaveOrHoliday({
        leave_date: selectedDate,
        scope: "employee",
        employee_id: employeeId,
        leave_type: leaveType,
        note: leaveNote,
      });
      setLeaveEmpId(null);
      setLeaveNote("");
      setInfoMsg("Leave recorded.");
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to record leave."
      );
    } finally {
      setSavingLeave(false);
    }
  };

  const handleDeleteLeave = async (item: AttendanceLeave) => {
    try {
      const label =
        item.scope === "company"
          ? `Holiday · ${item.leave_date}`
          : `${item.employee?.full_name ?? "Employee"} · ${item.leave_date}`;
      await deleteLeaveOrHoliday(item.id, label);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove entry.");
    }
  };

  const handlePayrollExport = async (mode: "summary" | "detailed") => {
    setExportingPayroll(mode);
    setError(null);
    try {
      const { summary, detailed } = await buildPayrollExportData(
        payrollFrom,
        payrollTo
      );

      if (mode === "summary") {
        const headers = [
          "Code",
          "Name",
          "Department",
          "Hub",
          "Shift",
          "Scheduled Days",
          "Hub Present Days",
          "Approved Remote Days",
          "Paid Leave / Holiday Days",
          "Unpaid Leave Days",
          "Absent Days",
          "Times Late",
          "Total Late Mins",
          "Total Hours Worked",
          "Overtime Hours",
        ];
        const rows = summary.map((r) => [
          r.employeeCode,
          r.fullName,
          r.department,
          r.hubLocation,
          r.shift,
          r.scheduledDays,
          r.hubPresentDays,
          r.approvedRemoteDays,
          r.paidLeaveOrHolidayDays,
          r.unpaidLeaveDays,
          r.absentDays,
          r.timesLate,
          r.totalLateMinutes,
          r.totalHoursWorked,
          r.overtimeHours,
        ]);
        downloadCsv(
          headers,
          rows,
          `vilfresh-monthly-summary-${payrollFrom}-to-${payrollTo}.csv`
        );
      } else {
        const headers = [
          "Date",
          "Code",
          "Name",
          "Department",
          "Hub",
          "Source",
          "Location",
          "Check-In",
          "Check-Out",
          "Status",
          "Late Mins",
          "Hours Worked",
          "Overtime Hours",
          "Notes",
        ];
        const rows = detailed.map((r) => [
          r.date,
          r.employeeCode,
          r.fullName,
          r.department,
          r.hubLocation,
          r.source,
          r.location,
          r.checkIn,
          r.checkOut,
          r.status,
          r.lateMinutes,
          r.hoursWorked,
          r.overtimeHours,
          r.notes,
        ]);
        downloadCsv(
          headers,
          rows,
          `vilfresh-monthly-detailed-${payrollFrom}-to-${payrollTo}.csv`
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to export monthly report CSV."
      );
    } finally {
      setExportingPayroll(null);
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
            Daily check-ins, absent staff, remote exceptions, and monthly reports.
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
            onClick={openNewManualEntry}
            disabled={lateRecords.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Manual Entry
          </button>

          <button
            type="button"
            onClick={() => setShowPayroll((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-green-600/30 px-3 py-1.5 text-xs font-medium text-green-700 hover:bg-green-50"
          >
            <Download className="h-3.5 w-3.5" />
            Monthly Report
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

      {/* Inline Monthly / Date-Range Payroll Exporter (Summary + Detailed) */}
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
            disabled={exportingPayroll !== null}
            onClick={() => void handlePayrollExport("summary")}
            className="rounded-lg bg-green-600 px-3.5 py-2 font-medium text-white hover:bg-green-700 disabled:opacity-50"
          >
            {exportingPayroll === "summary"
              ? "Building..."
              : "Monthly Summary CSV"}
          </button>
          <button
            type="button"
            disabled={exportingPayroll !== null}
            onClick={() => void handlePayrollExport("detailed")}
            className="rounded-lg border border-green-600/30 px-3.5 py-2 font-medium text-green-700 hover:bg-green-50 disabled:opacity-50"
          >
            {exportingPayroll === "detailed"
              ? "Building..."
              : "Detailed Daily CSV"}
          </button>
          <p className="w-full text-[11px] text-gray-500">
            Includes Hub check-ins, Approved Remote check-ins, Leave/Holidays,
            Total Hours Worked, and Overtime.
          </p>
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

      {infoMsg && (
        <p className="border-l-2 border-green-600 pl-3 text-xs font-medium text-green-800">
          {infoMsg}
        </p>
      )}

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
                <th className="py-2.5 pr-4">Match</th>
                <th className="py-2.5 text-right">Edit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                <TableSkeleton cols={7} rows={4} />
              ) : filteredNormalLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-sm text-gray-400">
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
                      {log.notes && (
                        <p className="text-[11px] text-gray-400">{log.notes}</p>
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
                    <td className="py-3 pr-4 text-xs text-gray-500">
                      {log.confidence_score
                        ? `${Math.round(log.confidence_score * 100)}%`
                        : "Manual"}
                    </td>
                    <td className="py-3 text-right">
                      <button
                        type="button"
                        onClick={() => openEditManualEntry(log)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-green-700 hover:underline"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Edit
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {activeTab === "absent" && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {companyHoliday ? (
                <div className="flex flex-wrap items-center gap-3 border-l-2 border-green-600 pl-3 text-xs">
                  <span className="font-medium text-green-800">
                    {selectedDate} is marked as a Company Holiday
                    {companyHoliday.note ? ` · ${companyHoliday.note}` : ""}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleDeleteLeave(companyHoliday)}
                    className="font-medium text-red-600 hover:underline"
                  >
                    Remove Holiday
                  </button>
                </div>
              ) : showHolidayForm ? (
                <form
                  onSubmit={handleMarkCompanyHoliday}
                  className="flex flex-wrap items-center gap-2 text-xs"
                >
                  <input
                    value={holidayNote}
                    onChange={(e) => setHolidayNote(e.target.value)}
                    placeholder="Holiday name (e.g., Pongal)"
                    className="rounded-lg border border-gray-300 px-2.5 py-1.5 focus:border-green-600 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={savingLeave}
                    className="rounded-lg bg-green-600 px-3 py-1.5 font-medium text-white hover:bg-green-700 disabled:opacity-50"
                  >
                    Save Holiday
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowHolidayForm(false)}
                    className="text-gray-500 hover:text-gray-900"
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowHolidayForm(true)}
                  className="rounded-lg border border-green-600/30 px-3 py-1.5 text-xs font-medium text-green-700 hover:bg-green-50"
                >
                  Mark {selectedDate} as Holiday
                </button>
              )}
            </div>

            <table className="w-full text-left text-sm">
              <thead className="border-b border-gray-200 text-xs font-medium text-gray-500">
                <tr>
                  <th className="py-2.5 pr-4">Employee</th>
                  <th className="py-2.5 pr-4">Department / Hub</th>
                  <th className="py-2.5 pr-4">Scheduled Shift</th>
                  <th className="py-2.5 pr-4">Contact</th>
                  <th className="py-2.5 text-right">Leave</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {loading ? (
                  <TableSkeleton cols={5} rows={3} />
                ) : companyHoliday ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="py-10 text-center text-sm text-green-700"
                    >
                      Company holiday — no employees marked absent for{" "}
                      {selectedDate}.
                    </td>
                  </tr>
                ) : absentEmployees.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="py-10 text-center text-sm text-gray-400"
                    >
                      All scheduled employees for{" "}
                      {getWeekdayForIsoDate(selectedDate)} ({selectedDate}) are
                      accounted for.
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
                        {emp.shift_start.slice(0, 5)} –{" "}
                        {emp.shift_end.slice(0, 5)}
                      </td>
                      <td className="py-3 pr-4 text-xs text-gray-500">
                        {emp.phone || emp.email || "—"}
                      </td>
                      <td className="py-3 text-right text-xs">
                        {leaveEmpId === emp.id ? (
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <select
                              value={leaveType}
                              onChange={(e) =>
                                setLeaveType(e.target.value as LeaveType)
                              }
                              className="rounded border border-gray-300 bg-white px-2 py-1 text-xs focus:border-green-600 focus:outline-none"
                            >
                              <option value="paid_leave">Paid Leave</option>
                              <option value="sick_leave">Sick Leave</option>
                              <option value="unpaid_leave">Unpaid Leave</option>
                            </select>
                            <input
                              value={leaveNote}
                              onChange={(e) => setLeaveNote(e.target.value)}
                              placeholder="Note"
                              className="w-24 rounded border border-gray-300 px-2 py-1 text-xs focus:border-green-600 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={savingLeave}
                              onClick={() =>
                                void handleSaveEmployeeLeave(emp.id)
                              }
                              className="rounded bg-green-600 px-2 py-1 font-medium text-white hover:bg-green-700 disabled:opacity-50"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setLeaveEmpId(null)}
                              className="text-gray-500 hover:text-gray-900"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setLeaveEmpId(emp.id);
                              setLeaveType("paid_leave");
                              setLeaveNote("");
                            }}
                            className="font-medium text-green-700 hover:underline"
                          >
                            Mark Leave
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>

            {leaves.length > 0 && (
              <div className="space-y-2 border-t border-gray-200 pt-4">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                  On Leave / Holiday ({selectedDate})
                </h3>
                <ul className="divide-y divide-gray-100 text-xs">
                  {leaves.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-center justify-between gap-2 py-2"
                    >
                      <div>
                        <span className="font-medium text-gray-900">
                          {item.scope === "company"
                            ? "All Staff (Company Holiday)"
                            : `${item.employee?.full_name ?? "Employee"} (${
                                item.employee?.employee_code ?? ""
                              })`}
                        </span>{" "}
                        <span className="capitalize text-green-700">
                          · {item.leave_type.replace("_", " ")}
                        </span>
                        {item.note && (
                          <span className="text-gray-400"> · {item.note}</span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteLeave(item)}
                        className="p-1 text-gray-400 hover:text-red-600"
                        title="Remove"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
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
                <TableSkeleton cols={5} rows={3} />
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

      {/* Manual Entry / Edit Attendance Modal */}
      {manualOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => {
            if (!savingManual) setManualOpen(false);
          }}
        >
          <form
            onSubmit={handleSaveManualEntry}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm space-y-4 rounded-xl border border-gray-200 bg-white p-5 shadow-lg"
          >
            <div>
              <h2 className="text-base font-semibold text-gray-900">
                {manualLogId ? "Edit Attendance Entry" : "Manual Attendance Entry"}
              </h2>
              <p className="text-xs text-gray-500">
                Logged under your account in the Owner&apos;s Security Activity Log.
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-700">
                  Employee
                </label>
                <select
                  required
                  disabled={Boolean(manualLogId)}
                  value={manualEmpId}
                  onChange={(e) => setManualEmpId(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-green-600 focus:outline-none disabled:bg-gray-50"
                >
                  {lateRecords.map((r) => (
                    <option key={r.employee.id} value={r.employee.id}>
                      {r.employee.full_name} ({r.employee.employee_code})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-gray-700">
                  Date
                </label>
                <input
                  type="date"
                  required
                  disabled={Boolean(manualLogId)}
                  value={manualDate}
                  onChange={(e) => setManualDate(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none disabled:bg-gray-50"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-700">
                    Check-In Time
                  </label>
                  <input
                    type="time"
                    required
                    value={manualIn}
                    onChange={(e) => setManualIn(e.target.value)}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-700">
                    Check-Out (optional)
                  </label>
                  <input
                    type="time"
                    value={manualOut}
                    onChange={(e) => setManualOut(e.target.value)}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-gray-700">
                  Reason / Note
                </label>
                <input
                  value={manualNotes}
                  onChange={(e) => setManualNotes(e.target.value)}
                  placeholder="e.g., Forgot to check out, power outage"
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                disabled={savingManual}
                onClick={() => setManualOpen(false)}
                className="flex-1 rounded-lg border border-gray-200 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingManual}
                className="flex-1 rounded-lg bg-green-600 py-2 text-xs font-medium text-white hover:bg-green-700 disabled:opacity-50"
              >
                {savingManual ? "Saving..." : "Save Entry"}
              </button>
            </div>
          </form>
        </div>
      )}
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
