import { getSupabaseClient } from "@/lib/supabase";
import type { AppSettings } from "@/types/attendance";
import type {
  AccountInvite,
  AuditLog,
  KioskDevice,
  KioskPairingCode,
  KioskSession,
  UserProfile,
} from "@/types/auth";

export const KIOSK_SESSION_STORAGE_KEY = "vilfresh_paired_kiosk_session_v1";

function requireSupabase() {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error("Supabase is not configured in .env.local.");
  }
  return client;
}

export async function checkHasOwnerAccount(): Promise<boolean> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc("has_owner_account");
  if (error) throw new Error(error.message);
  return Boolean(data);
}

export async function signUpWithEmailPassword(
  email: string,
  password: string,
  fullName: string,
  metadata?: { phone?: string; department?: string; hub?: string }
) {
  const supabase = requireSupabase();
  const { data, error } = await supabase.auth.signUp({
    email: email.trim().toLowerCase(),
    password,
    options: {
      data: {
        full_name: fullName.trim(),
        phone: metadata?.phone?.trim() || undefined,
        department: metadata?.department?.trim() || undefined,
        hub: metadata?.hub?.trim() || undefined,
      },
    },
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function signInWithEmailPassword(email: string, password: string) {
  const supabase = requireSupabase();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function isGoogleProviderEnabled(): Promise<boolean> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return false;
  try {
    const res = await fetch(`${url}/auth/v1/settings`, {
      headers: { apikey: key },
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { external?: { google?: boolean } };
    return Boolean(data.external?.google);
  } catch {
    return false;
  }
}

export async function signInWithGoogleOAuth(redirectPath = "/login") {
  const supabase = requireSupabase();
  const enabled = await isGoogleProviderEnabled();
  if (!enabled) {
    throw new Error(
      "Google Sign-In is not enabled in your Supabase project yet. Use the Gmail + Password form below right now, or enable Google under Supabase Dashboard → Authentication → Providers → Google."
    );
  }

  const origin =
    typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: `${origin}${redirectPath}`,
      queryParams: {
        prompt: "select_account",
      },
    },
  });
  if (error) throw new Error(error.message);
}

export async function signOutAuth() {
  const supabase = requireSupabase();
  const { error } = await supabase.auth.signOut();
  if (error) throw new Error(error.message);
}

export async function sendPasswordResetEmail(email: string): Promise<void> {
  const supabase = requireSupabase();
  const origin =
    typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
  const { error } = await supabase.auth.resetPasswordForEmail(
    email.trim().toLowerCase(),
    {
      redirectTo: `${origin}/reset-password`,
    }
  );
  if (error) throw new Error(error.message);
}

export async function updateUserPassword(newPassword: string): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw new Error(error.message);
}

export async function bootstrapOwnerProfile(
  fullName: string
): Promise<UserProfile> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc("bootstrap_owner_profile", {
    p_full_name: fullName.trim(),
  });
  if (error) throw new Error(error.message);
  return data as UserProfile;
}

export async function claimInvitedProfile(): Promise<UserProfile> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc("claim_invited_profile");
  if (error) throw new Error(error.message);
  return data as UserProfile;
}

export async function submitAccountForApproval(input: {
  full_name: string;
  phone?: string;
  department?: string;
  hub?: string;
  avatar_path?: string | null;
  face_descriptors?: number[][] | null;
}): Promise<UserProfile> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc("submit_account_for_approval", {
    p_full_name: input.full_name.trim(),
    p_phone: input.phone?.trim() || null,
    p_department: input.department?.trim() || null,
    p_hub: input.hub?.trim() || null,
    p_avatar_path: input.avatar_path || null,
    p_face_descriptors:
      input.face_descriptors && input.face_descriptors.length > 0
        ? input.face_descriptors
        : null,
  });
  if (error) throw new Error(error.message);
  return data as UserProfile;
}

