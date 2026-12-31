import { createAccountInvite, getAppSettings, recordAuditEntry } from "@/lib/authService";
import type { GeoLocationData } from "@/lib/locationService";
import { dispatchPushAlert } from "@/lib/pushService";
import { getSupabaseClient, isSupabaseConfigured } from "@/lib/supabase";
import {
  addDaysToIsoDate,
  computeWorkedHours,
  formatIstTime,
  getIstDateString,
  getScheduledShiftHours,
  toIstIso,
} from "@/lib/timeUtils";
import {
  DEFAULT_WORKING_DAYS,
  type AttendanceActionResult,
  type AttendanceLeave,
  type AttendanceLog,
  type AttendanceStatus,
  type Employee,
  type EmployeeLateRecord,
  type EmployeeProfileHistory,
  type ExceptionApprovalStatus,
  type ExceptionAttendanceLog,
  type LeaveType,
  type NotificationLog,
  type PayrollDetailedRow,
  type PayrollSummaryRow,
  type Weekday,
} from "@/types/attendance";

const LOCAL_EMPLOYEES_KEY = "vilfresh_demo_employees_v1";
const LOCAL_LOGS_KEY = "vilfresh_demo_logs_v1";
const LOCAL_EXCEPTION_LOGS_KEY = "vilfresh_demo_exception_logs_v1";
const LOCAL_NOTIFICATIONS_KEY = "vilfresh_demo_notifications_v1";
const LOCAL_SEEDED_KEY = "vilfresh_demo_seeded_v1";
const KIOSK_CACHE_EMPLOYEES_KEY = "vilfresh_kiosk_cached_employees_v1";
const KIOSK_OFFLINE_QUEUE_KEY = "vilfresh_kiosk_offline_queue_v1";
const KIOSK_OFFLINE_FAILED_KEY = "vilfresh_kiosk_offline_failed_v1";
const KIOSK_RECENT_PUNCHES_KEY = "vilfresh_kiosk_recent_punches_v1";

interface KioskRecentPunchState {
  employee_id: string;
  date: string;
  state: "checked_in" | "completed";
  at: string;
}

function getRecentKioskPunchMap(): Record<string, KioskRecentPunchState> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(KIOSK_RECENT_PUNCHES_KEY);
    return raw ? (JSON.parse(raw) as Record<string, KioskRecentPunchState>) : {};
  } catch {
    return {};
  }
}

function setRecentKioskPunchState(
  employeeId: string,
  date: string,
  state: "checked_in" | "completed",
  at: string
): void {
  if (typeof window === "undefined") return;
  try {
    const map = getRecentKioskPunchMap();
    const yesterday = addDaysToIsoDate(date, -1);
    for (const [k, v] of Object.entries(map)) {
      if (v.date < yesterday) delete map[k];
    }
    map[employeeId] = { employee_id: employeeId, date, state, at };
    window.localStorage.setItem(KIOSK_RECENT_PUNCHES_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export interface OfflineKioskCheckIn {
  id: string;
  employee_id: string;
  employee_name: string;
  employee_code: string;
  confidence: number;
  location?: GeoLocationData | null;
  recorded_at: string;
}

export interface FailedOfflineCheckIn extends OfflineKioskCheckIn {
  error: string;
  failed_at: string;
}

export function getWeekdayForIsoDate(isoDate: string): Weekday {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  const map: Weekday[] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return map[dt.getDay()];
}

export function getOfflineQueue(): OfflineKioskCheckIn[] {
  return readLocal<OfflineKioskCheckIn>(KIOSK_OFFLINE_QUEUE_KEY);
}

export function getFailedOfflineQueue(): FailedOfflineCheckIn[] {
  return readLocal<FailedOfflineCheckIn>(KIOSK_OFFLINE_FAILED_KEY);
}

export function clearFailedOfflineQueue(): void {
  writeLocal(KIOSK_OFFLINE_FAILED_KEY, []);
}

export function enqueueOfflineCheckIn(item: OfflineKioskCheckIn): boolean {
  const existing = getOfflineQueue();
  const itemTs = new Date(item.recorded_at).getTime();
  // Deduplicate rapid offline scans for the same employee within 5 minutes
  const duplicate = existing.some(
    (q) =>
      q.employee_id === item.employee_id &&
      Math.abs(itemTs - new Date(q.recorded_at).getTime()) < 5 * 60 * 1000
  );
  if (duplicate) return false;
  writeLocal(KIOSK_OFFLINE_QUEUE_KEY, [...existing, item]);
  return true;
}

function isLikelyNetworkError(err: unknown): boolean {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    err.name === "TypeError" ||
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("load failed") ||
    msg.includes("network request failed")
  );
}

export async function listKioskEmployees(deviceToken: string): Promise<Employee[]> {
  const supabase = getSupabaseClient();
  if (!supabase) return [];

  try {
    const { data, error } = await supabase.rpc("kiosk_get_active_employees", {
      p_token: deviceToken,
    });
    if (error) throw new Error(error.message);
    const normalized = ((data ?? []) as Employee[]).map(normalizeEmployee);
    writeLocal(KIOSK_CACHE_EMPLOYEES_KEY, normalized);
    return normalized;
  } catch (err) {
    // Offline resilience: fall back to last cached employee vectors if network dropped
    const cached = readLocal<Employee>(KIOSK_CACHE_EMPLOYEES_KEY);
    if (cached.length > 0 && typeof navigator !== "undefined" && !navigator.onLine) {
      return cached.map(normalizeEmployee);
    }
    throw err;
  }
}

export async function recordKioskAttendanceViaRpc(
  deviceToken: string,
  employee: Employee,
  confidenceScore: number,
  location?: GeoLocationData | null,
  recordedAt?: string
): Promise<AttendanceActionResult> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    throw new Error("Supabase is not configured.");
  }

  const timestamp = recordedAt || new Date().toISOString();
  const punchDateIst = getIstDateString(new Date(timestamp));

  const queueOffline = (): AttendanceActionResult => {
    const queue = getOfflineQueue();
    const itemTs = new Date(timestamp).getTime();
    const recentQueued = queue.some(
      (q) =>
        q.employee_id === employee.id &&
        Math.abs(itemTs - new Date(q.recorded_at).getTime()) < 5 * 60 * 1000
    );
    if (recentQueued) {
      return {
        action: "cooldown",
        message: `${employee.full_name} already scanned offline recently.`,
      };
    }

    const recentOnline = getRecentKioskPunchMap()[employee.id];
    const yesterdayIst = addDaysToIsoDate(punchDateIst, -1);
    const hasOnlineOpenCheckIn =
      recentOnline?.state === "checked_in" &&
      (recentOnline.date === punchDateIst ||
        (recentOnline.date === yesterdayIst &&
          itemTs - new Date(recentOnline.at).getTime() <= 18 * 3600 * 1000));
    const hasOnlineCompleted =
      recentOnline?.state === "completed" && recentOnline.date === punchDateIst;

    const queuedSameShiftCount = queue.filter((q) => {
      const qDate = getIstDateString(new Date(q.recorded_at));
      return (
        q.employee_id === employee.id &&
        (qDate === punchDateIst ||
          (qDate === yesterdayIst &&
            itemTs - new Date(q.recorded_at).getTime() <= 18 * 3600 * 1000))
      );
    }).length;

    const totalPunches =
      (hasOnlineCompleted ? 2 : hasOnlineOpenCheckIn ? 1 : 0) +
      queuedSameShiftCount;

    if (totalPunches >= 2) {
      return {
        action: "already_completed",
        message: `${employee.full_name} already has Check-In & Check-Out recorded/queued for this shift.`,
      };
    }

    const isCheckOut = totalPunches === 1;
    const added = enqueueOfflineCheckIn({
      id: crypto.randomUUID(),
      employee_id: employee.id,
      employee_name: employee.full_name,
      employee_code: employee.employee_code,
      confidence: confidenceScore,
      location: location ?? null,
      recorded_at: timestamp,
    });
    if (!added) {
      return {
        action: "cooldown",
        message: `${employee.full_name} already scanned offline recently.`,
      };
    }
    return {
      action: isCheckOut ? "check_out" : "check_in",
      message: isCheckOut
        ? `Saved offline check-out for ${employee.full_name} — will auto-sync when online.`
        : `Saved offline check-in for ${employee.full_name} — will auto-sync when online.`,
    };
  };

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return queueOffline();
  }

  let data: unknown;
  try {
    const result = await supabase.rpc("kiosk_record_attendance", {
      p_token: deviceToken,
      p_employee_id: employee.id,
      p_confidence: Number(confidenceScore.toFixed(3)),
      p_latitude: location?.latitude ?? null,
      p_longitude: location?.longitude ?? null,
      p_accuracy: location?.accuracy ?? null,
      p_location_label: location?.label ?? null,
      p_recorded_at: timestamp,
    });
    if (result.error) throw new Error(result.error.message);
    data = result.data;
  } catch (err) {
    if (isLikelyNetworkError(err)) {
      return queueOffline();
    }
    throw err;
  }

  const res = data as {
    action: AttendanceActionResult["action"];
    status?: string;
    late_minutes?: number;
    message: string;
  };

  if (res.action === "check_in") {
    setRecentKioskPunchState(employee.id, punchDateIst, "checked_in", timestamp);
  } else if (res.action === "check_out" || res.action === "already_completed") {
    setRecentKioskPunchState(employee.id, punchDateIst, "completed", timestamp);
  }

  if (res.action === "check_in" && res.status === "late" && typeof window !== "undefined") {
    void dispatchPushAlert({
      eventType: "late_alert",
      title: `Late Arrival · ${employee.full_name}`,
      body: res.message,
      url: "/logbook",
      employeeId: employee.id,
      kioskToken: deviceToken,
    });
  }

  return {
    action: res.action,
    message: res.message,
  };
}

