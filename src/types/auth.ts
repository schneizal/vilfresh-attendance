export type UserRole = "owner" | "admin" | "employee";
export type AccountApprovalStatus = "pending" | "approved" | "rejected";

export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  approval_status: AccountApprovalStatus;
  requested_phone?: string | null;
  requested_department?: string | null;
  requested_hub?: string | null;
  requested_avatar_path?: string | null;
  requested_face_descriptors?: number[][] | null;
  employee_id?: string | null;
  is_active: boolean;
  created_at: string;
}

export interface AccountInvite {
  id: string;
  email: string;
  full_name: string;
  role: "admin" | "employee";
  employee_id?: string | null;
  invited_by?: string | null;
  accepted_at?: string | null;
  created_at: string;
}

export interface KioskDevice {
  id: string;
  hub_name: string;
  device_token: string;
  exit_pin: string;
  is_active: boolean;
  paired_by?: string | null;
  paired_at: string;
  last_seen_at?: string | null;
}

export interface KioskPairingCode {
  id: string;
  code: string;
  hub_name: string;
  exit_pin: string;
  expires_at: string;
  used_at?: string | null;
  failed_attempts: number;
  created_at: string;
}

export interface KioskSession {
  device_id: string;
  hub_name: string;
  device_token: string;
}

export interface AuditLog {
  id: string;
  actor_id?: string | null;
  actor_email?: string | null;
  action: string;
  target_label?: string | null;
  details: Record<string, unknown>;
  created_at: string;
}
