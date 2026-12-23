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

async function reverseGeocode(lat: number, lng: number): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 3500);
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=16`,
      {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      }
    );
    window.clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      display_name?: string;
      address?: {
        suburb?: string;
        neighbourhood?: string;
        road?: string;
        city?: string;
        town?: string;
        village?: string;
        state?: string;
      };
    };

    const addr = data.address;
    if (addr) {
      const parts = [
        addr.road || addr.neighbourhood || addr.suburb,
        addr.city || addr.town || addr.village,
        addr.state,
      ].filter(Boolean);
      if (parts.length > 0) return parts.join(", ");
    }

    if (data.display_name) {
      return data.display_name.split(",").slice(0, 3).join(",").trim();
    }
    return null;
  } catch {
    return null;
  }
}

export function captureCurrentLocation(options?: {
  freshOnly?: boolean;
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
        const fallbackLabel = `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
        const resolved = await reverseGeocode(latitude, longitude);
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