export async function syncOfflineKioskQueue(
  deviceToken: string
): Promise<{
  synced: number;
  remaining: number;
  failed: number;
  failedItems: FailedOfflineCheckIn[];
}> {
  const queue = getOfflineQueue();
  const deadLetter = getFailedOfflineQueue();
  if (queue.length === 0) {
    return {
      synced: 0,
      remaining: 0,
      failed: deadLetter.length,
      failedItems: deadLetter,
    };
  }

  let synced = 0;
  const remaining: OfflineKioskCheckIn[] = [];

  for (const item of queue) {
    try {
      const supabase = getSupabaseClient();
      if (!supabase) throw new Error("No client");
      const { data, error } = await supabase.rpc("kiosk_record_attendance", {
        p_token: deviceToken,
        p_employee_id: item.employee_id,
        p_confidence: Number(item.confidence.toFixed(3)),
        p_latitude: item.location?.latitude ?? null,
        p_longitude: item.location?.longitude ?? null,
        p_accuracy: item.location?.accuracy ?? null,
        p_location_label: item.location?.label ?? null,
        p_recorded_at: item.recorded_at,
      });
      if (error) {
        const msg = error.message || "Sync rejected";
        if (
          msg.toLowerCase().includes("sync window") ||
          msg.toLowerCase().includes("not found")
        ) {
          deadLetter.push({
            ...item,
            error: msg,
            failed_at: new Date().toISOString(),
          });
          continue;
        }
        throw error;
      }
      const res = data as { action?: string; status?: string; message?: string } | null;
      if (res?.action === "already_completed" || res?.action === "cooldown") {
        deadLetter.push({
          ...item,
          error: res.message || `Offline punch skipped (${res.action}).`,
          failed_at: new Date().toISOString(),
        });
        continue;
      }
      synced += 1;
      if (res?.action === "check_in" && res?.status === "late" && typeof window !== "undefined") {
        void dispatchPushAlert({
          eventType: "late_alert",
          title: `Late Arrival (Synced) · ${item.employee_name}`,
          body: res.message || `${item.employee_name} checked in late offline.`,
          url: "/logbook",
          employeeId: item.employee_id,
          kioskToken: deviceToken,
        });
      }
    } catch (err) {
      if (isLikelyNetworkError(err)) {
        remaining.push(item);
      } else {
        deadLetter.push({
          ...item,
          error: err instanceof Error ? err.message : "Sync failed",
          failed_at: new Date().toISOString(),
        });
      }
    }
  }

  const trimmedDeadLetter = deadLetter.slice(-50);
  writeLocal(KIOSK_OFFLINE_QUEUE_KEY, remaining);
  writeLocal(KIOSK_OFFLINE_FAILED_KEY, trimmedDeadLetter);
  return {
    synced,
    remaining: remaining.length,
    failed: trimmedDeadLetter.length,
    failedItems: trimmedDeadLetter,
  };
}

export async function listAttendanceRange(
  startDate: string,
  endDate: string
): Promise<AttendanceLog[]> {
  const supabase = getSupabaseClient();
  if (!supabase) return [];
  const pageSize = 1000;
  let from = 0;
  const all: AttendanceLog[] = [];

  while (from < 50000) {
    const { data, error } = await supabase
      .from("attendance_logs")
      .select(
        "*, employee:employees(employee_code, full_name, department, hub_location)"
      )
      .gte("attendance_date", startDate)
      .lte("attendance_date", endDate)
      .order("attendance_date", { ascending: false })
      .order("check_in_at", { ascending: false })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const batch = (data ?? []) as AttendanceLog[];
    all.push(...batch);
    if (batch.length < pageSize) break;
    from += pageSize;
  }

  return all;
}

// Minimum time (ms) between check-in and check-out to prevent accidental double-scans
const CHECKOUT_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes
// Default grace window (minutes) after scheduled shift_start before marking Late
const DEFAULT_LATE_GRACE_MINUTES = 15;

export async function fetchLateGraceMinutes(): Promise<number> {
  try {
    const settings = await getAppSettings();
    return Number.isFinite(settings.late_grace_minutes)
      ? settings.late_grace_minutes
      : DEFAULT_LATE_GRACE_MINUTES;
  } catch {
    return DEFAULT_LATE_GRACE_MINUTES;
  }
}

function getTodayDateString(): string {
  return getIstDateString();
}

function makeTodayIso(hours: number, minutes: number): string {
  const d = new Date();
  d.setHours(hours, minutes, 0, 0);
  return d.toISOString();
}

function normalizePhone(raw: string): string {
  return raw.replace(/\D/g, "").slice(-10);
}

function formatClock(timeStr: string): string {
  const [h = 6, m = 0] = timeStr.split(":").map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function computeLateness(
  shiftStart: string,
  graceMinutes = DEFAULT_LATE_GRACE_MINUTES,
  referenceDate?: Date,
  exempt = false
): {
  status: AttendanceStatus;
  lateMinutes: number;
} {
  if (exempt || graceMinutes < 0) {
    return { status: "present", lateMinutes: 0 };
  }
  const ref = referenceDate ?? new Date();
  const [hours = 6, minutes = 0] = shiftStart.split(":").map(Number);
  const hhmm = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
  const istDateStr = getIstDateString(ref);
  let scheduledMs = new Date(toIstIso(istDateStr, hhmm, false)).getTime();

  // Handle overnight shifts when checking in after midnight (e.g. 22:00 shift, 00:15 arrival)
  if (scheduledMs - ref.getTime() > 12 * 60 * 60 * 1000) {
    scheduledMs = new Date(
      toIstIso(addDaysToIsoDate(istDateStr, -1), hhmm, false)
    ).getTime();
  }

  const diffMins = Math.floor((ref.getTime() - scheduledMs) / 60000);
  if (diffMins > graceMinutes) {
    return { status: "late", lateMinutes: diffMins };
  }
  return { status: "present", lateMinutes: 0 };
}

export function ensureDemoSeeded(): void {
  if (typeof window === "undefined" || isSupabaseConfigured) return;
  if (window.localStorage.getItem(LOCAL_SEEDED_KEY)) return;

  const existingEmployees = readLocal<Employee>(LOCAL_EMPLOYEES_KEY);
  if (existingEmployees.length > 0) {
    window.localStorage.setItem(LOCAL_SEEDED_KEY, "1");
    return;
  }

  const today = getTodayDateString();
  const sampleEmployees: Employee[] = [
    {
      id: "demo-emp-101",
      employee_code: "VF-101",
      full_name: "Karthik Subramanian",
      email: "karthik@vilfresh.in",
      phone: "9876543210",
      department: "Delivery / VillagePreneur",
      hub_location: "Corporate Office",
      shift_start: "05:30:00",
      shift_end: "13:30:00",
      working_days: [...DEFAULT_WORKING_DAYS],
      face_descriptors: [],
      is_active: true,
      created_at: new Date().toISOString(),
    },
    {
      id: "demo-emp-102",
      employee_code: "VF-102",
      full_name: "Priya Darshini",
      email: "priya@vilfresh.in",
      phone: "9876543211",
      department: "Collection Hub",
      hub_location: "Milk Unit",
      shift_start: "06:00:00",
      shift_end: "14:00:00",
      working_days: [...DEFAULT_WORKING_DAYS],
      face_descriptors: [],
      is_active: true,
      created_at: new Date().toISOString(),
    },
  ];

  const sampleLogs: AttendanceLog[] = [
    {
      id: "demo-log-101",
      employee_id: "demo-emp-101",
      attendance_date: today,
      check_in_at: makeTodayIso(5, 24),
      check_out_at: makeTodayIso(11, 45),
      status: "present",
      late_minutes: 0,
      confidence_score: 0.94,
      hub_location: "Corporate Office",
      latitude: 11.0168,
      longitude: 76.9558,
      location_accuracy_m: 18,
      location_label: "Coimbatore, Tamil Nadu",
      entry_method: "face_kiosk",
      created_at: makeTodayIso(5, 24),
    },
  ];

  writeLocal(LOCAL_EMPLOYEES_KEY, sampleEmployees);
  writeLocal(LOCAL_LOGS_KEY, sampleLogs);
  window.localStorage.setItem(LOCAL_SEEDED_KEY, "1");
}

function readLocal<T>(key: string): T[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T[]) : [];
  } catch {
    return [];
  }
}

function writeLocal<T>(key: string, data: T[]): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(key, JSON.stringify(data));
}

function normalizeEmployee(raw: Employee): Employee {
  return {
    ...raw,
    shift_end: raw.shift_end || "14:00:00",
    working_days:
      Array.isArray(raw.working_days) && raw.working_days.length > 0
        ? raw.working_days
        : [...DEFAULT_WORKING_DAYS],
    late_alert_exempt: Boolean(raw.late_alert_exempt),
  };
}

export async function listEmployees(): Promise<Employee[]> {
  const supabase = getSupabaseClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("employees")
      .select("*")
      .eq("is_active", true)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return ((data ?? []) as Employee[]).map(normalizeEmployee);
  }
  ensureDemoSeeded();
  return readLocal<Employee>(LOCAL_EMPLOYEES_KEY)
    .filter((e) => e.is_active)
    .map(normalizeEmployee);
}

