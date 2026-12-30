export type Weekday = "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat" | "Sun";

export const HUB_LOCATIONS = ["Corporate Office", "Milk Unit"] as const;
export type HubLocation = (typeof HUB_LOCATIONS)[number];

export const ALL_WEEKDAYS: Weekday[] = [
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
  "Sun",
];

export const DEFAULT_WORKING_DAYS: Weekday[] = [
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
];

export interface Employee {
  id: string;
  employee_code: string;
  full_name: string;
  email?: string | null;
  phone?: string | null;
  department: string;
  hub_location: string;
  shift_start: string; // HH:MM:SS
  shift_end: string; // HH:MM:SS
  working_days: Weekday[];
  late_alert_exempt?: boolean;
  photo_url?: string | null;
  face_descriptors: number[][]; // Array of 128-d face vectors
  has_face_scan?: boolean;
  face_sample_count?: number;
  is_active: boolean;
  created_at: string;
}

export type AttendanceStatus = "present" | "late" | "half_day";
export type EntryMethod = "face_kiosk" | "manual_admin";
export type ExceptionApprovalStatus = "pending" | "approved" | "rejected";
export type LeaveType = "paid_leave" | "sick_leave" | "unpaid_leave" | "holiday";
export type LeaveScope = "employee" | "company";

export interface AttendanceLog {
  id: string;
  employee_id: string;
  attendance_date: string; // YYYY-MM-DD
  check_in_at: string;
  check_out_at?: string | null;
  status: AttendanceStatus;
  late_minutes?: number;
  confidence_score?: number | null;
  hub_location?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  location_accuracy_m?: number | null;
  location_label?: string | null;
  entry_method: EntryMethod;
  notes?: string | null;
  created_at: string;
  employee?: Pick<
    Employee,
    "employee_code" | "full_name" | "department" | "hub_location" | "photo_url"
  >;
}

export interface ExceptionAttendanceLog {
  id: string;
  employee_id: string;
  attendance_date: string; // YYYY-MM-DD
  check_in_at: string;
  check_out_at?: string | null;
  status: AttendanceStatus;
  late_minutes?: number;
  confidence_score?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  location_accuracy_m?: number | null;
  location_label?: string | null;
  reason?: string | null;
  approval_status: ExceptionApprovalStatus;
  created_at: string;
  employee?: Pick<
    Employee,
    "employee_code" | "full_name" | "department" | "hub_location" | "photo_url"
  >;
}

export interface AttendanceLeave {
  id: string;
  leave_date: string; // YYYY-MM-DD
  scope: LeaveScope;
  employee_id?: string | null;
  leave_type: LeaveType;
  note?: string | null;
  created_by?: string | null;
  created_at: string;
  employee?: Pick<Employee, "employee_code" | "full_name" | "department">;
}

export interface AppSettings {
  id: number;
  late_grace_minutes: number;
  updated_at?: string;
  updated_by?: string | null;
}

export interface NotificationLog {
  id: string;
  employee_id?: string | null;
  channel: "in_app" | "push" | "email" | "sms" | "whatsapp";
  recipient: string;
  event_type: "check_in" | "check_out" | "late_alert" | "daily_summary";
  message: string;
  status: "queued" | "sent" | "failed";
  is_read: boolean;
  created_at: string;
  employee?: Pick<Employee, "employee_code" | "full_name">;
}

export interface EmployeeLateRecord {
  employee: Employee;
  totalCheckIns: number;
  onTimeCount: number;
  lateCount: number;
  totalLateMinutes: number;
  punctualityPct: number;
}

export interface PayrollSummaryRow {
  employeeCode: string;
  fullName: string;
  department: string;
  hubLocation: string;
  shift: string;
  scheduledDays: number;
  hubPresentDays: number;
  approvedRemoteDays: number;
  halfDays: number;
  paidLeaveOrHolidayDays: number;
  unpaidLeaveDays: number;
  absentDays: number;
  missingCheckOutDays: number;
  payableDays: number;
  timesLate: number;
  totalLateMinutes: number;
  totalHoursWorked: number;
  overtimeHours: number;
  isActive: boolean;
}

export interface PayrollDetailedRow {
  date: string;
  employeeCode: string;
  fullName: string;
  department: string;
  hubLocation: string;
  source: string;
  location: string;
  checkIn: string;
  checkOut: string;
  status: string;
  lateMinutes: number;
  hoursWorked: number;
  overtimeHours: number;
  notes: string;
}

export interface RecognitionResult {
  matched: boolean;
  ambiguous?: boolean;
  employee?: Employee;
  distance: number;
  confidence: number; // 0 to 1
}

export interface EmployeeProfileHistory {
  normalLogs: AttendanceLog[];
  exceptionLogs: ExceptionAttendanceLog[];
  leaves: AttendanceLeave[];
}

export interface AttendanceActionResult {
  action: "check_in" | "check_out" | "cooldown" | "already_completed";
  log?: AttendanceLog | ExceptionAttendanceLog;
  message: string;
}
