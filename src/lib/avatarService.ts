import { getSupabaseClient } from "@/lib/supabase";

export const AVATAR_BUCKET = "employee-avatars";
const SIGNED_URL_TTL_SEC = 3600; // 60 minutes
const CACHE_TTL_MS = 50 * 60 * 1000; // 50 minutes (refresh before expiry)

export interface CapturedAvatar {
  blob: Blob;
  previewUrl: string;
  mimeType: "image/webp" | "image/jpeg";
  ext: "webp" | "jpg";
}

interface CacheEntry {
  url: string;
  expiresAt: number;
}

const signedUrlCache = new Map<string, CacheEntry>();

function isDirectUrl(path: string): boolean {
  return (
    path.startsWith("http://") ||
    path.startsWith("https://") ||
    path.startsWith("data:") ||
    path.startsWith("blob:")
  );
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

/**
 * Crops a generous 360x360 square portrait centered on the detected face box
 * (with extra headroom for hair, chin, and upper shoulders) and compresses to
 * crisp WebP (~25-35 KB) with JPEG fallback for older Safari versions.
 */
export async function captureFaceAvatarBlob(
  video: HTMLVideoElement,
  box?: { x: number; y: number; width: number; height: number }
): Promise<CapturedAvatar> {
  const vw = video.videoWidth || 640;
  const vh = video.videoHeight || 480;

  let side: number;
  let sx: number;
  let sy: number;

  if (box && box.width > 0 && box.height > 0) {
    side = Math.min(Math.max(box.width, box.height) * 1.9, Math.min(vw, vh));
    const cx = box.x + box.width * 0.5;
    const cy = box.y + box.height * 0.42;
    sx = Math.max(0, Math.min(vw - side, cx - side * 0.5));
    sy = Math.max(0, Math.min(vh - side, cy - side * 0.5));
  } else {
    side = Math.min(vw, vh);
    sx = (vw - side) * 0.5;
    sy = (vh - side) * 0.5;
  }

  const canvas = document.createElement("canvas");
  canvas.width = 360;
  canvas.height = 360;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not initialize image canvas.");
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(video, sx, sy, side, side, 0, 0, 360, 360);

  let blob = await canvasToBlob(canvas, "image/webp", 0.84);
  let mimeType: "image/webp" | "image/jpeg" = "image/webp";
  let ext: "webp" | "jpg" = "webp";

  if (!blob || blob.type !== "image/webp") {
    blob = await canvasToBlob(canvas, "image/jpeg", 0.86);
    mimeType = "image/jpeg";
    ext = "jpg";
  }

  if (!blob) {
    throw new Error("Could not compress verification photo.");
  }

  return {
    blob,
    previewUrl: URL.createObjectURL(blob),
    mimeType,
    ext,
  };
}

export async function uploadRequestAvatar(
  userId: string,
  blob: Blob,
  mimeType: string,
  ext: string
): Promise<string> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    throw new Error("Supabase is not configured.");
  }
  const path = `requests/${userId}/avatar.${ext}`;
  const { error } = await supabase.storage
    .from(AVATAR_BUCKET)
    .upload(path, blob, {
      contentType: mimeType,
      upsert: true,
      cacheControl: "3600",
    });
  if (error) throw new Error(error.message);
  invalidateAvatarCache(path);
  return path;
}

export async function uploadEmployeeAvatar(
  employeeId: string,
  blob: Blob,
  mimeType: string,
  ext: string
): Promise<string> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    throw new Error("Supabase is not configured.");
  }
  const path = `employees/${employeeId}/avatar.${ext}`;
  const { error } = await supabase.storage
    .from(AVATAR_BUCKET)
    .upload(path, blob, {
      contentType: mimeType,
      upsert: true,
      cacheControl: "3600",
    });
  if (error) throw new Error(error.message);
  invalidateAvatarCache(path);
  return path;
}

export async function deleteStoredAvatar(path?: string | null): Promise<void> {
  if (!path || isDirectUrl(path)) return;
  invalidateAvatarCache(path);
  const supabase = getSupabaseClient();
  if (!supabase) return;
  try {
    await supabase.storage.from(AVATAR_BUCKET).remove([path]);
  } catch {
    // Best-effort cleanup
  }
}

export function invalidateAvatarCache(path?: string | null): void {
  if (!path) {
    signedUrlCache.clear();
    return;
  }
  signedUrlCache.delete(path);
}

export async function resolveAvatarUrls(
  paths: Array<string | null | undefined>
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const uniquePaths = Array.from(
    new Set(paths.filter((p): p is string => Boolean(p && p.trim())))
  );
  if (uniquePaths.length === 0) return result;

  const now = Date.now();
  const toFetch: string[] = [];

  for (const path of uniquePaths) {
    if (isDirectUrl(path)) {
      result[path] = path;
      continue;
    }
    const cached = signedUrlCache.get(path);
    if (cached && cached.expiresAt > now) {
      result[path] = cached.url;
    } else {
      toFetch.push(path);
    }
  }

  if (toFetch.length === 0) return result;

  const supabase = getSupabaseClient();
  if (!supabase) return result;

  const chunkSize = 100;
  for (let i = 0; i < toFetch.length; i += chunkSize) {
    const chunk = toFetch.slice(i, i + chunkSize);
    const { data, error } = await supabase.storage
      .from(AVATAR_BUCKET)
      .createSignedUrls(chunk, SIGNED_URL_TTL_SEC);
    if (error || !data) continue;

    for (const item of data) {
      if (item.path && item.signedUrl) {
        signedUrlCache.set(item.path, {
          url: item.signedUrl,
          expiresAt: now + CACHE_TTL_MS,
        });
        result[item.path] = item.signedUrl;
      }
    }
  }

  return result;
}

export async function resolveSingleAvatarUrl(
  path?: string | null
): Promise<string | null> {
  if (!path || !path.trim()) return null;
  const map = await resolveAvatarUrls([path]);
  return map[path] ?? null;
}