export async function authenticateEmployeeAccount(
  employeeCode: string,
  contact: string
): Promise<Employee> {
  const code = employeeCode.trim().toUpperCase();
  const contactTrimmed = contact.trim().toLowerCase();
  const contactDigits = normalizePhone(contact);

  if (!code || !contactTrimmed) {
    throw new Error(
      "Please enter both your Employee Code and registered Email or Phone."
    );
  }

  const supabase = getSupabaseClient();
  let employee: Employee | null = null;

  if (supabase) {
    const { data, error } = await supabase
      .from("employees")
      .select("*")
      .eq("employee_code", code)
      .eq("is_active", true)
      .maybeSingle();
    if (error) throw new Error(error.message);
    employee = data ? normalizeEmployee(data as Employee) : null;
  } else {
    ensureDemoSeeded();
    const found = readLocal<Employee>(LOCAL_EMPLOYEES_KEY).find(
      (e) => e.employee_code === code && e.is_active
    );
    employee = found ? normalizeEmployee(found) : null;
  }

  if (!employee) {
    throw new Error(`No active employee found with code "${code}".`);
  }

  const emailMatches =
    Boolean(employee.email) &&
    employee.email!.trim().toLowerCase() === contactTrimmed;
  const phoneMatches =
    Boolean(employee.phone) &&
    contactDigits.length >= 7 &&
    normalizePhone(employee.phone!) === contactDigits;

  if (!emailMatches && !phoneMatches) {
    throw new Error(
      "Email or phone number does not match this employee account."
    );
  }

  return employee;
}

export async function createEmployee(input: {
  employee_code: string;
  full_name: string;
  email?: string;
  phone?: string;
  department: string;
  hub_location: string;
  shift_start: string;
  shift_end: string;
  working_days: Weekday[];
  late_alert_exempt?: boolean;
  photo_url?: string | null;
  face_descriptors: number[][];
}): Promise<Employee> {
  const workingDays =
    input.working_days.length > 0 ? input.working_days : [...DEFAULT_WORKING_DAYS];
  const lateAlertExempt = Boolean(input.late_alert_exempt);
  const supabase = getSupabaseClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("employees")
      .insert({
        employee_code: input.employee_code.trim().toUpperCase(),
        full_name: input.full_name.trim(),
        email: input.email?.trim() || null,
        phone: input.phone?.trim() || null,
        department: input.department,
        hub_location: input.hub_location,
        shift_start: input.shift_start,
        shift_end: input.shift_end,
        working_days: workingDays,
        late_alert_exempt: lateAlertExempt,
        photo_url: input.photo_url ?? null,
        face_descriptors: input.face_descriptors,
        is_active: true,
      })
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return normalizeEmployee(data as Employee);
  }

  ensureDemoSeeded();
  const employees = readLocal<Employee>(LOCAL_EMPLOYEES_KEY);
  const code = input.employee_code.trim().toUpperCase();
  if (employees.some((e) => e.employee_code === code && e.is_active)) {
    throw new Error(`Employee code ${code} already exists.`);
  }
  const created: Employee = {
    id: crypto.randomUUID(),
    employee_code: code,
    full_name: input.full_name.trim(),
    email: input.email?.trim() || null,
    phone: input.phone?.trim() || null,
    department: input.department,
    hub_location: input.hub_location,
    shift_start: input.shift_start,
    shift_end: input.shift_end,
    working_days: workingDays,
    late_alert_exempt: lateAlertExempt,
    face_descriptors: input.face_descriptors,
    is_active: true,
    created_at: new Date().toISOString(),
  };
  writeLocal(LOCAL_EMPLOYEES_KEY, [created, ...employees]);
  return created;
}

export async function updateEmployeeSchedule(
  employeeId: string,
  schedule: {
    shift_start: string;
    shift_end: string;
    working_days: Weekday[];
  }
): Promise<Employee> {
  const workingDays =
    schedule.working_days.length > 0
      ? schedule.working_days
      : [...DEFAULT_WORKING_DAYS];
  const supabase = getSupabaseClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("employees")
      .update({
        shift_start: schedule.shift_start,
        shift_end: schedule.shift_end,
        working_days: workingDays,
      })
      .eq("id", employeeId)
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return normalizeEmployee(data as Employee);
  }

  const employees = readLocal<Employee>(LOCAL_EMPLOYEES_KEY);
  let updatedEmp: Employee | null = null;
  const next = employees.map((e) => {
    if (e.id !== employeeId) return e;
    updatedEmp = {
      ...e,
      shift_start: schedule.shift_start,
      shift_end: schedule.shift_end,
      working_days: workingDays,
    };
    return updatedEmp;
  });
  writeLocal(LOCAL_EMPLOYEES_KEY, next);
  if (!updatedEmp) throw new Error("Employee not found.");
  return updatedEmp;
}

export async function updateEmployeeProfile(
  employeeId: string,
  input: {
    full_name?: string;
    email?: string | null;
    phone?: string | null;
    department?: string;
    hub_location?: string;
    shift_start?: string;
    shift_end?: string;
    working_days?: Weekday[];
    late_alert_exempt?: boolean;
    photo_url?: string | null;
    face_descriptors?: number[][];
  }
): Promise<Employee> {
  const payload: Record<string, unknown> = {};
  if (input.full_name !== undefined) payload.full_name = input.full_name.trim();
  if (input.email !== undefined) {
    payload.email = input.email ? input.email.trim().toLowerCase() : null;
  }
  if (input.phone !== undefined) {
    payload.phone = input.phone ? input.phone.trim() : null;
  }
  if (input.department !== undefined) payload.department = input.department;
  if (input.hub_location !== undefined) {
    payload.hub_location = input.hub_location.trim();
  }
  if (input.shift_start !== undefined) payload.shift_start = input.shift_start;
  if (input.shift_end !== undefined) payload.shift_end = input.shift_end;
  if (input.working_days !== undefined) {
    payload.working_days =
      input.working_days.length > 0
        ? input.working_days
        : [...DEFAULT_WORKING_DAYS];
  }
  if (input.late_alert_exempt !== undefined) {
    payload.late_alert_exempt = Boolean(input.late_alert_exempt);
  }
  if (input.photo_url !== undefined) {
    payload.photo_url = input.photo_url;
  }
  if (input.face_descriptors !== undefined) {
    payload.face_descriptors = input.face_descriptors;
  }

  const supabase = getSupabaseClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("employees")
      .update(payload)
      .eq("id", employeeId)
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    const updated = normalizeEmployee(data as Employee);

    if (input.email && input.email.trim()) {
      try {
        await createAccountInvite({
          email: input.email.trim(),
          full_name: updated.full_name,
          role: "employee",
          employee_id: updated.id,
        });
      } catch {
        // Non-fatal if invite already exists or email already linked
      }
    }

    await recordAuditEntry(
      input.face_descriptors ? "rescan_employee_face" : "edit_employee",
      `${updated.full_name} (${updated.employee_code})`,
      {
        updated_fields: Object.keys(payload),
      }
    );

    return updated;
  }

  const employees = readLocal<Employee>(LOCAL_EMPLOYEES_KEY);
  let updatedEmp: Employee | null = null;
  const next = employees.map((e) => {
    if (e.id !== employeeId) return e;
    updatedEmp = normalizeEmployee({
      ...e,
      ...payload,
    } as Employee);
    return updatedEmp;
  });
  writeLocal(LOCAL_EMPLOYEES_KEY, next);
  if (!updatedEmp) throw new Error("Employee not found.");
  return updatedEmp;
}

export async function deactivateEmployee(id: string): Promise<void> {
  const supabase = getSupabaseClient();
  if (supabase) {
    const { error: rpcError } = await supabase.rpc(
      "staff_deactivate_employee",
      { p_employee_id: id }
    );
    if (!rpcError) return;
    const msg = (rpcError.message || "").toLowerCase();
    const isMissingRpc =
      rpcError.code === "42883" ||
      rpcError.code === "PGRST202" ||
      msg.includes("could not find the function");
    if (!isMissingRpc) {
      throw new Error(rpcError.message);
    }
    // Fallback only if migration has not yet been applied
    const { error } = await supabase
      .from("employees")
      .update({ is_active: false, face_descriptors: [] })
      .eq("id", id);
    if (error) throw new Error(error.message);
    await recordAuditEntry("deactivate_employee", id, { fallback: true });
    return;
  }
  const employees = readLocal<Employee>(LOCAL_EMPLOYEES_KEY).map((e) =>
    e.id === id ? { ...e, is_active: false, face_descriptors: [] } : e
  );
  writeLocal(LOCAL_EMPLOYEES_KEY, employees);
}

// ============================================================================
// Late Arrival Notifications
// ============================================================================

