"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/context/AuthContext";

export default function HomeGatePage() {
  const router = useRouter();
  const { loading, hasOwner, profile, kioskSession } = useAuth();

  useEffect(() => {
    if (loading) return;

    if (kioskSession) {
      router.replace("/kiosk");
      return;
    }

    if (!hasOwner) {
      router.replace("/setup");
      return;
    }

    if (!profile) {
      router.replace("/login");
      return;
    }

    if (profile.role === "owner" || profile.role === "admin") {
      router.replace("/logbook");
    } else {
      router.replace("/remote");
    }
  }, [hasOwner, kioskSession, loading, profile, router]);

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-sm text-gray-500">
      <Loader2 className="h-6 w-6 animate-spin text-emerald-700" />
      <span>Loading VilFresh workspace...</span>
    </div>
  );
}