export async function staffReviewAccountRequest(
  profileId: string,
  decision: "approve" | "reject",
  role: "owner" | "admin" | "employee" = "employee",
  options?: {
    employee_code?: string;
    shift_start?: string;
    shift_end?: string;
    working_days?: string[];
    late_alert_exempt?: boolean;
    hub_location?: string;
  }
): Promise<UserProfile> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc("staff_review_account_request", {
    p_target_profile_id: profileId,
    p_decision: decision,
    p_role: role,
    p_employee_code: options?.employee_code?.trim() || null,
    p_shift_start: options?.shift_start || "06:00:00",
    p_shift_end: options?.shift_end || "14:00:00",
    p_working_days: options?.working_days ?? [
      "Mon",
      "Tue",
      "Wed",
      "Thu",
      "Fri",
      "Sat",
    ],
    p_late_alert_exempt: Boolean(options?.late_alert_exempt),
    p_hub_location: options?.hub_location?.trim() || null,
  });
  if (error) throw new Error(error.message);
  return data as UserProfile;
}

export async function staffCreateAccount(input: {
  full_name: string;
  email: string;
  password?: string;
  role: "owner" | "admin" | "employee";
}): Promise<{ ok: boolean; mode?: string; message?: string; error?: string }> {
  const supabase = requireSupabase();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.access_token) {
    throw new Error("Please sign in again before creating an account.");
  }

  const res = await fetch("/api/accounts/create", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify(input),
  });

  const data = (await res.json()) as {
    ok: boolean;
    mode?: string;
    message?: string;
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || "Failed to create account.");
  }
  return data;
}

export async function fetchCurrentProfile(
  userId?: string
): Promise<UserProfile | null> {
  const supabase = requireSupabase();
  let uid = userId;
  if (!uid) {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    uid = session?.user?.id;
  }
  if (!uid) return null;

  const { data, error } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", uid)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return (data as UserProfile | null) ?? null;
}

// ============================================================================
// Owner & Admin Account Management
// ============================================================================

export async function listProfiles(): Promise<UserProfile[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from("profiles")
    .select("*")
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as UserProfile[];
}

export async function listAccountInvites(): Promise<AccountInvite[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from("account_invites")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as AccountInvite[];
}

export async function createAccountInvite(input: {
  email: string;
  full_name: string;
  role: "owner" | "admin" | "employee";
  employee_id?: string | null;
}): Promise<AccountInvite> {
  const supabase = requireSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { data, error } = await supabase
    .from("account_invites")
    .upsert(
      {
        email: input.email.trim().toLowerCase(),
        full_name: input.full_name.trim(),
        role: input.role,
        employee_id: input.employee_id ?? null,
        invited_by: user?.id ?? null,
      },
      { onConflict: "email" }
    )
    .select("*")
    .single();
  if (error) throw new Error(error.message);
  return data as AccountInvite;
}

export async function deleteAccountInvite(id: string): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.from("account_invites").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

export async function ownerSetUserRole(
  profileId: string,
  newRole: "owner" | "admin" | "employee"
): Promise<UserProfile> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc("owner_set_user_role", {
    p_target_profile_id: profileId,
    p_new_role: newRole,
  });
  if (error) throw new Error(error.message);
  return data as UserProfile;
}

export async function ownerDeactivateAccount(profileId: string): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.rpc("owner_deactivate_account", {
    p_target_profile_id: profileId,
  });
  if (error) throw new Error(error.message);
}

export async function ownerReactivateAccount(
  profileId: string
): Promise<UserProfile> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc("owner_reactivate_account", {
    p_target_profile_id: profileId,
  });
  if (error) throw new Error(error.message);
  return data as UserProfile;
}

export async function getAppSettings(): Promise<AppSettings> {
  const supabase = getSupabaseClient();
  if (!supabase) return { id: 1, late_grace_minutes: 15 };
  const { data, error } = await supabase
    .from("app_settings")
    .select("*")
    .eq("id", 1)
    .maybeSingle();
  if (error || !data) return { id: 1, late_grace_minutes: 15 };
  return data as AppSettings;
}

export async function ownerUpdateLateGrace(
  minutes: number
): Promise<AppSettings> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc("owner_update_late_grace", {
    p_minutes: minutes,
  });
  if (error) throw new Error(error.message);
  return data as AppSettings;
}

export async function sendKioskHeartbeat(
  deviceToken: string
): Promise<boolean> {
  const supabase = getSupabaseClient();
  if (!supabase) return true;
  const { data, error } = await supabase.rpc("kiosk_heartbeat", {
    p_token: deviceToken,
  });
  if (error) return true;
  return Boolean((data as { active?: boolean } | null)?.active ?? false);
}

export async function listAuditLogs(): Promise<AuditLog[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from("audit_logs")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  return (data ?? []) as AuditLog[];
}