async function createLateNotification(
  employee: Employee,
  lateMinutes: number,
  checkInIso: string,
  isRemote: boolean,
  extra?: { locationLabel?: string; reason?: string }
): Promise<void> {
  const checkInClock = new Date(checkInIso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  const scheduledClock = formatClock(employee.shift_start);
  const recipient = employee.email || employee.phone || employee.employee_code;
  const remoteDetail = isRemote
    ? ` via Remote Check-In${extra?.locationLabel ? ` at ${extra.locationLabel}` : ""}${
        extra?.reason ? ` (${extra.reason})` : ""
      }`
    : "";
  const message = `${employee.full_name} (${employee.employee_code}) checked in ${lateMinutes} min late at ${checkInClock} (scheduled ${scheduledClock})${remoteDetail}.`;

  const supabase = getSupabaseClient();
  if (supabase) {
    await supabase.from("notification_logs").insert({
      employee_id: employee.id,
      channel: "push",
      recipient,
      event_type: "late_alert",
      message,
      status: "sent",
      is_read: false,
    });
    // Fire background Web Push to Owner/Admin devices and the employee's own device
    if (typeof window !== "undefined") {
      void dispatchPushAlert({
        eventType: "late_alert",
        title: `Late Arrival · ${employee.full_name}`,
        body: message,
        url: "/logbook",
        employeeId: employee.id,
      });
    }
    return;
  }

  const current = readLocal<NotificationLog>(LOCAL_NOTIFICATIONS_KEY);
  const item: NotificationLog = {
    id: crypto.randomUUID(),
    employee_id: employee.id,
    channel: "in_app",
    recipient,
    event_type: "late_alert",
    message,
    status: "sent",
    is_read: false,
    created_at: new Date().toISOString(),
  };
  writeLocal(LOCAL_NOTIFICATIONS_KEY, [item, ...current]);
}

export async function listNotifications(
  employeeId?: string
): Promise<NotificationLog[]> {
  const supabase = getSupabaseClient();
  if (supabase) {
    let query = supabase
      .from("notification_logs")
      .select("*, employee:employees(employee_code, full_name)")
      .order("created_at", { ascending: false })
      .limit(50);

    if (employeeId) {
      query = query.eq("employee_id", employeeId);
    }

    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return (data ?? []) as NotificationLog[];
  }

  const items = readLocal<NotificationLog>(LOCAL_NOTIFICATIONS_KEY);
  return employeeId ? items.filter((n) => n.employee_id === employeeId) : items;
}

export async function markNotificationRead(id: string): Promise<void> {
  const supabase = getSupabaseClient();
  if (supabase) {
    const { error: rpcError } = await supabase.rpc(
      "mark_my_notification_read",
      { p_id: id }
    );
    if (rpcError) {
      const { error } = await supabase
        .from("notification_logs")
        .update({ is_read: true })
        .eq("id", id);
      if (error) throw new Error(error.message);
    }
    return;
  }
  const items = readLocal<NotificationLog>(LOCAL_NOTIFICATIONS_KEY).map((n) =>
    n.id === id ? { ...n, is_read: true } : n
  );
  writeLocal(LOCAL_NOTIFICATIONS_KEY, items);
}

export async function markAllNotificationsRead(
  employeeId?: string
): Promise<void> {
  const supabase = getSupabaseClient();
  if (supabase) {
    let query = supabase
      .from("notification_logs")
      .update({ is_read: true })
      .eq("is_read", false);
    if (employeeId) {
      query = query.eq("employee_id", employeeId);
    }
    const { error } = await query;
    if (error) throw new Error(error.message);
    return;
  }
  const items = readLocal<NotificationLog>(LOCAL_NOTIFICATIONS_KEY).map((n) =>
    !employeeId || n.employee_id === employeeId ? { ...n, is_read: true } : n
  );
  writeLocal(LOCAL_NOTIFICATIONS_KEY, items);
}

// ============================================================================
// Employee Late Track Record (for Admin/Owner full view & Employee own view)
// ============================================================================

export async function listEmployeeLateRecords(
  onlyEmployeeId?: string
): Promise<EmployeeLateRecord[]> {
  const supabase = getSupabaseClient();
  if (supabase) {
    const { data: rpcData, error: rpcError } = await supabase.rpc(
      "get_employee_late_records",
      { p_only_employee_id: onlyEmployeeId ?? null }
    );
    if (!rpcError && Array.isArray(rpcData)) {
      return (rpcData as Array<{
        id: string;
        employee_code: string;
        full_name: string;
        email?: string | null;
        phone?: string | null;
        department: string;
        hub_location: string;
        shift_start: string;
        shift_end: string;
        working_days: Weekday[];
        late_alert_exempt: boolean;
        photo_url?: string | null;
        is_active: boolean;
        created_at: string;
        has_face_scan: boolean;
        face_sample_count: number;
        total_check_ins: number;
        on_time_count: number;
        late_count: number;
        total_late_minutes: number;
        punctuality_pct: number;
      }>).map((row) => ({
        employee: normalizeEmployee({
          id: row.id,
          employee_code: row.employee_code,
          full_name: row.full_name,
          email: row.email,
          phone: row.phone,
          department: row.department,
          hub_location: row.hub_location,
          shift_start: row.shift_start,
          shift_end: row.shift_end,
          working_days: row.working_days,
          late_alert_exempt: row.late_alert_exempt,
          photo_url: row.photo_url ?? null,
          face_descriptors: [],
          has_face_scan: Boolean(row.has_face_scan),
          face_sample_count: Number(row.face_sample_count ?? 0),
          is_active: row.is_active,
          created_at: row.created_at,
        }),
        totalCheckIns: Number(row.total_check_ins ?? 0),
        onTimeCount: Number(row.on_time_count ?? 0),
        lateCount: Number(row.late_count ?? 0),
        totalLateMinutes: Number(row.total_late_minutes ?? 0),
        punctualityPct: Number(row.punctuality_pct ?? 100),
      }));
    }

    // Fallback query (approved exceptions only, excludes face_descriptors if not needed)
    let empQuery = supabase
      .from("employees")
      .select("*")
      .eq("is_active", true)
      .order("full_name", { ascending: true });
    if (onlyEmployeeId) {
      empQuery = empQuery.eq("id", onlyEmployeeId);
    }

    let nQuery = supabase
      .from("attendance_logs")
      .select("employee_id, status, late_minutes");
    let eQuery = supabase
      .from("exception_attendance_logs")
      .select("employee_id, status, late_minutes")
      .eq("approval_status", "approved");

    if (onlyEmployeeId) {
      nQuery = nQuery.eq("employee_id", onlyEmployeeId);
      eQuery = eQuery.eq("employee_id", onlyEmployeeId);
    }

    const [empRes, nRes, eRes] = await Promise.all([empQuery, nQuery, eQuery]);
    if (empRes.error) throw new Error(empRes.error.message);
    const employees = ((empRes.data ?? []) as Employee[]).map((emp) => ({
      ...normalizeEmployee(emp),
      has_face_scan: Boolean(emp.face_descriptors && emp.face_descriptors.length > 0),
      face_sample_count: emp.face_descriptors?.length ?? 0,
    }));
    const combined = [
      ...((nRes.data ?? []) as Array<{ employee_id: string; status: string; late_minutes?: number }>),
      ...((eRes.data ?? []) as Array<{ employee_id: string; status: string; late_minutes?: number }>),
    ];

    return employees.map((emp) => {
      const empLogs = combined.filter((l) => l.employee_id === emp.id);
      const totalCheckIns = empLogs.length;
      const lateLogs = empLogs.filter((l) => l.status === "late");
      const lateCount = lateLogs.length;
      const onTimeCount = totalCheckIns - lateCount;
      const totalLateMinutes = lateLogs.reduce(
        (sum, l) => sum + (l.late_minutes ?? 0),
        0
      );
      const punctualityPct =
        totalCheckIns === 0
          ? 100
          : Math.round((onTimeCount / totalCheckIns) * 100);
      return {
        employee: emp,
        totalCheckIns,
        onTimeCount,
        lateCount,
        totalLateMinutes,
        punctualityPct,
      };
    });
  }

  const employees = (await listEmployees()).filter(
    (e) => !onlyEmployeeId || e.id === onlyEmployeeId
  );
  const normalLogs = readLocal<AttendanceLog>(LOCAL_LOGS_KEY);
  const exceptionLogs = readLocal<ExceptionAttendanceLog>(
    LOCAL_EXCEPTION_LOGS_KEY
  ).filter((l) => l.approval_status === "approved");
  const allCombined = [...normalLogs, ...exceptionLogs];

  return employees.map((emp) => {
    const empLogs = allCombined.filter((l) => l.employee_id === emp.id);
    const totalCheckIns = empLogs.length;
    const lateLogs = empLogs.filter((l) => l.status === "late");
    const lateCount = lateLogs.length;
    const onTimeCount = totalCheckIns - lateCount;
    const totalLateMinutes = lateLogs.reduce(
      (sum, l) => sum + (l.late_minutes ?? 0),
      0
    );
    const punctualityPct =
      totalCheckIns === 0 ? 100 : Math.round((onTimeCount / totalCheckIns) * 100);

    return {
      employee: {
        ...emp,
        has_face_scan: Boolean(emp.face_descriptors && emp.face_descriptors.length > 0),
        face_sample_count: emp.face_descriptors?.length ?? 0,
      },
      totalCheckIns,
      onTimeCount,
      lateCount,
      totalLateMinutes,
      punctualityPct,
    };
  });
}

// ============================================================================
// Normal Attendance Logs (Kiosk)
// ============================================================================

export async function listAttendanceLogs(
  date?: string
): Promise<AttendanceLog[]> {
  const targetDate = date || getTodayDateString();
  const supabase = getSupabaseClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("attendance_logs")
      .select(
        "*, employee:employees(employee_code, full_name, department, hub_location, photo_url)"
      )
      .eq("attendance_date", targetDate)
      .order("check_in_at", { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []) as AttendanceLog[];
  }

  ensureDemoSeeded();
  const employees = readLocal<Employee>(LOCAL_EMPLOYEES_KEY);
  const byId = new Map(employees.map((e) => [e.id, e]));
  return readLocal<AttendanceLog>(LOCAL_LOGS_KEY)
    .filter((log) => log.attendance_date === targetDate)
    .sort((a, b) => b.check_in_at.localeCompare(a.check_in_at))
    .map((log) => {
      const emp = byId.get(log.employee_id);
      return {
        ...log,
        employee: emp
          ? {
              employee_code: emp.employee_code,
              full_name: emp.full_name,
              department: emp.department,
              hub_location: emp.hub_location,
              photo_url: emp.photo_url ?? null,
            }
          : undefined,
      };
    });
}

export async function recordFaceAttendance(
  employee: Employee,
  confidenceScore: number,
  location?: GeoLocationData | null
): Promise<AttendanceActionResult> {
  const today = getTodayDateString();
  const yesterday = addDaysToIsoDate(today, -1);
  const nowIso = new Date().toISOString();
  const supabase = getSupabaseClient();

  if (supabase) {
    const { data: existing, error: fetchError } = await supabase
      .from("attendance_logs")
      .select("*")
      .eq("employee_id", employee.id)
      .eq("attendance_date", today)
      .maybeSingle();

    if (fetchError) throw new Error(fetchError.message);

    if (!existing) {
      // Support overnight shift checkout from yesterday (within 18h window)
      const { data: openYesterday, error: yestError } = await supabase
        .from("attendance_logs")
        .select("*")
        .eq("employee_id", employee.id)
        .eq("attendance_date", yesterday)
        .is("check_out_at", null)
        .maybeSingle();
      if (yestError) throw new Error(yestError.message);

      if (
        openYesterday &&
        Date.now() - new Date(openYesterday.check_in_at).getTime() <=
          18 * 3600 * 1000
      ) {
        const elapsedMs =
          Date.now() - new Date(openYesterday.check_in_at).getTime();
        if (elapsedMs < CHECKOUT_COOLDOWN_MS) {
          const minsLeft = Math.ceil(
            (CHECKOUT_COOLDOWN_MS - elapsedMs) / 60000
          );
          return {
            action: "cooldown",
            log: openYesterday as AttendanceLog,
            message: `${employee.full_name} already checked in. Check-out unlocks in ~${minsLeft} min.`,
          };
        }
        const { data: updatedYest, error: updateYestError } = await supabase
          .from("attendance_logs")
          .update({ check_out_at: nowIso })
          .eq("id", openYesterday.id)
          .is("check_out_at", null)
          .select("*")
          .single();
        if (updateYestError) throw new Error(updateYestError.message);
        return {
          action: "check_out",
          log: updatedYest as AttendanceLog,
          message: `Checked out ${employee.full_name}. Have a great day!`,
        };
      }

      const graceMins = await fetchLateGraceMinutes();
      const isExempt = Boolean(employee.late_alert_exempt);
      const { status, lateMinutes } = computeLateness(
        employee.shift_start,
        graceMins,
        undefined,
        isExempt
      );
      const { data: inserted, error: insertError } = await supabase
        .from("attendance_logs")
        .insert({
          employee_id: employee.id,
          attendance_date: today,
          check_in_at: nowIso,
          status,
          late_minutes: lateMinutes,
          confidence_score: Number(confidenceScore.toFixed(3)),
          hub_location: employee.hub_location,
          latitude: location?.latitude ?? null,
          longitude: location?.longitude ?? null,
          location_accuracy_m: location?.accuracy ?? null,
          location_label: location?.label ?? null,
          entry_method: "face_kiosk",
        })
        .select("*")
        .single();
      if (insertError) throw new Error(insertError.message);

      if (status === "late") {
        await createLateNotification(employee, lateMinutes, nowIso, false);
      }

      return {
        action: "check_in",
        log: inserted as AttendanceLog,
        message:
          status === "late"
            ? `Checked in ${employee.full_name} (${lateMinutes} min late — alert sent)`
            : isExempt || graceMins < 0
            ? `Checked in ${employee.full_name}`
            : `Checked in ${employee.full_name} (On Time)`,
      };
    }

    if (existing.check_out_at) {
      return {
        action: "already_completed",
        log: existing as AttendanceLog,
        message: `${employee.full_name} already completed Check-In & Check-Out today.`,
      };
    }

    const elapsedMs = Date.now() - new Date(existing.check_in_at).getTime();
    if (elapsedMs < CHECKOUT_COOLDOWN_MS) {
      const minsLeft = Math.ceil((CHECKOUT_COOLDOWN_MS - elapsedMs) / 60000);
      return {
        action: "cooldown",
        log: existing as AttendanceLog,
        message: `${employee.full_name} already checked in. Check-out unlocks in ~${minsLeft} min.`,
      };
    }

    const { data: updated, error: updateError } = await supabase
      .from("attendance_logs")
      .update({ check_out_at: nowIso })
      .eq("id", existing.id)
      .is("check_out_at", null)
      .select("*")
      .single();
    if (updateError) throw new Error(updateError.message);

    return {
      action: "check_out",
      log: updated as AttendanceLog,
      message: `Checked out ${employee.full_name}. Have a great day!`,
    };
  }

  // Local Demo Fallback
  const logs = readLocal<AttendanceLog>(LOCAL_LOGS_KEY);
  let existingIndex = logs.findIndex(
    (l) => l.employee_id === employee.id && l.attendance_date === today
  );

  if (existingIndex === -1) {
    const yestIndex = logs.findIndex(
      (l) =>
        l.employee_id === employee.id &&
        l.attendance_date === yesterday &&
        !l.check_out_at &&
        Date.now() - new Date(l.check_in_at).getTime() <= 18 * 3600 * 1000
    );
    if (yestIndex !== -1) {
      existingIndex = yestIndex;
    }
  }

  if (existingIndex === -1) {
    const graceMins = await fetchLateGraceMinutes();
    const isExempt = Boolean(employee.late_alert_exempt);
    const { status, lateMinutes } = computeLateness(
      employee.shift_start,
      graceMins,
      undefined,
      isExempt
    );
    const created: AttendanceLog = {
      id: crypto.randomUUID(),
      employee_id: employee.id,
      attendance_date: today,
      check_in_at: nowIso,
      check_out_at: null,
      status,
      late_minutes: lateMinutes,
      confidence_score: Number(confidenceScore.toFixed(3)),
      hub_location: employee.hub_location,
      latitude: location?.latitude ?? null,
      longitude: location?.longitude ?? null,
      location_accuracy_m: location?.accuracy ?? null,
      location_label: location?.label ?? null,
      entry_method: "face_kiosk",
      created_at: nowIso,
    };
    writeLocal(LOCAL_LOGS_KEY, [created, ...logs]);
    if (status === "late") {
      await createLateNotification(employee, lateMinutes, nowIso, false);
    }
    return {
      action: "check_in",
      log: created,
      message:
        status === "late"
          ? `Checked in ${employee.full_name} (${lateMinutes} min late — alert sent)`
          : isExempt || graceMins < 0
          ? `Checked in ${employee.full_name}`
          : `Checked in ${employee.full_name} (On Time)`,
    };
  }

  const existing = logs[existingIndex];
  if (existing.check_out_at) {
    return {
      action: "already_completed",
      log: existing,
      message: `${employee.full_name} already completed Check-In & Check-Out today.`,
    };
  }

  const elapsedMs = Date.now() - new Date(existing.check_in_at).getTime();
  if (elapsedMs < CHECKOUT_COOLDOWN_MS) {
    const minsLeft = Math.ceil((CHECKOUT_COOLDOWN_MS - elapsedMs) / 60000);
    return {
      action: "cooldown",
      log: existing,
      message: `${employee.full_name} already checked in. Check-out unlocks in ~${minsLeft} min.`,
    };
  }

  const updated: AttendanceLog = { ...existing, check_out_at: nowIso };
  logs[existingIndex] = updated;
  writeLocal(LOCAL_LOGS_KEY, logs);
  return {
    action: "check_out",
    log: updated,
    message: `Checked out ${employee.full_name}. Have a great day!`,
  };
}

// ============================================================================
// Remote / Field Exception Attendance
// ============================================================================

export async function listExceptionLogs(
  date?: string
): Promise<ExceptionAttendanceLog[]> {
  const targetDate = date || getTodayDateString();
  const supabase = getSupabaseClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("exception_attendance_logs")
      .select(
        "*, employee:employees(employee_code, full_name, department, hub_location, photo_url)"
      )
      .eq("attendance_date", targetDate)
      .order("check_in_at", { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []) as ExceptionAttendanceLog[];
  }

  const employees = readLocal<Employee>(LOCAL_EMPLOYEES_KEY);
  const byId = new Map(employees.map((e) => [e.id, e]));
  return readLocal<ExceptionAttendanceLog>(LOCAL_EXCEPTION_LOGS_KEY)
    .filter((log) => log.attendance_date === targetDate)
    .sort((a, b) => b.check_in_at.localeCompare(a.check_in_at))
    .map((log) => {
      const emp = byId.get(log.employee_id);
      return {
        ...log,
        employee: emp
          ? {
              employee_code: emp.employee_code,
              full_name: emp.full_name,
              department: emp.department,
              hub_location: emp.hub_location,
              photo_url: emp.photo_url ?? null,
            }
          : undefined,
      };
    });
}

export async function recordRemoteExceptionAttendance(
  employee: Employee,
  confidenceScore: number,
  location: GeoLocationData,
  reason: string
): Promise<AttendanceActionResult> {
  const today = getTodayDateString();
  const nowIso = new Date().toISOString();
  const cleanReason = reason.trim() || "Remote / Field Check-In";
  const supabase = getSupabaseClient();

  if (supabase) {
    // Prefer server-enforced RPC (prevents client clock spoofing & self-approval)
    const { data: rpcData, error: rpcError } = await supabase.rpc(
      "submit_remote_attendance",
      {
        p_confidence: Number(confidenceScore.toFixed(3)),
        p_latitude: location.latitude,
        p_longitude: location.longitude,
        p_accuracy: location.accuracy,
        p_location_label: location.label,
        p_reason: cleanReason,
      }
    );

    if (!rpcError && rpcData) {
      const res = rpcData as {
        action: AttendanceActionResult["action"];
        status?: string;
        late_minutes?: number;
        message: string;
      };
      if (res.action === "check_in" && typeof window !== "undefined") {
        if (res.status === "late") {
          void dispatchPushAlert({
            eventType: "late_alert",
            title: `Late Remote Check-In · ${employee.full_name}`,
            body: res.message,
            url: "/logbook",
            employeeId: employee.id,
          });
        } else {
          void dispatchPushAlert({
            eventType: "remote_exception",
            title: `Remote Check-In · ${employee.full_name}`,
            body: `${employee.full_name} (${employee.employee_code}) submitted a remote check-in at ${location.label}. Reason: ${cleanReason}`,
            url: "/logbook",
            employeeId: employee.id,
          });
        }
      }
      return { action: res.action, message: res.message };
    }

    if (
      rpcError &&
      !rpcError.message.toLowerCase().includes("submit_remote_attendance") &&
      !rpcError.message.toLowerCase().includes("could not find the function")
    ) {
      throw new Error(rpcError.message);
    }

    const { data: existing, error: fetchError } = await supabase
      .from("exception_attendance_logs")
      .select("*")
      .eq("employee_id", employee.id)
      .eq("attendance_date", today)
      .maybeSingle();

    if (fetchError) throw new Error(fetchError.message);

    if (!existing) {
      const graceMins = await fetchLateGraceMinutes();
      const { status, lateMinutes } = computeLateness(
        employee.shift_start,
        graceMins,
        undefined,
        Boolean(employee.late_alert_exempt)
      );
      const { data: inserted, error: insertError } = await supabase
        .from("exception_attendance_logs")
        .insert({
          employee_id: employee.id,
          attendance_date: today,
          check_in_at: nowIso,
          status,
          late_minutes: lateMinutes,
          confidence_score: Number(confidenceScore.toFixed(3)),
          latitude: location.latitude,
          longitude: location.longitude,
          location_accuracy_m: location.accuracy,
          location_label: location.label,
          reason: cleanReason,
          approval_status: "approved",
        })
        .select("*")
        .single();
      if (insertError) throw new Error(insertError.message);

      if (status === "late") {
        await createLateNotification(employee, lateMinutes, nowIso, true, {
          locationLabel: location.label,
          reason: cleanReason,
        });
      } else if (typeof window !== "undefined") {
        void dispatchPushAlert({
          eventType: "remote_exception",
          title: `Remote Check-In · ${employee.full_name}`,
          body: `${employee.full_name} (${employee.employee_code}) submitted a remote check-in at ${location.label}. Reason: ${cleanReason}`,
          url: "/logbook",
          employeeId: employee.id,
        });
      }

      return {
        action: "check_in",
        log: inserted as ExceptionAttendanceLog,
        message:
          status === "late"
            ? `Remote Check-In recorded (${lateMinutes} min late — alert sent)`
            : `Remote Exception Check-In recorded for ${employee.full_name}.`,
      };
    }

    if (existing.check_out_at) {
      return {
        action: "already_completed",
        log: existing as ExceptionAttendanceLog,
        message: `${employee.full_name} already completed Remote Check-In & Check-Out today.`,
      };
    }

    const elapsedMs = Date.now() - new Date(existing.check_in_at).getTime();
    if (elapsedMs < CHECKOUT_COOLDOWN_MS) {
      const minsLeft = Math.ceil((CHECKOUT_COOLDOWN_MS - elapsedMs) / 60000);
      return {
        action: "cooldown",
        log: existing as ExceptionAttendanceLog,
        message: `Already checked in remotely. Check-out unlocks in ~${minsLeft} min.`,
      };
    }

    const { data: updated, error: updateError } = await supabase
      .from("exception_attendance_logs")
      .update({ check_out_at: nowIso })
      .eq("id", existing.id)
      .select("*")
      .single();
    if (updateError) throw new Error(updateError.message);

    return {
      action: "check_out",
      log: updated as ExceptionAttendanceLog,
      message: `Remote Check-Out recorded for ${employee.full_name}.`,
    };
  }

  // Local Demo Fallback
  const logs = readLocal<ExceptionAttendanceLog>(LOCAL_EXCEPTION_LOGS_KEY);
  const existingIndex = logs.findIndex(
    (l) => l.employee_id === employee.id && l.attendance_date === today
  );

  if (existingIndex === -1) {
    const graceMins = await fetchLateGraceMinutes();
    const { status, lateMinutes } = computeLateness(
      employee.shift_start,
      graceMins,
      undefined,
      Boolean(employee.late_alert_exempt)
    );
    const created: ExceptionAttendanceLog = {
      id: crypto.randomUUID(),
      employee_id: employee.id,
      attendance_date: today,
      check_in_at: nowIso,
      check_out_at: null,
      status,
      late_minutes: lateMinutes,
      confidence_score: Number(confidenceScore.toFixed(3)),
      latitude: location.latitude,
      longitude: location.longitude,
      location_accuracy_m: location.accuracy,
      location_label: location.label,
      reason: cleanReason,
      approval_status: "approved",
      created_at: nowIso,
    };
    writeLocal(LOCAL_EXCEPTION_LOGS_KEY, [created, ...logs]);
    if (status === "late") {
      await createLateNotification(employee, lateMinutes, nowIso, true);
    }
    return {
      action: "check_in",
      log: created,
      message: `Remote Exception Check-In recorded for ${employee.full_name}.`,
    };
  }

  const existing = logs[existingIndex];
  if (existing.check_out_at) {
    return {
      action: "already_completed",
      log: existing,
      message: `${employee.full_name} already completed Remote Check-In & Check-Out today.`,
    };
  }

  const updated: ExceptionAttendanceLog = { ...existing, check_out_at: nowIso };
  logs[existingIndex] = updated;
  writeLocal(LOCAL_EXCEPTION_LOGS_KEY, logs);
  return {
    action: "check_out",
    log: updated,
    message: `Remote Check-Out recorded for ${employee.full_name}.`,
  };
}

export async function updateExceptionApproval(
  id: string,
  approval_status: ExceptionApprovalStatus
): Promise<void> {
  const supabase = getSupabaseClient();
  if (supabase) {
    const { error } = await supabase
      .from("exception_attendance_logs")
      .update({ approval_status })
      .eq("id", id);
    if (error) throw new Error(error.message);
    return;
  }

  const logs = readLocal<ExceptionAttendanceLog>(LOCAL_EXCEPTION_LOGS_KEY).map(
    (log) => (log.id === id ? { ...log, approval_status } : log)
  );
  writeLocal(LOCAL_EXCEPTION_LOGS_KEY, logs);
}

// ============================================================================
// Manual Attendance Entry / Correction (with Audit Trail)
// ============================================================================

export async function manualUpsertAttendanceLog(input: {
  logId?: string;
  employee: Employee;
  attendance_date: string;
  check_in_time: string; // HH:MM
  check_out_time?: string | null; // HH:MM
  next_day_checkout?: boolean;
  status_override?: AttendanceStatus | "auto";
  notes?: string;
}): Promise<AttendanceLog> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.attendance_date)) {
    throw new Error("Invalid attendance date format.");
  }
  const todayIst = getIstDateString();
  if (input.attendance_date > todayIst) {
    throw new Error("Cannot log or edit attendance for a future date.");
  }

  const checkInIso = toIstIso(input.attendance_date, input.check_in_time, false);
  const checkOutIso =
    input.check_out_time && input.check_out_time.trim()
      ? toIstIso(
          input.attendance_date,
          input.check_out_time,
          Boolean(input.next_day_checkout)
        )
      : null;

  const checkInMs = new Date(checkInIso).getTime();
  if (Number.isNaN(checkInMs)) {
    throw new Error("Invalid check-in time.");
  }
  if (checkOutIso) {
    const checkOutMs = new Date(checkOutIso).getTime();
    if (Number.isNaN(checkOutMs)) {
      throw new Error("Invalid check-out time.");
    }
    if (checkOutMs <= checkInMs) {
      throw new Error(
        "Check-out time must be after check-in time (enable Overnight +1 day for night shifts)."
      );
    }
    if ((checkOutMs - checkInMs) / 3600000 > 24) {
      throw new Error(
        "Shift duration cannot exceed 24 hours. Please verify check-in/check-out times and Overnight +1 day."
      );
    }
  }

  const graceMins = await fetchLateGraceMinutes();
  const computed = computeLateness(
    input.employee.shift_start,
    graceMins,
    new Date(checkInIso),
    Boolean(input.employee.late_alert_exempt)
  );
  const status: AttendanceStatus =
    input.status_override && input.status_override !== "auto"
      ? input.status_override
      : computed.status;
  const lateMinutes = status === "late" ? computed.lateMinutes : 0;
  const cleanNotes = input.notes?.trim() || null;

  const supabase = getSupabaseClient();
  if (!supabase) {
    throw new Error("Supabase is not configured.");
  }

  let saved: AttendanceLog;
  if (input.logId) {
    const { data, error } = await supabase
      .from("attendance_logs")
      .update({
        check_in_at: checkInIso,
        check_out_at: checkOutIso,
        status,
        late_minutes: lateMinutes,
        entry_method: "manual_admin",
        notes: cleanNotes,
      })
      .eq("id", input.logId)
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    saved = data as AttendanceLog;
  } else {
    const { data: existingLog, error: existingErr } = await supabase
      .from("attendance_logs")
      .select("id, entry_method")
      .eq("employee_id", input.employee.id)
      .eq("attendance_date", input.attendance_date)
      .maybeSingle();
    if (existingErr) throw new Error(existingErr.message);
    if (existingLog) {
      throw new Error(
        existingLog.entry_method === "face_kiosk"
          ? `A kiosk attendance punch already exists for ${input.employee.full_name} on ${input.attendance_date}. Edit that log directly instead of creating a new entry.`
          : `An attendance log already exists for ${input.employee.full_name} on ${input.attendance_date}. Edit the existing log instead.`
      );
    }

    const { data, error } = await supabase
      .from("attendance_logs")
      .insert({
        employee_id: input.employee.id,
        attendance_date: input.attendance_date,
        check_in_at: checkInIso,
        check_out_at: checkOutIso,
        status,
        late_minutes: lateMinutes,
        confidence_score: null,
        hub_location: input.employee.hub_location,
        entry_method: "manual_admin",
        notes: cleanNotes,
      })
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    saved = data as AttendanceLog;
  }

  await recordAuditEntry(
    input.logId ? "edit_attendance_log" : "manual_attendance_entry",
    `${input.employee.full_name} (${input.employee.employee_code}) · ${input.attendance_date}`,
    {
      check_in: input.check_in_time,
      check_out: input.check_out_time || null,
      status,
      late_minutes: lateMinutes,
      notes: cleanNotes,
    }
  );

  return saved;
}

