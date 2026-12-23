"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { PageLoader } from "@/components/PageLoader";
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

  return <PageLoader />;
}
