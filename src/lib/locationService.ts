import { getSupabaseClient } from "@/lib/supabase";

export interface GeoLocationData {
  latitude: number;
  longitude: number;
  accuracy: number; // meters
  label: string;
  capturedAt: string;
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
      reject(new Error("GPS Geolocation is not supported by this browser."));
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
            new Error(
              `GPS signal is too weak (±${accuracy}m). Move near a window or outdoors and retry.`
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
        const message =
          err.code === err.PERMISSION_DENIED
            ? "Location permission denied. You must allow GPS access to use Remote Check-In."
            : err.code === err.POSITION_UNAVAILABLE
            ? "GPS location is unavailable. Turn on Location Services on your device."
            : "GPS request timed out. Move near a window or retry.";
        reject(new Error(message));
      },
      {
        enableHighAccuracy: true,
        timeout: 12000,
        maximumAge: options?.freshOnly ? 0 : 30000,
      }
    );
  });
}