// ============================================================================
// Leaves & Company Holidays
// ============================================================================

export async function listLeavesForDate(
  date: string
): Promise<AttendanceLeave[]> {
  const supabase = getSupabaseClient();
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("attendance_leaves")
    .select("*, employee:employees(employee_code, full_name, department)")
    .eq("leave_date", date)
    .order("scope", { ascending: true })
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as AttendanceLeave[];
}

export async function listLeavesRange(
  startDate: string,
  endDate: string
): Promise<AttendanceLeave[]> {
  const supabase = getSupabaseClient();
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("attendance_leaves")
    .select("*, employee:employees(employee_code, full_name, department)")
    .gte("leave_date", startDate)
    .lte("leave_date", endDate)
    .order("leave_date", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as AttendanceLeave[];
}

export async function listMyLeaves(
  employeeId: string
): Promise<AttendanceLeave[]> {
  const supabase = getSupabaseClient();
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("attendance_leaves")
    .select("*")
    .or(`scope.eq.company,employee_id.eq.${employeeId}`)
    .order("leave_date", { ascending: false })
    .limit(30);
  if (error) throw new Error(error.message);
  return (data ?? []) as AttendanceLeave[];
}

export async function createLeaveOrHoliday(input: {
  leave_date: string;
  scope: "employee" | "company";
  employee_id?: string | null;
  leave_type: LeaveType;
  note?: string;
}): Promise<AttendanceLeave> {
  const supabase = getSupabaseClient();
  if (!supabase) throw new Error("Supabase is not configured.");
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { data, error } = await supabase
    .from("attendance_leaves")
    .insert({
      leave_date: input.leave_date,
      scope: input.scope,
      employee_id: input.scope === "company" ? null : input.employee_id ?? null,
      leave_type: input.scope === "company" ? "holiday" : input.leave_type,
      note: input.note?.trim() || null,
      created_by: user?.id ?? null,
    })
    .select("*, employee:employees(employee_code, full_name, department)")
    .single();
  if (error) throw new Error(error.message);

  const created = data as AttendanceLeave;
  await recordAuditEntry(
    input.scope === "company" ? "mark_holiday" : "mark_leave",
    input.scope === "company"
      ? `Company Holiday · ${input.leave_date}`
      : `${created.employee?.full_name ?? "Employee"} · ${input.leave_date}`,
    { leave_type: created.leave_type, note: created.note }
  );

  return created;
}

export async function deleteLeaveOrHoliday(
  id: string,
  label: string
): Promise<void> {
  const supabase = getSupabaseClient();
  if (!supabase) throw new Error("Supabase is not configured.");
  const { error } = await supabase
    .from("attendance_leaves")
    .delete()
    .eq("id", id);
  if (error) throw new Error(error.message);

  await recordAuditEntry("remove_leave_or_holiday", label, { id });
}

// ============================================================================
// Enhanced Payroll Export (Summary + Detailed with Remote, Leaves & Overtime)
// ============================================================================

export async function listApprovedExceptionsRange(
  startDate: string,
  endDate: string
): Promise<ExceptionAttendanceLog[]> {
  const supabase = getSupabaseClient();
  if (!supabase) return [];
  const pageSize = 1000;
  let from = 0;
  const all: ExceptionAttendanceLog[] = [];

  while (from < 50000) {
    const { data, error } = await supabase
      .from("exception_attendance_logs")
      .select(
        "*, employee:employees(employee_code, full_name, department, hub_location)"
      )
      .eq("approval_status", "approved")
      .gte("attendance_date", startDate)
      .lte("attendance_date", endDate)
      .order("attendance_date", { ascending: false })
      .order("check_in_at", { ascending: false })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const batch = (data ?? []) as ExceptionAttendanceLog[];
    all.push(...batch);
    if (batch.length < pageSize) break;
    from += pageSize;
  }

  return all;
}

async function listAllEmployeesForPayroll(): Promise<Employee[]> {
  const supabase = getSupabaseClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("employees")
      .select(
        "id, employee_code, full_name, email, phone, department, hub_location, shift_start, shift_end, working_days, late_alert_exempt, is_active, created_at"
      )
      .order("full_name", { ascending: true });
    if (error) throw new Error(error.message);
    return ((data ?? []) as Employee[]).map((e) =>
      normalizeEmployee({ ...e, face_descriptors: [] })
    );
  }
  return readLocal<Employee>(LOCAL_EMPLOYEES_KEY).map(normalizeEmployee);
}

