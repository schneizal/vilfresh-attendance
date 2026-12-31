import { getSupabaseClient } from "@/lib/supabase";

export interface GeoLocationData {
  latitude: number;
  longitude: number;
  accuracy: number; // meters
  label: string;
  capturedAt: string;
}

export type LocationErrorCode =
  | "PERMISSION_DENIED"
  | "POSITION_UNAVAILABLE"
  | "TIMEOUT"
  | "WEAK_SIGNAL"
  | "UNSUPPORTED";

export class LocationCaptureError extends Error {
  code: LocationErrorCode;

  constructor(code: LocationErrorCode, message: string) {
    super(message);
    this.name = "LocationCaptureError";
    this.code = code;
  }
}

export async function getPermissionState(
  name: "geolocation" | "camera"
): Promise<"granted" | "denied" | "prompt" | "unknown"> {
  if (typeof navigator === "undefined" || !navigator.permissions?.query) {
    return "unknown";
  }
  try {
    const status = await navigator.permissions.query({
      name: name as PermissionName,
    });
    return status.state;
  } catch {
    return "unknown";
  }
}

export function buildGoogleMapsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

async function reverseGeocode(
  lat: number,
  lng: number,
  kioskToken?: string | null
): Promise<string | null> {
  try {
    const headers: Record<string, string> = {};
    const supabase = getSupabaseClient();
    if (supabase) {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.access_token) {
        headers.Authorization = `Bearer ${session.access_token}`;
      }
    }
    if (kioskToken) {
      headers["x-kiosk-token"] = kioskToken;
    }
    if (!headers.Authorization && !headers["x-kiosk-token"]) {
      return null;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    const res = await fetch(
      `/api/geocode/reverse?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`,
      { headers, signal: controller.signal }
    );
    window.clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as { label?: string | null };
    return data.label || null;
  } catch {
    return null;
  }
}

export function captureCurrentLocation(options?: {
  freshOnly?: boolean;
  kioskToken?: string | null;
  maxAccuracyMeters?: number;
}): Promise<GeoLocationData> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      reject(
        new LocationCaptureError(
          "UNSUPPORTED",
          "Your phone or browser does not support location sharing. Try opening this page in Chrome or Safari."
        )
      );
      return;
    }

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const latitude = pos.coords.latitude;
        const longitude = pos.coords.longitude;
        const accuracy = Math.round(pos.coords.accuracy);

        if (
          options?.maxAccuracyMeters &&
          accuracy > options.maxAccuracyMeters
        ) {
          reject(
            new LocationCaptureError(
              "WEAK_SIGNAL",
              "Location signal is weak right now. Step near a window or outdoors and tap Try Again."
            )
          );
          return;
        }

        const fallbackLabel = `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
        const resolved = await reverseGeocode(
          latitude,
          longitude,
          options?.kioskToken
        );
        resolve({
          latitude,
          longitude,
          accuracy,
          label: resolved || fallbackLabel,
          capturedAt: new Date().toISOString(),
        });
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          reject(
            new LocationCaptureError(
              "PERMISSION_DENIED",
              "Location access is turned off for this site. Follow the quick steps below to turn it on."
            )
          );
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          reject(
            new LocationCaptureError(
              "POSITION_UNAVAILABLE",
              "Could not find your location. Make sure your phone's Location / GPS switch is turned ON."
            )
          );
        } else {
          reject(
            new LocationCaptureError(
              "TIMEOUT",
              "Finding your location took too long. Step near a window or outdoors and tap Try Again."
            )
          );
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 12000,
        maximumAge: options?.freshOnly ? 0 : 30000,
      }
    );
  });
}
