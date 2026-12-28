export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
  "https://vilfresh-attendance.vercel.app"
).replace(/\/+$/, "");

export const SITE_NAME = "VilFresh Attendance";

export const SITE_DESCRIPTION =
  "Official VilFresh Attendance portal for Laymen Agro Ventures employees, administrators, VillagePreneurs, and hub face-recognition kiosks.";