function listIsoDatesBetween(
  startDate: string,
  endDate: string
): { dates: string[]; truncated: boolean } {
  const dates: string[] = [];
  const [sy, sm, sd] = startDate.split("-").map(Number);
  const [ey, em, ed] = endDate.split("-").map(Number);
  const cursor = new Date(Date.UTC(sy, (sm || 1) - 1, sd || 1));
  const end = new Date(Date.UTC(ey, (em || 1) - 1, ed || 1));
  if (cursor > end) return { dates, truncated: false };

  let guard = 0;
  while (cursor <= end && guard < 370) {
    const y = cursor.getUTCFullYear();
    const m = String(cursor.getUTCMonth() + 1).padStart(2, "0");
    const d = String(cursor.getUTCDate()).padStart(2, "0");
    dates.push(`${y}-${m}-${d}`);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    guard += 1;
  }
  return { dates, truncated: cursor <= end };
}

export async function buildPayrollExportData(
  startDate: string,
  endDate: string
): Promise<{
  summary: PayrollSummaryRow[];
  detailed: PayrollDetailedRow[];
  truncated: boolean;
  warning?: string;
}> {
  if (startDate > endDate) {
    throw new Error("From Date must be on or before To Date.");
  }

  const [allEmployees, hubLogs, remoteLogs, leaves] = await Promise.all([
    listAllEmployeesForPayroll(),
    listAttendanceRange(startDate, endDate),
    listApprovedExceptionsRange(startDate, endDate),
    listLeavesRange(startDate, endDate),
  ]);

  const todayIst = getIstDateString();
  const activeLogEmpIds = new Set<string>([
    ...hubLogs.map((l) => l.employee_id),
    ...remoteLogs.map((l) => l.employee_id),
    ...leaves
      .filter((l) => l.scope === "employee" && l.employee_id)
      .map((l) => l.employee_id as string),
  ]);

  // Preserve deactivated employees in payroll exports whenever they have records in range
  const employees = allEmployees.filter(
    (e) => e.is_active || activeLogEmpIds.has(e.id)
  );

  const { dates: allDates, truncated } = listIsoDatesBetween(
    startDate,
    endDate
  );
  const warning = truncated
    ? "Date range exceeds 370 days and was truncated to the first 370 days."
    : undefined;
  const companyHolidayDates = new Set(
    leaves.filter((l) => l.scope === "company").map((l) => l.leave_date)
  );
  const empById = new Map(allEmployees.map((e) => [e.id, e]));

  const hubByEmpDate = new Map<string, AttendanceLog>();
  for (const log of hubLogs) {
    hubByEmpDate.set(`${log.employee_id}:${log.attendance_date}`, log);
  }
  const remoteByEmpDate = new Map<string, ExceptionAttendanceLog>();
  for (const log of remoteLogs) {
    remoteByEmpDate.set(`${log.employee_id}:${log.attendance_date}`, log);
  }
  const leaveByEmpDate = new Map<string, AttendanceLeave>();
  for (const l of leaves) {
    if (l.scope === "employee" && l.employee_id) {
      leaveByEmpDate.set(`${l.employee_id}:${l.leave_date}`, l);
    }
  }

  const summary: PayrollSummaryRow[] = employees.map((emp) => {
    const shiftHours = getScheduledShiftHours(emp.shift_start, emp.shift_end);
    const joinDateIst = emp.created_at
      ? getIstDateString(new Date(emp.created_at))
      : startDate;
    let scheduledDays = 0;
    let uniquePresentDays = 0;
    let hubPresentDays = 0;
    let approvedRemoteDays = 0;
    let halfDays = 0;
    let paidLeaveOrHolidayDays = 0;
    let unpaidLeaveDays = 0;
    let absentDays = 0;
    let missingCheckOutDays = 0;
    let timesLate = 0;
    let totalLateMinutes = 0;
    let totalHoursWorked = 0;
    let overtimeHours = 0;

    for (const dateStr of allDates) {
      const weekday = getWeekdayForIsoDate(dateStr);
      const isScheduled = emp.working_days.includes(weekday);
      const isBeforeJoin = dateStr < joinDateIst;
      const isFuture = dateStr > todayIst;

      if (isScheduled && !isBeforeJoin && !isFuture) {
        scheduledDays += 1;
      }

      const key = `${emp.id}:${dateStr}`;
      const hub = hubByEmpDate.get(key);
      const remote = remoteByEmpDate.get(key);
      const empLeave = leaveByEmpDate.get(key);
      const isHoliday = companyHolidayDates.has(dateStr);

      if (hub || remote) {
        uniquePresentDays += 1;
        let dayWorkedHours = 0;
        if (hub) {
          hubPresentDays += 1;
          if (hub.status === "half_day") halfDays += 1;
          if (hub.status === "late") {
            timesLate += 1;
            totalLateMinutes += hub.late_minutes ?? 0;
          }
          if (!hub.check_out_at && dateStr < todayIst) {
            missingCheckOutDays += 1;
          }
          dayWorkedHours += computeWorkedHours(hub.check_in_at, hub.check_out_at);
        }
        if (remote) {
          approvedRemoteDays += 1;
          if (!hub && remote.status === "half_day") halfDays += 1;
          if (remote.status === "late") {
            timesLate += 1;
            totalLateMinutes += remote.late_minutes ?? 0;
          }
          if (!remote.check_out_at && dateStr < todayIst) {
            missingCheckOutDays += 1;
          }
          dayWorkedHours += computeWorkedHours(
            remote.check_in_at,
            remote.check_out_at
          );
        }
        totalHoursWorked += dayWorkedHours;
        if (dayWorkedHours > shiftHours) {
          overtimeHours += dayWorkedHours - shiftHours;
        }
      } else if (isBeforeJoin || isFuture) {
        // Do not penalize new joiners before their start date or future days
        continue;
      } else if (isHoliday) {
        if (isScheduled) paidLeaveOrHolidayDays += 1;
      } else if (empLeave) {
        if (empLeave.leave_type === "unpaid_leave") {
          if (isScheduled) unpaidLeaveDays += 1;
        } else {
          if (isScheduled) paidLeaveOrHolidayDays += 1;
        }
      } else if (isScheduled && emp.is_active) {
        absentDays += 1;
      }
    }

    const payableDays = Number(
      Math.max(
        0,
        uniquePresentDays +
          paidLeaveOrHolidayDays -
          halfDays * 0.5
      ).toFixed(1)
    );

    return {
      employeeCode: emp.employee_code,
      fullName: emp.is_active ? emp.full_name : `${emp.full_name} (Inactive)`,
      department: emp.department,
      hubLocation: emp.hub_location,
      shift: emp.late_alert_exempt
        ? "Flexible"
        : `${emp.shift_start.slice(0, 5)}-${emp.shift_end.slice(0, 5)}`,
      scheduledDays,
      hubPresentDays,
      approvedRemoteDays,
      halfDays,
      paidLeaveOrHolidayDays,
      unpaidLeaveDays,
      absentDays,
      missingCheckOutDays,
      payableDays,
      timesLate,
      totalLateMinutes,
      totalHoursWorked: Number(totalHoursWorked.toFixed(2)),
      overtimeHours: Number(overtimeHours.toFixed(2)),
      isActive: emp.is_active,
    };
  });

  const detailed: PayrollDetailedRow[] = [];

  for (const log of hubLogs) {
    const emp = empById.get(log.employee_id);
    const shiftHours = emp
      ? getScheduledShiftHours(emp.shift_start, emp.shift_end)
      : 8;
    const worked = computeWorkedHours(log.check_in_at, log.check_out_at);
    const overtime = worked > shiftHours ? Number((worked - shiftHours).toFixed(2)) : 0;
    const missingOut = !log.check_out_at && log.attendance_date < todayIst;

    detailed.push({
      date: log.attendance_date,
      employeeCode: log.employee?.employee_code ?? emp?.employee_code ?? "",
      fullName: log.employee?.full_name ?? emp?.full_name ?? "",
      department: log.employee?.department ?? emp?.department ?? "",
      hubLocation: log.hub_location ?? emp?.hub_location ?? "",
      source:
        log.entry_method === "manual_admin" ? "Manual (Admin)" : "Hub Kiosk",
      location: log.location_label ?? log.hub_location ?? "",
      checkIn: formatIstTime(log.check_in_at),
      checkOut: log.check_out_at
        ? formatIstTime(log.check_out_at)
        : missingOut
        ? "MISSING"
        : "",
      status: log.status,
      lateMinutes: log.late_minutes ?? 0,
      hoursWorked: worked,
      overtimeHours: overtime,
      notes: log.notes ?? "",
    });
  }

  for (const log of remoteLogs) {
    const emp = empById.get(log.employee_id);
    const shiftHours = emp
      ? getScheduledShiftHours(emp.shift_start, emp.shift_end)
      : 8;
    const worked = computeWorkedHours(log.check_in_at, log.check_out_at);
    const overtime = worked > shiftHours ? Number((worked - shiftHours).toFixed(2)) : 0;
    const missingOut = !log.check_out_at && log.attendance_date < todayIst;

    detailed.push({
      date: log.attendance_date,
      employeeCode: log.employee?.employee_code ?? emp?.employee_code ?? "",
      fullName: log.employee?.full_name ?? emp?.full_name ?? "",
      department: log.employee?.department ?? emp?.department ?? "",
      hubLocation: emp?.hub_location ?? "",
      source: "Remote",
      location: log.location_label ?? "",
      checkIn: formatIstTime(log.check_in_at),
      checkOut: log.check_out_at
        ? formatIstTime(log.check_out_at)
        : missingOut
        ? "MISSING"
        : "",
      status: log.status,
      lateMinutes: log.late_minutes ?? 0,
      hoursWorked: worked,
      overtimeHours: overtime,
      notes: log.reason ?? "",
    });
  }

  for (const leave of leaves) {
    if (leave.scope === "company") {
      detailed.push({
        date: leave.leave_date,
        employeeCode: "ALL",
        fullName: "Company Holiday",
        department: "All Departments",
        hubLocation: "All Hubs",
        source: "Holiday",
        location: "",
        checkIn: "",
        checkOut: "",
        status: "holiday",
        lateMinutes: 0,
        hoursWorked: 0,
        overtimeHours: 0,
        notes: leave.note ?? "",
      });
    } else {
      const emp = leave.employee_id ? empById.get(leave.employee_id) : undefined;
      detailed.push({
        date: leave.leave_date,
        employeeCode: leave.employee?.employee_code ?? emp?.employee_code ?? "",
        fullName: leave.employee?.full_name ?? emp?.full_name ?? "",
        department: leave.employee?.department ?? emp?.department ?? "",
        hubLocation: emp?.hub_location ?? "",
        source: "Leave",
        location: "",
        checkIn: "",
        checkOut: "",
        status: leave.leave_type,
        lateMinutes: 0,
        hoursWorked: 0,
        overtimeHours: 0,
        notes: leave.note ?? "",
      });
    }
  }

  detailed.sort((a, b) =>
    b.date !== a.date
      ? b.date.localeCompare(a.date)
      : a.fullName.localeCompare(b.fullName)
  );

  return { summary, detailed, truncated, warning };
}

