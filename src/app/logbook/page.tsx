"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Copy,
  Download,
  ExternalLink,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { EmployeeAvatar } from "@/components/EmployeeAvatar";
import { EmployeeProfileDrawer } from "@/components/EmployeeProfileDrawer";
import { PageLoader } from "@/components/PageLoader";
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
} from "@/lib/attendanceService";
import { resolveAvatarUrls } from "@/lib/avatarService";
import { buildGoogleMapsUrl } from "@/lib/locationService";
import { sendTestPushToThisDevice } from "@/lib/pushService";
import { getSupabaseClient } from "@/lib/supabase";
import {
  formatIstTime,
  getIstDateString,
  getIstFirstOfMonthString,
  getIstGreeting,
  sanitizeCsvCell,
  toIstInputHHMM,
} from "@/lib/timeUtils";
import type {
  AttendanceLeave,
  AttendanceLog,
  AttendanceStatus,
  EmployeeLateRecord,
  ExceptionAttendanceLog,
  LeaveType,
  NotificationLog,
} from "@/types/attendance";

type LogbookTab = "normal" | "absent" | "exceptions" | "track_record" | "alerts";

function statusBadge(status: AttendanceStatus, lateMinutes?: number) {
  if (status === "late") {
    return (
      <span className="inline-flex items-center rounded-full bg-red-50 px-2.5 py-0.5 text-[11px] font-semibold text-danger">
        Late{lateMinutes ? ` (+${lateMinutes}m)` : ""}
      </span>
    );
  }
  if (status === "half_day") {
    return (
      <span className="inline-flex items-center rounded-full bg-gold/15 px-2.5 py-0.5 text-[11px] font-semibold text-[#8a6518]">
        Half Day
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-forest/10 px-2.5 py-0.5 text-[11px] font-semibold text-forest">
      On Time
    </span>
  );
}

export default function LogbookPage() {
  const router = useRouter();
  const { loading: authLoading, profile, kioskSession } = useAuth();
  const realtimeTimerRef = useRef<number | null>(null);

  const [activeTab, setActiveTab] = useState<LogbookTab>("normal");
  const [selectedDate, setSelectedDate] = useState(() => getIstDateString());
  const [search, setSearch] = useState("");
  const [hubFilter, setHubFilter] = useState("ALL");
  const [deptFilter, setDeptFilter] = useState("ALL");

  const [logs, setLogs] = useState<AttendanceLog[]>([]);
  const [exceptionLogs, setExceptionLogs] = useState<ExceptionAttendanceLog[]>(
    []
  );
  const [leaves, setLeaves] = useState<AttendanceLeave[]>([]);
  const [lateRecords, setLateRecords] = useState<EmployeeLateRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationLog[]>([]);
  const [avatarUrls, setAvatarUrls] = useState<Record<string, string>>({});
  const [profileDrawerEmpId, setProfileDrawerEmpId] = useState<string | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [pushFeedback, setPushFeedback] = useState<string | null>(null);

  // Manual Entry / Edit Attendance modal
  const [manualOpen, setManualOpen] = useState(false);
  const [manualLogId, setManualLogId] = useState<string | undefined>(undefined);
  const [manualEmpId, setManualEmpId] = useState("");
  const [manualDate, setManualDate] = useState(() => getIstDateString());
  const [manualIn, setManualIn] = useState("06:00");
  const [manualOut, setManualOut] = useState("");
  const [manualNextDay, setManualNextDay] = useState(false);
  const [manualStatus, setManualStatus] = useState<AttendanceStatus | "auto">(
    "auto"
  );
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
  const [payrollFrom, setPayrollFrom] = useState(() =>
    getIstFirstOfMonthString()
  );
  const [payrollTo, setPayrollTo] = useState(() => getIstDateString());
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

      const avatarPaths = [
        ...fetchedRecords.map((r) => r.employee.photo_url),
        ...fetchedLogs.map((l) => l.employee?.photo_url),
        ...fetchedExceptions.map((l) => l.employee?.photo_url),
      ].filter((p): p is string => Boolean(p));
      if (avatarPaths.length > 0) {
        void resolveAvatarUrls(avatarPaths).then((resolved) => {
          setAvatarUrls((prev) => ({ ...prev, ...resolved }));
        });
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to load attendance logbook."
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
    if (!supabase || !profile) return;

    const scheduleRefresh = () => {
      if (realtimeTimerRef.current) {
        window.clearTimeout(realtimeTimerRef.current);
      }
      realtimeTimerRef.current = window.setTimeout(() => {
        void loadData();
      }, 600);
    };

    const channel = supabase
      .channel("vilfresh-logbook-realtime")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "attendance_logs" },
        scheduleRefresh
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "exception_attendance_logs" },
        scheduleRefresh
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "notification_logs" },
        scheduleRefresh
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "attendance_leaves" },
        scheduleRefresh
      )
      .subscribe();

    return () => {
      if (realtimeTimerRef.current) {
        window.clearTimeout(realtimeTimerRef.current);
      }
      void supabase.removeChannel(channel);
    };
  }, [loadData, profile]);

  const hubOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of lateRecords) {
      if (r.employee.hub_location) set.add(r.employee.hub_location);
    }
    return Array.from(set).sort();
  }, [lateRecords]);

  const deptOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of lateRecords) {
      if (r.employee.department) set.add(r.employee.department);
    }
    return Array.from(set).sort();
  }, [lateRecords]);

  const companyHoliday = useMemo(
    () => leaves.find((l) => l.scope === "company") ?? null,
    [leaves]
  );

  const scopedEmployees = useMemo(() => {
    return lateRecords
      .map((r) => r.employee)
      .filter((emp) => hubFilter === "ALL" || emp.hub_location === hubFilter)
      .filter((emp) => deptFilter === "ALL" || emp.department === deptFilter);
  }, [deptFilter, hubFilter, lateRecords]);

  const scopedEmpIds = useMemo(
    () => new Set(scopedEmployees.map((e) => e.id)),
    [scopedEmployees]
  );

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

    return scopedEmployees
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
  }, [
    companyHoliday,
    exceptionLogs,
    leaves,
    logs,
    scopedEmployees,
    search,
    selectedDate,
  ]);

  const filteredNormalLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs
      .filter((log) =>
        hubFilter === "ALL" && deptFilter === "ALL"
          ? true
          : scopedEmpIds.has(log.employee_id)
      )
      .filter((log) => {
        if (!q) return true;
        const name = log.employee?.full_name?.toLowerCase() ?? "";
        const code = log.employee?.employee_code?.toLowerCase() ?? "";
        const loc = (log.location_label ?? log.hub_location ?? "").toLowerCase();
        return name.includes(q) || code.includes(q) || loc.includes(q);
      });
  }, [deptFilter, hubFilter, logs, scopedEmpIds, search]);

  const filteredExceptionLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return exceptionLogs
      .filter((log) =>
        hubFilter === "ALL" && deptFilter === "ALL"
          ? true
          : scopedEmpIds.has(log.employee_id)
      )
      .filter((log) => {
        if (!q) return true;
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
  }, [deptFilter, exceptionLogs, hubFilter, scopedEmpIds, search]);

  const filteredLateRecords = useMemo(() => {
    const q = search.trim().toLowerCase();
    return lateRecords
      .filter((r) => scopedEmpIds.has(r.employee.id))
      .filter((r) => {
        if (!q) return true;
        const name = r.employee.full_name.toLowerCase();
        const code = r.employee.employee_code.toLowerCase();
        const dept = r.employee.department.toLowerCase();
        return name.includes(q) || code.includes(q) || dept.includes(q);
      });
  }, [lateRecords, scopedEmpIds, search]);

  const filteredPresentEntries = useMemo(() => {
    const entries: Array<
      | { kind: "hub"; checkInAt: string; log: AttendanceLog }
      | { kind: "remote"; checkInAt: string; log: ExceptionAttendanceLog }
    > = [
      ...filteredNormalLogs.map((log) => ({
        kind: "hub" as const,
        checkInAt: log.check_in_at,
        log,
      })),
      ...filteredExceptionLogs
        .filter((l) => l.approval_status !== "rejected")
        .map((log) => ({
          kind: "remote" as const,
          checkInAt: log.check_in_at,
          log,
        })),
    ];
    entries.sort((a, b) => b.checkInAt.localeCompare(a.checkInAt));
    return entries;
  }, [filteredExceptionLogs, filteredNormalLogs]);

  const unreadAlertsCount = useMemo(
    () => notifications.filter((n) => !n.is_read).length,
    [notifications]
  );

  const stats = useMemo(() => {
    const scopedHubLogs = logs.filter((l) =>
      hubFilter === "ALL" && deptFilter === "ALL"
        ? true
        : scopedEmpIds.has(l.employee_id)
    );
    const scopedExceptions = exceptionLogs.filter(
      (l) =>
        l.approval_status !== "rejected" &&
        (hubFilter === "ALL" && deptFilter === "ALL"
          ? true
          : scopedEmpIds.has(l.employee_id))
    );
    const onLeaveCount = leaves.filter(
      (l) =>
        l.scope === "employee" &&
        l.employee_id &&
        (hubFilter === "ALL" && deptFilter === "ALL"
          ? true
          : scopedEmpIds.has(l.employee_id))
    ).length;

    const hubPresent = scopedHubLogs.length;
    const remotePresent = scopedExceptions.length;
    const uniquePresent = new Set([
      ...scopedHubLogs.map((l) => l.employee_id),
      ...scopedExceptions.map((l) => l.employee_id),
    ]).size;
    const lateToday =
      scopedHubLogs.filter((l) => l.status === "late").length +
      scopedExceptions.filter((l) => l.status === "late").length;

    return {
      total: scopedEmployees.length,
      hubPresent,
      remotePresent,
      present: uniquePresent,
      onLeave: onLeaveCount,
      absent: absentEmployees.length,
      lateToday,
    };
  }, [
    absentEmployees.length,
    deptFilter,
    exceptionLogs,
    hubFilter,
    leaves,
    logs,
    scopedEmpIds,
    scopedEmployees.length,
  ]);

  const handleCopyWhatsAppSummary = async () => {
    const scopeLabel =
      hubFilter === "ALL" ? "All Hubs" : hubFilter;
    const lines = [
      `*VilFresh Daily Attendance*`,
      `Date: ${selectedDate} (${getWeekdayForIsoDate(selectedDate)})`,
      `Scope: ${scopeLabel}`,
      companyHoliday
        ? `Status: Company Holiday (${companyHoliday.note || "Holiday"})`
        : `Present: ${stats.present} (Hub: ${stats.hubPresent}, Remote: ${stats.remotePresent})`,
      `Absent: ${stats.absent}`,
      `Late: ${stats.lateToday}`,
      `On Leave: ${stats.onLeave}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setInfoMsg("WhatsApp morning summary copied to clipboard.");
    } catch {
      setError("Could not copy summary to clipboard.");
    }
  };

  const openNewManualEntry = () => {
    setManualLogId(undefined);
    setManualEmpId(scopedEmployees[0]?.id ?? lateRecords[0]?.employee.id ?? "");
    setManualDate(selectedDate);
    setManualIn("06:00");
    setManualOut("");
    setManualNextDay(false);
    setManualStatus("auto");
    setManualNotes("");
    setError(null);
    setInfoMsg(null);
    setManualOpen(true);
  };

  const openEditManualEntry = (log: AttendanceLog) => {
    setManualLogId(log.id);
    setManualEmpId(log.employee_id);
    setManualDate(log.attendance_date);
    setManualIn(toIstInputHHMM(log.check_in_at));
    setManualOut(toIstInputHHMM(log.check_out_at));
    const checkInDate = log.check_in_at
      ? getIstDateString(new Date(log.check_in_at))
      : log.attendance_date;
    const checkOutDate = log.check_out_at
      ? getIstDateString(new Date(log.check_out_at))
      : checkInDate;
    setManualNextDay(Boolean(log.check_out_at && checkOutDate > checkInDate));
    setManualStatus(log.status);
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
        next_day_checkout: manualNextDay,
        status_override: manualStatus,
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
      setError(err instanceof Error ? err.message : "Failed to mark holiday.");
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
      setError(err instanceof Error ? err.message : "Failed to record leave.");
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
          "Half Days",
          "Paid Leave / Holiday Days",
          "Unpaid Leave Days",
          "Absent Days",
          "Missing Check-Outs",
          "Payable Days",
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
          r.halfDays,
          r.paidLeaveOrHolidayDays,
          r.unpaidLeaveDays,
          r.absentDays,
          r.missingCheckOutDays,
          r.payableDays,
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
        "Source",
        "Location",
        "Latitude",
        "Longitude",
        "Check-In",
        "Check-Out",
        "Status",
        "Late Mins",
      ];
      const rows = filteredPresentEntries.map((entry) => {
        if (entry.kind === "hub") {
          const log = entry.log;
          return [
            log.attendance_date,
            log.employee?.employee_code ?? "",
            log.employee?.full_name ?? "",
            "Hub",
            log.location_label ?? log.hub_location ?? "",
            log.latitude ?? "",
            log.longitude ?? "",
            formatIstTime(log.check_in_at),
            formatIstTime(log.check_out_at),
            log.status,
            log.late_minutes ?? 0,
          ];
        }
        const log = entry.log;
        return [
          log.attendance_date,
          log.employee?.employee_code ?? "",
          log.employee?.full_name ?? "",
          "Remote",
          log.location_label ?? "",
          log.latitude ?? "",
          log.longitude ?? "",
          formatIstTime(log.check_in_at),
          formatIstTime(log.check_out_at),
          log.status,
          log.late_minutes ?? 0,
        ];
      });
      downloadCsv(headers, rows, `vilfresh-logbook-${selectedDate}.csv`);
    } else if (activeTab === "absent") {
      const headers = [
        "Date",
        "Code",
        "Name",
        "Department",
        "Hub",
        "Scheduled Shift",
      ];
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
        "Status",
        "Late Mins",
      ];
      const rows = filteredExceptionLogs.map((log) => [
        log.attendance_date,
        log.employee?.employee_code ?? "",
        log.employee?.full_name ?? "",
        log.location_label ?? "",
        log.reason ?? "",
        formatIstTime(log.check_in_at),
        formatIstTime(log.check_out_at),
        log.status,
        log.late_minutes ?? 0,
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

  // Prevent flashing authenticated UI shell before redirect completes
  if (
    authLoading ||
    !profile ||
    (profile.role !== "owner" && profile.role !== "admin")
  ) {
    return <PageLoader />;
  }

  const barTotal = Math.max(
    1,
    stats.hubPresent + stats.remotePresent + stats.onLeave + stats.absent
  );
  const pctHub = (stats.hubPresent / barTotal) * 100;
  const pctRemote = (stats.remotePresent / barTotal) * 100;
  const pctLeave = (stats.onLeave / barTotal) * 100;
  const pctAbsent = (stats.absent / barTotal) * 100;

  return (
    <div className="animate-vf-in space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="vf-eyebrow">
            {getIstGreeting()} · {selectedDate} ({getWeekdayForIsoDate(selectedDate)})
          </p>
          <h1 className="font-display mt-1 text-3xl font-medium tracking-tight text-ink">
            Attendance Logbook
          </h1>
          <p className="mt-0.5 text-sm text-ink-muted">
            Daily check-ins, remote logs, leaves &amp; monthly report.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopyWhatsAppSummary()}
            className="vf-btn-ghost"
            title="Copy morning summary for WhatsApp"
          >
            <Copy className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">WhatsApp Summary</span>
          </button>

          <button
            type="button"
            onClick={() => void loadData()}
            className="vf-btn-ghost"
            aria-label="Refresh logbook"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          <button
            type="button"
            onClick={openNewManualEntry}
            disabled={lateRecords.length === 0}
            className="vf-btn-ghost disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Manual Entry
          </button>

          <button
            type="button"
            onClick={() => setShowPayroll((prev) => !prev)}
            className="vf-btn-primary"
          >
            <Download className="h-3.5 w-3.5" />
            Monthly Report
          </button>
        </div>
      </div>

      {/* Inline Monthly Report Exporter */}
      {showPayroll && (
        <div className="vf-card flex flex-wrap items-end gap-3 p-5 text-xs">
          <div>
            <label
              htmlFor="payroll-from"
              className="mb-1 block font-semibold text-ink-soft"
            >
              From Date
            </label>
            <input
              id="payroll-from"
              type="date"
              value={payrollFrom}
              onChange={(e) => setPayrollFrom(e.target.value)}
              className="vf-input py-2"
            />
          </div>
          <div>
            <label
              htmlFor="payroll-to"
              className="mb-1 block font-semibold text-ink-soft"
            >
              To Date
            </label>
            <input
              id="payroll-to"
              type="date"
              value={payrollTo}
              onChange={(e) => setPayrollTo(e.target.value)}
              className="vf-input py-2"
            />
          </div>
          <button
            type="button"
            disabled={exportingPayroll !== null}
            onClick={() => void handlePayrollExport("summary")}
            className="vf-btn-primary text-xs"
          >
            {exportingPayroll === "summary"
              ? "Building..."
              : "Monthly Summary CSV"}
          </button>
          <button
            type="button"
            disabled={exportingPayroll !== null}
            onClick={() => void handlePayrollExport("detailed")}
            className="vf-btn-ghost text-xs"
          >
            {exportingPayroll === "detailed"
              ? "Building..."
              : "Detailed Daily CSV"}
          </button>
          <p className="w-full text-[11px] text-ink-muted">
            Includes hub, approved remote, half-days, payable days, missing
            check-out flags, leaves, overtime &amp; deactivated staff with
            records in range.
          </p>
        </div>
      )}

      {/* KPI Cards + Composition Bar */}
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
          <div className="vf-card p-4 sm:p-5">
            <p className="vf-eyebrow">Present Today</p>
            <p className="font-display mt-1.5 text-3xl font-semibold tabular-nums text-forest">
              {stats.present}
            </p>
            <p className="mt-1 text-[11px] text-ink-muted">
              {stats.hubPresent} hub · {stats.remotePresent} remote
            </p>
          </div>
          <div className="vf-card p-4 sm:p-5">
            <p className="vf-eyebrow">Absent</p>
            <p
              className={`font-display mt-1.5 text-3xl font-semibold tabular-nums ${
                stats.absent > 0 ? "text-danger" : "text-ink"
              }`}
            >
              {stats.absent}
            </p>
            <p className="mt-1 text-[11px] text-ink-muted">
              {stats.onLeave} on leave · {stats.total} active staff
            </p>
          </div>
          <div className="vf-card p-4 sm:p-5">
            <p className="vf-eyebrow">Late Arrivals</p>
            <p className="font-display mt-1.5 text-3xl font-semibold tabular-nums text-ink">
              {stats.lateToday}
            </p>
            <p className="mt-1 text-[11px] text-ink-muted">
              Past grace window
            </p>
          </div>
          <div className="vf-card p-4 sm:p-5">
            <p className="vf-eyebrow">Remote Check-Ins</p>
            <p className="font-display mt-1.5 text-3xl font-semibold tabular-nums text-sage">
              {stats.remotePresent}
            </p>
            <p className="mt-1 text-[11px] text-ink-muted">
              Field &amp; off-site
            </p>
          </div>
        </div>

        {/* Visual Composition Bar */}
        <div className="vf-card flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex h-2.5 flex-1 overflow-hidden rounded-full bg-cream-d">
            {pctHub > 0 && (
              <div
                style={{ width: `${pctHub}%` }}
                className="bg-forest transition-all duration-500"
                title={`Hub Present: ${stats.hubPresent}`}
              />
            )}
            {pctRemote > 0 && (
              <div
                style={{ width: `${pctRemote}%` }}
                className="bg-sage transition-all duration-500"
                title={`Approved Remote: ${stats.remotePresent}`}
              />
            )}
            {pctLeave > 0 && (
              <div
                style={{ width: `${pctLeave}%` }}
                className="bg-gold transition-all duration-500"
                title={`On Leave: ${stats.onLeave}`}
              />
            )}
            {pctAbsent > 0 && (
              <div
                style={{ width: `${pctAbsent}%` }}
                className="bg-danger/80 transition-all duration-500"
                title={`Absent: ${stats.absent}`}
              />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] font-medium text-ink-soft">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-forest" /> Hub
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-sage" /> Remote
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-gold" /> Leave
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-danger/80" /> Absent
            </span>
          </div>
        </div>
      </div>

      {infoMsg && (
        <p className="rounded-xl border border-moss/25 bg-white px-4 py-2.5 text-xs font-medium text-forest shadow-sm">
          {infoMsg}
        </p>
      )}

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-danger/25 bg-red-50/80 px-4 py-2.5 text-xs font-medium text-danger"
        >
          {error}
        </p>
      )}

      {/* Main Tabbed Table Card */}
      <div className="vf-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 pt-3 sm:px-6">
          <div
            role="tablist"
            aria-label="Logbook views"
            className="flex gap-5 overflow-x-auto text-sm font-medium"
          >
            {(
              [
                ["normal", `Present (${filteredPresentEntries.length})`],
                ["absent", `Absent (${absentEmployees.length})`],
                ["exceptions", `Exceptions (${filteredExceptionLogs.length})`],
                ["track_record", `Track Record (${filteredLateRecords.length})`],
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
                role="tab"
                aria-selected={activeTab === key}
                onClick={() => setActiveTab(key)}
                className={`-mb-px shrink-0 whitespace-nowrap border-b-2 pb-3 text-xs font-semibold transition sm:text-[13px] ${
                  activeTab === key
                    ? "border-forest text-forest"
                    : "border-transparent text-ink-muted hover:text-ink"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {activeTab !== "alerts" && (
            <button
              type="button"
              onClick={handleExportCsv}
              className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-line bg-cream/60 px-3 py-1.5 text-xs font-semibold text-forest transition hover:bg-cream-d"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
          )}
        </div>

        {/* Filters */}
        {activeTab !== "alerts" && (
          <div className="flex flex-wrap items-center gap-2 border-b border-line bg-cream/40 px-4 py-3 sm:px-6">
            <input
              aria-label="Search employee name or code"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, code, location..."
              className="vf-input max-w-xs py-1.5 text-xs"
            />
            <select
              aria-label="Filter by hub"
              value={hubFilter}
              onChange={(e) => setHubFilter(e.target.value)}
              className="vf-input w-auto py-1.5 text-xs"
            >
              <option value="ALL">All Hubs</option>
              {hubOptions.map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by department"
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className="vf-input w-auto py-1.5 text-xs"
            >
              <option value="ALL">All Departments</option>
              {deptOptions.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            {(activeTab === "normal" ||
              activeTab === "absent" ||
              activeTab === "exceptions") && (
              <input
                aria-label="Select attendance date"
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="vf-input w-auto py-1.5 text-xs"
              />
            )}
          </div>
        )}

        <div className="overflow-x-auto px-4 py-3 sm:px-6">
          {activeTab === "normal" && (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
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
              <tbody className="divide-y divide-line">
                {loading ? (
                  <TableSkeleton cols={7} rows={4} />
                ) : filteredPresentEntries.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="py-10 text-center text-sm text-ink-muted"
                    >
                      No attendance records for {selectedDate}.
                    </td>
                  </tr>
                ) : (
                  filteredPresentEntries.map((entry) => {
                    if (entry.kind === "remote") {
                      const log = entry.log;
                      return (
                        <tr
                          key={`remote-${log.id}`}
                          onClick={() => setProfileDrawerEmpId(log.employee_id)}
                          className="cursor-pointer transition hover:bg-cream/40"
                        >
                          <td className="py-3 pr-4">
                            <div className="flex items-center gap-3">
                              <EmployeeAvatar
                                name={log.employee?.full_name ?? "Unknown"}
                                src={
                                  log.employee?.photo_url
                                    ? avatarUrls[log.employee.photo_url]
                                    : undefined
                                }
                                size="sm"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <p className="truncate font-semibold text-ink">
                                    {log.employee?.full_name ?? "Unknown"}
                                  </p>
                                  <span className="shrink-0 rounded-full bg-sage/15 px-2 py-0.5 text-[10px] font-semibold text-moss">
                                    Remote
                                  </span>
                                </div>
                                <p className="text-xs text-ink-muted">
                                  {log.employee?.employee_code ??
                                    log.employee_id.slice(0, 8)}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 pr-4 text-xs">
                            <p className="text-ink-soft">
                              {log.location_label || "GPS Recorded"}
                            </p>
                            {log.latitude != null && log.longitude != null && (
                              <a
                                href={buildGoogleMapsUrl(
                                  log.latitude,
                                  log.longitude
                                )}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-1 font-medium text-moss hover:underline"
                              >
                                Map <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                            {log.reason && (
                              <p className="text-[11px] text-ink-muted">
                                {log.reason}
                              </p>
                            )}
                          </td>
                          <td className="py-3 pr-4 text-ink">
                            {formatIstTime(log.check_in_at)}
                          </td>
                          <td className="py-3 pr-4 text-ink-soft">
                            {formatIstTime(log.check_out_at)}
                          </td>
                          <td className="py-3 pr-4">
                            {statusBadge(log.status, log.late_minutes)}
                          </td>
                          <td className="py-3 pr-4 text-xs text-ink-muted">
                            {log.confidence_score
                              ? `${Math.round(log.confidence_score * 100)}%`
                              : "GPS"}
                          </td>
                          <td className="py-3 text-right text-xs text-ink-muted">
                            Remote
                          </td>
                        </tr>
                      );
                    }

                    const log = entry.log;
                    return (
                      <tr
                        key={`hub-${log.id}`}
                        onClick={() => setProfileDrawerEmpId(log.employee_id)}
                        className="cursor-pointer transition hover:bg-cream/40"
                      >
                        <td className="py-3 pr-4">
                          <div className="flex items-center gap-3">
                            <EmployeeAvatar
                              name={log.employee?.full_name ?? "Unknown"}
                              src={
                                log.employee?.photo_url
                                  ? avatarUrls[log.employee.photo_url]
                                  : undefined
                              }
                              size="sm"
                            />
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-ink">
                                {log.employee?.full_name ?? "Unknown"}
                              </p>
                              <p className="text-xs text-ink-muted">
                                {log.employee?.employee_code ??
                                  log.employee_id.slice(0, 8)}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 pr-4 text-xs">
                          <p className="text-ink-soft">
                            {log.location_label || log.hub_location || "—"}
                          </p>
                          {log.latitude != null && log.longitude != null && (
                            <a
                              href={buildGoogleMapsUrl(
                                log.latitude,
                                log.longitude
                              )}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 font-medium text-moss hover:underline"
                            >
                              Map <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                          {log.notes && (
                            <p className="text-[11px] text-ink-muted">
                              {log.notes}
                            </p>
                          )}
                        </td>
                        <td className="py-3 pr-4 text-ink">
                          {formatIstTime(log.check_in_at)}
                        </td>
                        <td className="py-3 pr-4 text-ink-soft">
                          {formatIstTime(log.check_out_at)}
                        </td>
                        <td className="py-3 pr-4">
                          {statusBadge(log.status, log.late_minutes)}
                        </td>
                        <td className="py-3 pr-4 text-xs text-ink-muted">
                          {log.confidence_score
                            ? `${Math.round(log.confidence_score * 100)}%`
                            : "Manual"}
                        </td>
                        <td className="py-3 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditManualEntry(log);
                            }}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-full px-2.5 text-xs font-semibold text-moss hover:bg-cream-d"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            Edit
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}

          {activeTab === "absent" && (
            <div className="space-y-5 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {companyHoliday ? (
                  <div className="flex flex-wrap items-center gap-3 rounded-xl border border-moss/25 bg-cream/60 px-3.5 py-2 text-xs">
                    <span className="font-semibold text-forest">
                      {selectedDate} is a Company Holiday
                      {companyHoliday.note ? ` · ${companyHoliday.note}` : ""}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleDeleteLeave(companyHoliday)}
                      className="font-semibold text-danger hover:underline"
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
                      className="vf-input w-56 py-1.5 text-xs"
                    />
                    <button
                      type="submit"
                      disabled={savingLeave}
                      className="vf-btn-primary min-h-[36px] px-4 py-1.5 text-xs"
                    >
                      Save Holiday
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowHolidayForm(false)}
                      className="text-ink-muted hover:text-ink"
                    >
                      Cancel
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowHolidayForm(true)}
                    className="vf-btn-ghost min-h-[36px] text-xs"
                  >
                    Mark {selectedDate} as Holiday
                  </button>
                )}
              </div>

              <table className="w-full text-left text-sm">
                <thead className="border-b border-line text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  <tr>
                    <th className="py-2.5 pr-4">Employee</th>
                    <th className="py-2.5 pr-4">Department / Hub</th>
                    <th className="py-2.5 pr-4">Shift</th>
                    <th className="py-2.5 pr-4">Contact</th>
                    <th className="py-2.5 text-right">Leave</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {loading ? (
                    <TableSkeleton cols={5} rows={3} />
                  ) : companyHoliday ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="py-10 text-center text-sm text-forest"
                      >
                        Company holiday — no employees marked absent for{" "}
                        {selectedDate}.
                      </td>
                    </tr>
                  ) : absentEmployees.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="py-10 text-center text-sm text-ink-muted"
                      >
                        All scheduled employees for{" "}
                        {getWeekdayForIsoDate(selectedDate)} ({selectedDate})
                        are accounted for.
                      </td>
                    </tr>
                  ) : (
                    absentEmployees.map((emp) => (
                      <tr
                        key={emp.id}
                        onClick={() => setProfileDrawerEmpId(emp.id)}
                        className="cursor-pointer transition hover:bg-cream/40"
                      >
                        <td className="py-3 pr-4">
                          <div className="flex items-center gap-3">
                            <EmployeeAvatar
                              name={emp.full_name}
                              src={
                                emp.photo_url
                                  ? avatarUrls[emp.photo_url]
                                  : undefined
                              }
                              size="sm"
                            />
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-ink">
                                {emp.full_name}
                              </p>
                              <p className="text-xs text-ink-muted">
                                {emp.employee_code}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 pr-4 text-xs text-ink-soft">
                          <p>{emp.department}</p>
                          <p className="text-ink-muted">{emp.hub_location}</p>
                        </td>
                        <td className="py-3 pr-4 text-xs text-ink-soft">
                          {emp.shift_start.slice(0, 5)} –{" "}
                          {emp.shift_end.slice(0, 5)}
                        </td>
                        <td className="py-3 pr-4 text-xs text-ink-muted">
                          {emp.phone || emp.email || "—"}
                        </td>
                        <td
                          className="py-3 text-right text-xs"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {leaveEmpId === emp.id ? (
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <select
                                value={leaveType}
                                onChange={(e) =>
                                  setLeaveType(e.target.value as LeaveType)
                                }
                                className="vf-input w-auto py-1 text-xs"
                              >
                                <option value="paid_leave">Paid Leave</option>
                                <option value="sick_leave">Sick Leave</option>
                                <option value="unpaid_leave">Unpaid Leave</option>
                              </select>
                              <input
                                value={leaveNote}
                                onChange={(e) => setLeaveNote(e.target.value)}
                                placeholder="Note"
                                className="vf-input w-24 py-1 text-xs"
                              />
                              <button
                                type="button"
                                disabled={savingLeave}
                                onClick={() =>
                                  void handleSaveEmployeeLeave(emp.id)
                                }
                                className="vf-btn-primary min-h-[32px] px-3 py-1 text-xs"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setLeaveEmpId(null)}
                                className="text-ink-muted hover:text-ink"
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
                              className="font-semibold text-moss hover:underline"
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
                <div className="space-y-2 border-t border-line pt-4">
                  <h3 className="vf-eyebrow">
                    On Leave / Holiday ({selectedDate})
                  </h3>
                  <ul className="divide-y divide-line text-xs">
                    {leaves.map((item) => (
                      <li
                        key={item.id}
                        className="flex items-center justify-between gap-2 py-2.5"
                      >
                        <div>
                          <span className="font-semibold text-ink">
                            {item.scope === "company"
                              ? "All Staff (Company Holiday)"
                              : `${item.employee?.full_name ?? "Employee"} (${
                                  item.employee?.employee_code ?? ""
                                })`}
                          </span>{" "}
                          <span className="capitalize text-moss">
                            · {item.leave_type.replace("_", " ")}
                          </span>
                          {item.note && (
                            <span className="text-ink-muted">
                              {" "}
                              · {item.note}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteLeave(item)}
                          className="p-1.5 text-ink-muted hover:text-danger"
                          aria-label="Remove leave entry"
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
              <thead className="border-b border-line text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                <tr>
                  <th className="py-2.5 pr-4">Employee</th>
                  <th className="py-2.5 pr-4">GPS Location</th>
                  <th className="py-2.5 pr-4">Reason</th>
                  <th className="py-2.5 pr-4">In / Out</th>
                  <th className="py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {loading ? (
                  <TableSkeleton cols={5} rows={3} />
                ) : filteredExceptionLogs.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="py-10 text-center text-sm text-ink-muted"
                    >
                      No remote exceptions for {selectedDate}.
                    </td>
                  </tr>
                ) : (
                  filteredExceptionLogs.map((log) => (
                    <tr
                      key={log.id}
                      onClick={() => setProfileDrawerEmpId(log.employee_id)}
                      className="cursor-pointer transition hover:bg-cream/40"
                    >
                      <td className="py-3 pr-4">
                        <div className="flex items-center gap-3">
                          <EmployeeAvatar
                            name={log.employee?.full_name ?? "Unknown"}
                            src={
                              log.employee?.photo_url
                                ? avatarUrls[log.employee.photo_url]
                                : undefined
                            }
                            size="sm"
                          />
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-ink">
                              {log.employee?.full_name ?? "Unknown"}
                            </p>
                            <p className="text-xs text-ink-muted">
                              {log.employee?.employee_code ??
                                log.employee_id.slice(0, 8)}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 pr-4 text-xs">
                        <p className="text-ink-soft">
                          {log.location_label || "GPS Recorded"}
                        </p>
                        {log.latitude != null && log.longitude != null && (
                          <a
                            href={buildGoogleMapsUrl(
                              log.latitude,
                              log.longitude
                            )}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 font-medium text-moss hover:underline"
                          >
                            View Map <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </td>
                      <td className="max-w-[200px] py-3 pr-4 text-xs text-ink-soft">
                        {log.reason || "Remote Check-In"}
                      </td>
                      <td className="py-3 pr-4 text-xs text-ink-soft">
                        {formatIstTime(log.check_in_at)} /{" "}
                        {formatIstTime(log.check_out_at)}
                      </td>
                      <td className="py-3">
                        <div className="flex flex-col items-start gap-0.5 text-xs">
                          {statusBadge(log.status, log.late_minutes)}
                          {log.confidence_score != null && (
                            <span className="text-[11px] text-ink-muted">
                              {Math.round(log.confidence_score * 100)}% match
                            </span>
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
              <thead className="border-b border-line text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                <tr>
                  <th className="py-2.5 pr-4">Employee</th>
                  <th className="py-2.5 pr-4">Schedule &amp; Working Days</th>
                  <th className="py-2.5 pr-4">Total Days</th>
                  <th className="py-2.5 pr-4">On Time</th>
                  <th className="py-2.5 pr-4">Times Late</th>
                  <th className="py-2.5 text-right">Punctuality</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredLateRecords.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="py-10 text-center text-sm text-ink-muted"
                    >
                      No employees found.
                    </td>
                  </tr>
                ) : (
                  filteredLateRecords.map((rec) => (
                    <tr
                      key={rec.employee.id}
                      onClick={() => setProfileDrawerEmpId(rec.employee.id)}
                      className="cursor-pointer transition hover:bg-cream/40"
                    >
                      <td className="py-3 pr-4">
                        <div className="flex items-center gap-3">
                          <EmployeeAvatar
                            name={rec.employee.full_name}
                            src={
                              rec.employee.photo_url
                                ? avatarUrls[rec.employee.photo_url]
                                : undefined
                            }
                            size="sm"
                          />
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-ink">
                              {rec.employee.full_name}
                            </p>
                            <p className="text-xs text-ink-muted">
                              {rec.employee.employee_code} ·{" "}
                              {rec.employee.hub_location}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 pr-4 text-xs">
                        <p className="font-medium text-ink">
                          {rec.employee.shift_start.slice(0, 5)} –{" "}
                          {rec.employee.shift_end.slice(0, 5)}
                        </p>
                        <p className="text-ink-muted">
                          {rec.employee.working_days.join(", ")} (
                          {rec.employee.working_days.length}d/wk){" "}
                          <Link
                            href="/employees"
                            onClick={(e) => e.stopPropagation()}
                            className="font-semibold text-moss hover:underline"
                          >
                            Edit
                          </Link>
                        </p>
                      </td>
                      <td className="py-3 pr-4 text-ink">
                        {rec.totalCheckIns}
                      </td>
                      <td className="py-3 pr-4 font-medium text-forest">
                        {rec.onTimeCount}
                      </td>
                      <td className="py-3 pr-4">
                        <span
                          className={
                            rec.lateCount > 0
                              ? "font-semibold text-danger"
                              : "text-ink-muted"
                          }
                        >
                          {rec.lateCount}
                        </span>
                      </td>
                      <td className="py-3 text-right">
                        <span className="font-display text-base font-semibold text-forest">
                          {rec.punctualityPct}%
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {activeTab === "alerts" && (
            <div className="space-y-4 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-ink-muted">
                  Late arrival and remote check-in alerts.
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
                          err instanceof Error
                            ? err.message
                            : "Test push failed."
                        );
                      }
                    }}
                    className="text-xs font-semibold text-moss hover:underline"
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
                      className="text-xs font-medium text-ink-muted hover:text-ink"
                    >
                      Mark all read
                    </button>
                  )}
                </div>
              </div>

              {pushFeedback && (
                <p className="rounded-xl border border-moss/25 bg-cream/70 px-3.5 py-2 text-xs text-forest">
                  {pushFeedback}
                </p>
              )}

              {notifications.length === 0 ? (
                <p className="py-10 text-center text-sm text-ink-muted">
                  No late arrival notifications yet.
                </p>
              ) : (
                <ul className="divide-y divide-line">
                  {notifications.map((n) => (
                    <li
                      key={n.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3"
                    >
                      <div
                        className={`border-l-2 pl-3 ${
                          n.is_read ? "border-line" : "border-gold"
                        }`}
                      >
                        <p
                          className={`text-sm ${
                            n.is_read
                              ? "text-ink-soft"
                              : "font-semibold text-ink"
                          }`}
                        >
                          {n.message}
                        </p>
                        <p className="mt-0.5 text-xs text-ink-muted">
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
          )}
        </div>
      </div>

      {/* Manual Entry / Edit Attendance Modal */}
      {manualOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="manual-entry-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
          onClick={() => {
            if (!savingManual) setManualOpen(false);
          }}
        >
          <form
            onSubmit={handleSaveManualEntry}
            onClick={(e) => e.stopPropagation()}
            className="animate-vf-in vf-card w-full max-w-md space-y-4 p-6"
          >
            <div>
              <p className="vf-eyebrow">Audit-Logged Correction</p>
              <h2
                id="manual-entry-title"
                className="font-display mt-1 text-2xl font-medium text-ink"
              >
                {manualLogId ? "Edit Attendance" : "Manual Entry"}
              </h2>
            </div>

            <div className="space-y-3">
              <div>
                <label
                  htmlFor="manual-emp"
                  className="mb-1 block text-xs font-semibold text-ink-soft"
                >
                  Employee
                </label>
                <select
                  id="manual-emp"
                  required
                  disabled={Boolean(manualLogId)}
                  value={manualEmpId}
                  onChange={(e) => setManualEmpId(e.target.value)}
                  className="vf-input disabled:opacity-60"
                >
                  {lateRecords.map((r) => (
                    <option key={r.employee.id} value={r.employee.id}>
                      {r.employee.full_name} ({r.employee.employee_code})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="manual-date"
                    className="mb-1 block text-xs font-semibold text-ink-soft"
                  >
                    Date
                  </label>
                  <input
                    id="manual-date"
                    type="date"
                    required
                    disabled={Boolean(manualLogId)}
                    value={manualDate}
                    onChange={(e) => setManualDate(e.target.value)}
                    className="vf-input disabled:opacity-60"
                  />
                </div>
                <div>
                  <label
                    htmlFor="manual-status"
                    className="mb-1 block text-xs font-semibold text-ink-soft"
                  >
                    Status
                  </label>
                  <select
                    id="manual-status"
                    value={manualStatus}
                    onChange={(e) =>
                      setManualStatus(
                        e.target.value as AttendanceStatus | "auto"
                      )
                    }
                    className="vf-input"
                  >
                    <option value="auto">Auto (from shift)</option>
                    <option value="present">Present (On Time)</option>
                    <option value="late">Late</option>
                    <option value="half_day">Half Day</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="manual-in"
                    className="mb-1 block text-xs font-semibold text-ink-soft"
                  >
                    Check-In (IST)
                  </label>
                  <input
                    id="manual-in"
                    type="time"
                    required
                    value={manualIn}
                    onChange={(e) => setManualIn(e.target.value)}
                    className="vf-input"
                  />
                </div>
                <div>
                  <label
                    htmlFor="manual-out"
                    className="mb-1 block text-xs font-semibold text-ink-soft"
                  >
                    Check-Out (IST)
                  </label>
                  <input
                    id="manual-out"
                    type="time"
                    value={manualOut}
                    onChange={(e) => setManualOut(e.target.value)}
                    className="vf-input"
                  />
                </div>
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-soft">
                <input
                  type="checkbox"
                  checked={manualNextDay}
                  onChange={(e) => setManualNextDay(e.target.checked)}
                  className="h-4 w-4 rounded accent-forest"
                />
                <span>Overnight check-out (next calendar day, +1d)</span>
              </label>

              <div>
                <label
                  htmlFor="manual-notes"
                  className="mb-1 block text-xs font-semibold text-ink-soft"
                >
                  Reason / Note
                </label>
                <input
                  id="manual-notes"
                  value={manualNotes}
                  onChange={(e) => setManualNotes(e.target.value)}
                  placeholder="e.g., Forgot to check out, power outage"
                  className="vf-input"
                />
              </div>
            </div>

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                disabled={savingManual}
                onClick={() => setManualOpen(false)}
                className="vf-btn-ghost flex-1"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingManual}
                className="vf-btn-primary flex-1"
              >
                {savingManual ? "Saving..." : "Save Entry"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Slide-Over Employee Profile & 30-Day History Drawer */}
      {(() => {
        const rec = profileDrawerEmpId
          ? lateRecords.find((r) => r.employee.id === profileDrawerEmpId) ??
            null
          : null;
        const emp = rec?.employee ?? null;
        return (
          <EmployeeProfileDrawer
            open={Boolean(profileDrawerEmpId && emp)}
            employee={emp}
            lateRecord={rec}
            avatarUrl={emp?.photo_url ? avatarUrls[emp.photo_url] : null}
            onClose={() => setProfileDrawerEmpId(null)}
            onEditAttendanceLog={(log) => {
              setProfileDrawerEmpId(null);
              openEditManualEntry(log);
            }}
          />
        );
      })()}
    </div>
  );
}

function downloadCsv(
  headers: string[],
  rows: (string | number)[][],
  filename: string
) {
  const csv = [headers, ...rows]
    .map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(","))
    .join("\n");

  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
