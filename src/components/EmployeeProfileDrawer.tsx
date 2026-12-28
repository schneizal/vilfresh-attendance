"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Clock,
  ExternalLink,
  Mail,
  MapPin,
  Pencil,
  Phone,
  ScanFace,
  X,
} from "lucide-react";
import { EmployeeAvatar } from "@/components/EmployeeAvatar";
import { ListSkeleton } from "@/components/Skeleton";
import {
  getEmployeeProfileHistory,
  getWeekdayForIsoDate,
} from "@/lib/attendanceService";
import { resolveSingleAvatarUrl } from "@/lib/avatarService";
import { buildGoogleMapsUrl } from "@/lib/locationService";
import { computeWorkedHours, formatIstTime } from "@/lib/timeUtils";
import {
  ALL_WEEKDAYS,
  type AttendanceLeave,
  type AttendanceLog,
  type Employee,
  type EmployeeLateRecord,
  type ExceptionAttendanceLog,
} from "@/types/attendance";

type TimelineItem =
  | { kind: "hub"; date: string; log: AttendanceLog }
  | { kind: "remote"; date: string; log: ExceptionAttendanceLog }
  | { kind: "leave"; date: string; leave: AttendanceLeave };

export function EmployeeProfileDrawer({
  open,
  employee,
  lateRecord,
  avatarUrl,
  onClose,
  onEditAttendanceLog,
}: {
  open: boolean;
  employee: Employee | null;
  lateRecord?: EmployeeLateRecord | null;
  avatarUrl?: string | null;
  onClose: () => void;
  onEditAttendanceLog?: (log: AttendanceLog) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [normalLogs, setNormalLogs] = useState<AttendanceLog[]>([]);
  const [exceptionLogs, setExceptionLogs] = useState<ExceptionAttendanceLog[]>(
    []
  );
  const [leaves, setLeaves] = useState<AttendanceLeave[]>([]);
  const [resolvedAvatarUrl, setResolvedAvatarUrl] = useState<string | null>(
    null
  );
  const [zoomOpen, setZoomOpen] = useState(false);

  useEffect(() => {
    if (!open || !employee?.photo_url || avatarUrl) {
      setResolvedAvatarUrl(null);
      return;
    }
    let active = true;
    void resolveSingleAvatarUrl(employee.photo_url).then((url) => {
      if (active) setResolvedAvatarUrl(url);
    });
    return () => {
      active = false;
    };
  }, [avatarUrl, employee?.photo_url, open]);

  const effectiveAvatarUrl = avatarUrl ?? resolvedAvatarUrl;

  useEffect(() => {
    if (!open) {
      setZoomOpen(false);
      return;
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (zoomOpen) setZoomOpen(false);
        else onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose, open, zoomOpen]);

  useEffect(() => {
    if (!open || !employee) return;
    let active = true;
    setLoading(true);
    setError(null);
    void getEmployeeProfileHistory(employee.id, 30)
      .then((hist) => {
        if (!active) return;
        setNormalLogs(hist.normalLogs);
        setExceptionLogs(hist.exceptionLogs);
        setLeaves(hist.leaves);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : "Could not load 30-day attendance history."
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [employee, open]);

  const timeline = useMemo<TimelineItem[]>(() => {
    const items: TimelineItem[] = [
      ...normalLogs.map((log) => ({
        kind: "hub" as const,
        date: log.attendance_date,
        log,
      })),
      ...exceptionLogs.map((log) => ({
        kind: "remote" as const,
        date: log.attendance_date,
        log,
      })),
      ...leaves.map((leave) => ({
        kind: "leave" as const,
        date: leave.leave_date,
        leave,
      })),
    ];
    items.sort((a, b) => b.date.localeCompare(a.date));
    return items;
  }, [exceptionLogs, leaves, normalLogs]);

  const stats = useMemo(() => {
    const approvedRemote = exceptionLogs.filter(
      (l) => l.approval_status !== "rejected"
    );
    const presentDays = normalLogs.length + approvedRemote.length;
    const lateHub = normalLogs.filter((l) => l.status === "late");
    const lateRemote = approvedRemote.filter((l) => l.status === "late");
    const lateCount = lateHub.length + lateRemote.length;
    const lateMins =
      lateHub.reduce((s, l) => s + (l.late_minutes ?? 0), 0) +
      lateRemote.reduce((s, l) => s + (l.late_minutes ?? 0), 0);
    const onTime = Math.max(0, presentDays - lateCount);
    const punctualityPct =
      presentDays === 0 ? 100 : Math.round((onTime / presentDays) * 100);
    const leaveDays = leaves.filter((l) => l.scope === "employee").length;

    return {
      presentDays,
      onTime,
      lateCount,
      lateMins,
      punctualityPct,
      leaveDays,
      hubCount: normalLogs.length,
      remoteCount: approvedRemote.length,
    };
  }, [exceptionLogs, leaves, normalLogs]);

  if (!open || !employee) return null;

  const hasFaceScan =
    employee.has_face_scan !== undefined
      ? employee.has_face_scan
      : Boolean(employee.face_descriptors && employee.face_descriptors.length > 0);
  const sampleCount =
    employee.face_sample_count ?? employee.face_descriptors?.length ?? 0;

  return (
    <>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${employee.full_name} profile`}
        className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[2px]"
        onClick={onClose}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="animate-vf-in flex h-full w-full max-w-lg flex-col bg-cream shadow-2xl"
        >
          {/* Sticky Header */}
          <div className="flex items-start justify-between gap-4 border-b border-line bg-white px-6 py-5">
            <div className="flex min-w-0 items-center gap-4">
              <EmployeeAvatar
                name={employee.full_name}
                src={effectiveAvatarUrl}
                size="xl"
                ring={Boolean(effectiveAvatarUrl)}
                onClick={effectiveAvatarUrl ? () => setZoomOpen(true) : undefined}
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="vf-eyebrow">{employee.employee_code}</span>
                  {employee.late_alert_exempt && (
                    <span className="rounded-full bg-forest/10 px-2 py-0.5 text-[10px] font-semibold text-forest">
                      Flexible Timing
                    </span>
                  )}
                </div>
                <h2 className="font-display mt-0.5 truncate text-2xl font-medium text-ink">
                  {employee.full_name}
                </h2>
                <p className="text-xs text-ink-muted">
                  {employee.department} · {employee.hub_location}
                </p>
                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink-soft">
                  {employee.phone && (
                    <span className="inline-flex items-center gap-1">
                      <Phone className="h-3 w-3 text-moss" />
                      {employee.phone}
                    </span>
                  )}
                  {employee.email && (
                    <span className="inline-flex items-center gap-1 truncate">
                      <Mail className="h-3 w-3 text-moss" />
                      {employee.email}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="rounded-full p-2 text-ink-muted transition hover:bg-cream hover:text-ink"
              aria-label="Close profile drawer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
            {/* Shift & Face Profile Strip */}
            <div className="vf-card space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="inline-flex items-center gap-1.5 font-semibold text-ink">
                  <Clock className="h-3.5 w-3.5 text-moss" />
                  <span>
                    {employee.shift_start.slice(0, 5)} –{" "}
                    {employee.shift_end.slice(0, 5)} IST
                  </span>
                </div>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                    hasFaceScan
                      ? "bg-forest/10 text-forest"
                      : "bg-red-50 text-danger"
                  }`}
                >
                  <ScanFace className="h-3 w-3" />
                  {hasFaceScan
                    ? `${sampleCount > 0 ? sampleCount : 4} angles enrolled`
                    : "Face scan missing"}
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {ALL_WEEKDAYS.map((day) => {
                  const active = employee.working_days.includes(day);
                  return (
                    <span
                      key={day}
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        active
                          ? "bg-forest text-white"
                          : "bg-cream text-ink-muted/70"
                      }`}
                    >
                      {day}
                    </span>
                  );
                })}
              </div>
            </div>

            {/* 30-Day KPIs */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="vf-card p-3">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                  Present (30d)
                </p>
                <p className="font-display mt-1 text-2xl font-semibold tabular-nums text-forest">
                  {stats.presentDays}
                </p>
                <p className="text-[10px] text-ink-muted">
                  {stats.hubCount} hub · {stats.remoteCount} rem
                </p>
              </div>
              <div className="vf-card p-3">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                  On Time
                </p>
                <p className="font-display mt-1 text-2xl font-semibold tabular-nums text-ink">
                  {stats.punctualityPct}%
                </p>
                <p className="text-[10px] text-ink-muted">
                  {stats.onTime} days
                </p>
              </div>
              <div className="vf-card p-3">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                  Late (30d)
                </p>
                <p
                  className={`font-display mt-1 text-2xl font-semibold tabular-nums ${
                    stats.lateCount > 0 ? "text-danger" : "text-ink"
                  }`}
                >
                  {stats.lateCount}
                </p>
                <p className="text-[10px] text-ink-muted">
                  {stats.lateMins}m total
                </p>
              </div>
              <div className="vf-card p-3">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                  Leaves
                </p>
                <p className="font-display mt-1 text-2xl font-semibold tabular-nums text-gold">
                  {stats.leaveDays}
                </p>
                <p className="text-[10px] text-ink-muted">
                  {lateRecord ? `${lateRecord.totalCheckIns} all-time` : "30d"}
                </p>
              </div>
            </div>

            {/* 30-Day Timings Feed */}
            <div className="vf-card space-y-3 p-4">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-lg font-medium text-ink">
                  Last 30 Days
                </h3>
                <span className="text-[11px] text-ink-muted">
                  {timeline.length} entries
                </span>
              </div>

              {error && (
                <p className="rounded-xl border border-danger/25 bg-red-50/70 px-3 py-2 text-xs text-danger">
                  {error}
                </p>
              )}

              {loading ? (
                <ListSkeleton rows={4} />
              ) : timeline.length === 0 ? (
                <p className="py-6 text-center text-xs text-ink-muted">
                  No check-ins or leaves recorded in the last 30 days.
                </p>
              ) : (
                <ul className="divide-y divide-line">
                  {timeline.map((item) => {
                    const weekday = getWeekdayForIsoDate(item.date);

                    if (item.kind === "leave") {
                      return (
                        <li
                          key={`leave-${item.leave.id}`}
                          className="flex items-start justify-between gap-3 py-3 text-xs"
                        >
                          <div className="border-l-2 border-gold pl-3">
                            <p className="font-semibold text-ink">
                              {item.date}{" "}
                              <span className="font-normal text-ink-muted">
                                · {weekday}
                              </span>
                            </p>
                            <p className="capitalize text-ink-soft">
                              {item.leave.scope === "company"
                                ? "Company Holiday"
                                : item.leave.leave_type.replace("_", " ")}
                              {item.leave.note ? ` · ${item.leave.note}` : ""}
                            </p>
                          </div>
                          <span className="rounded-full bg-gold/15 px-2 py-0.5 text-[10px] font-semibold text-[#8a6518]">
                            Leave
                          </span>
                        </li>
                      );
                    }

                    if (item.kind === "remote") {
                      const worked = computeWorkedHours(
                        item.log.check_in_at,
                        item.log.check_out_at
                      );
                      return (
                        <li
                          key={`remote-${item.log.id}`}
                          className="flex items-start justify-between gap-3 py-3 text-xs"
                        >
                          <div className="min-w-0 border-l-2 border-sage pl-3">
                            <p className="font-semibold text-ink">
                              {item.date}{" "}
                              <span className="font-normal text-ink-muted">
                                · {weekday} · Remote
                              </span>
                            </p>
                            <p className="mt-0.5 tabular-nums text-ink-soft">
                              {formatIstTime(item.log.check_in_at)} –{" "}
                              {formatIstTime(item.log.check_out_at)}
                              {worked > 0 ? ` (${worked.toFixed(1)}h)` : ""}
                            </p>
                            <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
                              <MapPin className="h-3 w-3 shrink-0" />
                              <span>
                                {item.log.location_label || "GPS Recorded"}
                              </span>
                              {item.log.latitude != null &&
                                item.log.longitude != null && (
                                  <a
                                    href={buildGoogleMapsUrl(
                                      item.log.latitude,
                                      item.log.longitude
                                    )}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-0.5 font-semibold text-moss hover:underline"
                                  >
                                    Map <ExternalLink className="h-2.5 w-2.5" />
                                  </a>
                                )}
                            </p>
                            {item.log.reason && (
                              <p className="text-[11px] text-ink-muted">
                                {item.log.reason}
                              </p>
                            )}
                          </div>
                          <span
                            className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              item.log.status === "late"
                                ? "bg-red-50 text-danger"
                                : item.log.status === "half_day"
                                ? "bg-gold/15 text-[#8a6518]"
                                : "bg-forest/10 text-forest"
                            }`}
                          >
                            {item.log.status === "late"
                              ? `Late${
                                  item.log.late_minutes
                                    ? ` +${item.log.late_minutes}m`
                                    : ""
                                }`
                              : item.log.status === "half_day"
                              ? "Half Day"
                              : "On Time"}
                          </span>
                        </li>
                      );
                    }

                    const worked = computeWorkedHours(
                      item.log.check_in_at,
                      item.log.check_out_at
                    );
                    return (
                      <li
                        key={`hub-${item.log.id}`}
                        className="flex items-start justify-between gap-3 py-3 text-xs"
                      >
                        <div className="min-w-0 border-l-2 border-forest pl-3">
                          <p className="font-semibold text-ink">
                            {item.date}{" "}
                            <span className="font-normal text-ink-muted">
                              · {weekday}
                            </span>
                          </p>
                          <p className="mt-0.5 tabular-nums text-ink-soft">
                            {formatIstTime(item.log.check_in_at)} –{" "}
                            {formatIstTime(item.log.check_out_at)}
                            {worked > 0 ? ` (${worked.toFixed(1)}h)` : ""}
                          </p>
                          <p className="text-[11px] text-ink-muted">
                            {item.log.location_label ||
                              item.log.hub_location ||
                              "VilFresh Hub"}
                            {item.log.notes ? ` · ${item.log.notes}` : ""}
                          </p>
                        </div>

                        <div className="flex shrink-0 flex-col items-end gap-1.5">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              item.log.status === "late"
                                ? "bg-red-50 text-danger"
                                : item.log.status === "half_day"
                                ? "bg-gold/15 text-[#8a6518]"
                                : "bg-forest/10 text-forest"
                            }`}
                          >
                            {item.log.status === "late"
                              ? `Late${
                                  item.log.late_minutes
                                    ? ` +${item.log.late_minutes}m`
                                    : ""
                                }`
                              : item.log.status === "half_day"
                              ? "Half Day"
                              : "On Time"}
                          </span>
                          {onEditAttendanceLog && (
                            <button
                              type="button"
                              onClick={() => onEditAttendanceLog(item.log)}
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-moss hover:underline"
                            >
                              <Pencil className="h-3 w-3" />
                              Edit
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>

          {/* Sticky Footer */}
          <div className="flex items-center justify-between border-t border-line bg-white px-6 py-3.5 text-xs">
            <span className="text-ink-muted">
              Avatar &amp; biometric vectors kept private.
            </span>
            <Link
              href="/employees"
              onClick={onClose}
              className="inline-flex items-center gap-1 font-semibold text-forest hover:underline"
            >
              Edit Profile / Re-Scan
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </div>

      {/* Portrait Lightbox */}
      {zoomOpen && effectiveAvatarUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Full portrait of ${employee.full_name}`}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setZoomOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="animate-vf-pop vf-card w-full max-w-sm space-y-3 p-4"
          >
            <div className="flex items-center justify-between">
              <p className="font-display text-lg font-medium text-ink">
                {employee.full_name}
              </p>
              <button
                type="button"
                onClick={() => setZoomOpen(false)}
                className="rounded-full p-1 text-ink-muted hover:bg-cream"
                aria-label="Close portrait"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={effectiveAvatarUrl}
              alt={employee.full_name}
              className="aspect-square w-full rounded-2xl object-cover"
            />
          </div>
        </div>
      )}
    </>
  );
}