export async function getEmployeeProfileHistory(
  employeeId: string,
  days = 30
): Promise<EmployeeProfileHistory> {
  const endDate = getIstDateString();
  const startDt = new Date();
  startDt.setDate(startDt.getDate() - Math.max(1, days - 1));
  const startDate = getIstDateString(startDt);

  const supabase = getSupabaseClient();
  if (supabase) {
    const [nRes, eRes, lRes] = await Promise.all([
      supabase
        .from("attendance_logs")
        .select("*")
        .eq("employee_id", employeeId)
        .gte("attendance_date", startDate)
        .lte("attendance_date", endDate)
        .order("attendance_date", { ascending: false }),
      supabase
        .from("exception_attendance_logs")
        .select("*")
        .eq("employee_id", employeeId)
        .gte("attendance_date", startDate)
        .lte("attendance_date", endDate)
        .order("attendance_date", { ascending: false }),
      supabase
        .from("attendance_leaves")
        .select("*")
        .or(`scope.eq.company,employee_id.eq.${employeeId}`)
        .gte("leave_date", startDate)
        .lte("leave_date", endDate)
        .order("leave_date", { ascending: false }),
    ]);
    if (nRes.error) throw new Error(nRes.error.message);
    if (eRes.error) throw new Error(eRes.error.message);
    if (lRes.error) throw new Error(lRes.error.message);
    return {
      normalLogs: (nRes.data ?? []) as AttendanceLog[],
      exceptionLogs: (eRes.data ?? []) as ExceptionAttendanceLog[],
      leaves: (lRes.data ?? []) as AttendanceLeave[],
    };
  }

  return {
    normalLogs: readLocal<AttendanceLog>(LOCAL_LOGS_KEY)
      .filter(
        (l) =>
          l.employee_id === employeeId &&
          l.attendance_date >= startDate &&
          l.attendance_date <= endDate
      )
      .sort((a, b) => b.attendance_date.localeCompare(a.attendance_date)),
    exceptionLogs: readLocal<ExceptionAttendanceLog>(LOCAL_EXCEPTION_LOGS_KEY)
      .filter(
        (l) =>
          l.employee_id === employeeId &&
          l.attendance_date >= startDate &&
          l.attendance_date <= endDate
      )
      .sort((a, b) => b.attendance_date.localeCompare(a.attendance_date)),
    leaves: [],
  };
}
