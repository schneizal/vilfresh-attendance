export const IST_TIMEZONE = "Asia/Kolkata";

const istDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: IST_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const istTimeDisplayFormatter = new Intl.DateTimeFormat("en-IN", {
  timeZone: IST_TIMEZONE,
  hour: "2-digit",
  minute: "2-digit",
  hour12: true,
});

const istTime24Formatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: IST_TIMEZONE,
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const istHourFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: IST_TIMEZONE,
  hour: "2-digit",
  hour12: false,
});

export function getIstDateString(date: Date = new Date()): string {
  return istDateFormatter.format(date);
}

export function getIstFirstOfMonthString(date: Date = new Date()): string {
  const iso = getIstDateString(date);
  return `${iso.slice(0, 7)}-01`;
}

export function formatIstTime(iso?: string | null): string {
  if (!iso) return "—";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "—";
  return istTimeDisplayFormatter.format(dt);
}

/**
 * Formats an ISO timestamp as 24-hour HH:MM in Asia/Kolkata regardless of browser timezone.
 * Prevents -5h30m drift when editing records from UTC/non-IST devices.
 */
export function toIstInputHHMM(iso?: string | null): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  const formatted = istTime24Formatter.format(dt);
  return formatted === "24:00" ? "00:00" : formatted;
}

export function addDaysToIsoDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function toIstIso(
  dateStr: string,
  timeHHMM: string,
  nextDay = false
): string {
  const targetDate = nextDay ? addDaysToIsoDate(dateStr, 1) : dateStr;
  const clean = timeHHMM.trim().slice(0, 5);
  return new Date(`${targetDate}T${clean}:00+05:30`).toISOString();
}

export function getIstGreeting(date: Date = new Date()): string {
  const hour = Number(istHourFormatter.format(date));
  if (hour < 12) return "Good Morning";
  if (hour < 17) return "Good Afternoon";
  return "Good Evening";
}

export function getScheduledShiftHours(
  shiftStart: string,
  shiftEnd: string
): number {
  const [sh = 6, sm = 0] = shiftStart.split(":").map(Number);
  const [eh = 14, em = 0] = shiftEnd.split(":").map(Number);
  let diffMins = eh * 60 + em - (sh * 60 + sm);
  if (diffMins <= 0) diffMins += 24 * 60;
  return diffMins / 60;
}

export function computeWorkedHours(
  checkInIso?: string | null,
  checkOutIso?: string | null
): number {
  if (!checkInIso || !checkOutIso) return 0;
  const diffMs =
    new Date(checkOutIso).getTime() - new Date(checkInIso).getTime();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 0;
  return Number((diffMs / 3600000).toFixed(2));
}

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) before CSV quoting.
 */
export function sanitizeCsvCell(
  value: string | number | null | undefined
): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}