export async function recordAuditEntry(
  action: string,
  targetLabel: string,
  details: Record<string, unknown> = {}
): Promise<void> {
  const supabase = getSupabaseClient();
  if (!supabase) return;
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return;

  await supabase.from("audit_logs").insert({
    actor_id: user.id,
    actor_email: user.email ?? null,
    action,
    target_label: targetLabel,
    details,
  });
}

// ============================================================================
// Kiosk 6-Digit Pairing PIN & Device Management
// ============================================================================

function generateSecureSixDigitPin(): string {
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return String(100000 + (buf[0] % 900000));
  }
  return String(Math.floor(100000 + Math.random() * 900000));
}

export async function generateKioskPairingPin(
  hubName: string,
  exitPin = "1234"
): Promise<KioskPairingCode> {
  const supabase = requireSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString(); // 10 min
  const maxAttempts = 5;
  let lastError: { message: string; code?: string } | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const pin = generateSecureSixDigitPin();
    const { data, error } = await supabase
      .from("kiosk_pairing_codes")
      .insert({
        code: pin,
        hub_name: hubName.trim(),
        exit_pin: exitPin.trim() || "1234",
        created_by: user?.id ?? null,
        expires_at: expiresAt,
      })
      .select("*")
      .single();

    if (!error && data) {
      await recordAuditEntry("generate_kiosk_pin", hubName.trim(), {
        expires_at: expiresAt,
      });
      return data as KioskPairingCode;
    }

    lastError = error;
    const isUniqueCollision =
      error?.code === "23505" ||
      error?.message?.toLowerCase().includes("duplicate") ||
      error?.message?.toLowerCase().includes("unique");
    if (!isUniqueCollision) {
      break;
    }
  }

  throw new Error(
    lastError?.message || "Failed to generate unique kiosk pairing PIN."
  );
}

export async function listKioskPairingCodes(): Promise<KioskPairingCode[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from("kiosk_pairing_codes")
    .select("*")
    .is("used_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as KioskPairingCode[];
}

export async function listKioskDevices(): Promise<KioskDevice[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from("kiosk_devices")
    .select("*")
    .order("paired_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as KioskDevice[];
}

export async function revokeKioskDevice(
  deviceId: string,
  hubName: string
): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase
    .from("kiosk_devices")
    .update({ is_active: false })
    .eq("id", deviceId);
  if (error) throw new Error(error.message);

  await recordAuditEntry("revoke_kiosk", hubName, { device_id: deviceId });
}

export async function pairKioskWithPin(pin: string): Promise<KioskSession> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc("pair_kiosk_with_pin", {
    p_pin: pin.trim(),
  });
  if (error) throw new Error(error.message);
  const session = data as KioskSession;
  if (typeof window !== "undefined") {
    window.localStorage.setItem(
      KIOSK_SESSION_STORAGE_KEY,
      JSON.stringify(session)
    );
  }
  return session;
}

export async function verifyStoredKioskSession(): Promise<KioskSession | null> {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(KIOSK_SESSION_STORAGE_KEY);
  if (!raw) return null;

  let parsed: KioskSession;
  try {
    parsed = JSON.parse(raw) as KioskSession;
  } catch {
    window.localStorage.removeItem(KIOSK_SESSION_STORAGE_KEY);
    return null;
  }

  // Offline resilience: never unpair a kiosk just because internet dropped
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return parsed;
  }

  try {
    const supabase = getSupabaseClient();
    if (!supabase) return parsed;

    const { data, error } = await supabase.rpc("verify_kiosk_token", {
      p_token: parsed.device_token,
    });
    if (error) {
      // Transient network/server failure — preserve paired session
      return parsed;
    }
    if (data && (data as { valid?: boolean }).valid === false) {
      window.localStorage.removeItem(KIOSK_SESSION_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    // Keep paired kiosk active during transient outages
    return parsed;
  }
}

export async function unlockKioskWithExitPin(
  deviceToken: string,
  exitPin: string
): Promise<boolean> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc("verify_kiosk_exit_pin", {
    p_token: deviceToken,
    p_exit_pin: exitPin.trim(),
  });
  if (error) throw new Error(error.message);
  if (Boolean(data) && typeof window !== "undefined") {
    window.localStorage.removeItem(KIOSK_SESSION_STORAGE_KEY);
    return true;
  }
  return false;
}
