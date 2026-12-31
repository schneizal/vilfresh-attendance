"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { Session } from "@supabase/supabase-js";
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
  refreshAuth: (incomingSession?: Session | null) => Promise<void>;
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
  const reqIdRef = useRef(0);
  const initializedRef = useRef(false);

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

  const refreshAuth = useCallback(async (incomingSession?: Session | null) => {
    const reqId = ++reqIdRef.current;
    // Only show full-page loader during initial bootstrap so background JWT refreshes
    // or tab refocuses never wipe active forms, camera streams, or enrollment progress.
    if (!initializedRef.current) {
      setLoading(true);
    }
    setAuthError(null);

    try {
      if (!isSupabaseConfigured) {
        if (reqId !== reqIdRef.current) return;
        setHasOwner(true);
        setAuthUser(null);
        setProfile(null);
        setPendingProfile(null);
        setKioskSessionState(null);
        return;
      }

      const supabase = getSupabaseClient();
      const [ownerCheckRes, verifiedKiosk, sessionResult] = await Promise.all([
        checkHasOwnerAccount().then(
          (ok) => ({ ok: true as const, value: ok }),
          (err: unknown) => ({ ok: false as const, error: err })
        ),
        verifyStoredKioskSession(),
        incomingSession !== undefined
          ? Promise.resolve({ data: { session: incomingSession } })
          : supabase
          ? supabase.auth.getSession()
          : Promise.resolve({ data: { session: null } }),
      ]);

      if (reqId !== reqIdRef.current) return;

      if (ownerCheckRes.ok) {
        setHasOwner(ownerCheckRes.value);
      } else {
        setAuthError(
          ownerCheckRes.error instanceof Error
            ? ownerCheckRes.error.message
            : "Could not verify workspace setup. Check your connection."
        );
      }
      setKioskSessionState(verifiedKiosk);

      const user = sessionResult.data.session?.user ?? null;

      if (
        typeof window !== "undefined" &&
        user &&
        window.location.hash.includes("access_token=")
      ) {
        window.history.replaceState(
          null,
          "",
          window.location.pathname + window.location.search
        );
      }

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

      let currentProfile = await fetchCurrentProfile(user.id);
      if (reqId !== reqIdRef.current) return;

      if (!currentProfile && ownerCheckRes.ok && ownerCheckRes.value) {
        try {
          currentProfile = await claimInvitedProfile();
        } catch (err) {
          if (reqId !== reqIdRef.current) return;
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

      if (reqId !== reqIdRef.current) return;

      if (currentProfile && currentProfile.approval_status === "pending") {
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
      if (reqId !== reqIdRef.current) return;
      setAuthError(
        err instanceof Error ? err.message : "Failed to check authentication."
      );
    } finally {
      if (reqId === reqIdRef.current) {
        initializedRef.current = true;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      void refreshAuth(null);
      return;
    }

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      // Defer out of Supabase's internal auth lock callback to prevent deadlocks
      window.setTimeout(() => {
        void refreshAuth(session);
      }, 0);
    });

    return () => {
      subscription.unsubscribe();
    };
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
