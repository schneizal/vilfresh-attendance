"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import {
  checkHasOwnerAccount,
  claimInvitedProfile,
  fetchCurrentProfile,
  KIOSK_SESSION_STORAGE_KEY,
  signOutAuth,
  verifyStoredKioskSession,
} from "@/lib/authService";
import { getSupabaseClient, isSupabaseConfigured } from "@/lib/supabase";
import type { KioskSession, UserProfile } from "@/types/auth";

export interface SimpleAuthUser {
  id: string;
  email?: string;
  fullName?: string;
}

interface AuthContextValue {
  loading: boolean;
  hasOwner: boolean;
  authUser: SimpleAuthUser | null;
  profile: UserProfile | null;
  pendingProfile: UserProfile | null;
  kioskSession: KioskSession | null;
  authError: string | null;
  refreshAuth: () => Promise<void>;
  setKioskSession: (session: KioskSession | null) => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [hasOwner, setHasOwner] = useState(true);
  const [authUser, setAuthUser] = useState<SimpleAuthUser | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [pendingProfile, setPendingProfile] = useState<UserProfile | null>(null);
  const [kioskSession, setKioskSessionState] = useState<KioskSession | null>(
    null
  );
  const [authError, setAuthError] = useState<string | null>(null);

  const setKioskSession = useCallback((session: KioskSession | null) => {
    setKioskSessionState(session);
    if (typeof window !== "undefined") {
      if (session) {
        window.localStorage.setItem(
          KIOSK_SESSION_STORAGE_KEY,
          JSON.stringify(session)
        );
      } else {
        window.localStorage.removeItem(KIOSK_SESSION_STORAGE_KEY);
      }
    }
  }, []);

  const refreshAuth = useCallback(async () => {
    setLoading(true);
    setAuthError(null);
    try {
      if (!isSupabaseConfigured) {
        setHasOwner(true);
        setAuthUser(null);
        setProfile(null);
        setPendingProfile(null);
        setKioskSessionState(null);
        return;
      }

      const [ownerExists, verifiedKiosk] = await Promise.all([
        checkHasOwnerAccount(),
        verifyStoredKioskSession(),
      ]);

      setHasOwner(ownerExists);
      setKioskSessionState(verifiedKiosk);

      const supabase = getSupabaseClient();
      const {
        data: { user },
      } = (await supabase?.auth.getUser()) ?? { data: { user: null } };

      setAuthUser(
        user
          ? {
              id: user.id,
              email: user.email,
              fullName:
                (user.user_metadata?.full_name as string | undefined) ||
                (user.user_metadata?.name as string | undefined),
            }
          : null
      );

      if (!user) {
        setProfile(null);
        setPendingProfile(null);
        return;
      }

      let currentProfile = await fetchCurrentProfile();
      if (!currentProfile && ownerExists) {
        try {
          currentProfile = await claimInvitedProfile();
        } catch (err) {
          setAuthError(
            err instanceof Error
              ? err.message
              : "Could not load your VilFresh account."
          );
          await signOutAuth();
          setProfile(null);
          setPendingProfile(null);
          return;
        }
      }

      if (currentProfile && currentProfile.approval_status === "pending") {
        // Keep session alive so the applicant can tap "Check Approval Status",
        // while keeping profile = null so all protected pages remain locked.
        setProfile(null);
        setPendingProfile(currentProfile);
        return;
      }

      if (currentProfile && currentProfile.approval_status === "rejected") {
        setAuthError(
          "Your account request was declined. Please contact a VilFresh Administrator."
        );
        await signOutAuth();
        setProfile(null);
        setPendingProfile(null);
        return;
      }

      if (currentProfile && !currentProfile.is_active) {
        setAuthError("Your VilFresh account has been deactivated by the Owner.");
        await signOutAuth();
        setProfile(null);
        setPendingProfile(null);
        return;
      }

      setPendingProfile(null);
      setProfile(currentProfile);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : "Failed to check authentication."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
    const supabase = getSupabaseClient();
    if (!supabase) return;
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event) => {
      void refreshAuth();
    });
    return () => subscription.unsubscribe();
  }, [refreshAuth]);

  const signOut = useCallback(async () => {
    await signOutAuth();
    setAuthUser(null);
    setProfile(null);
    setPendingProfile(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        loading,
        hasOwner,
        authUser,
        profile,
        pendingProfile,
        kioskSession,
        authError,
        refreshAuth,
        setKioskSession,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
