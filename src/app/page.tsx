"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Clock,
  MapPin,
  Monitor,
  ShieldCheck,
  UserPlus,
} from "lucide-react";
import { KolamWatermark, VilfreshBrandMark } from "@/components/VilfreshBrandMark";
import { useAuth } from "@/context/AuthContext";

export default function HomePage() {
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

    if (profile) {
      router.replace(
        profile.role === "owner" || profile.role === "admin"
          ? "/logbook"
          : "/remote"
      );
    }
  }, [hasOwner, kioskSession, loading, profile, router]);

  return (
    <div className="animate-vf-in mx-auto max-w-5xl space-y-8 py-4 sm:py-8">
      <section className="relative overflow-hidden rounded-[22px] bg-forest-deep p-7 text-cream sm:p-12">
        <KolamWatermark className="pointer-events-none absolute -bottom-16 -right-16 h-72 w-72 text-gold-light opacity-35" />
        <KolamWatermark className="pointer-events-none absolute -left-16 -top-16 h-56 w-56 text-sage opacity-20" />

        <div className="relative z-10 max-w-2xl space-y-5">
          <div className="flex items-center gap-3.5">
            <VilfreshBrandMark onDark className="h-9 w-auto" />
            <p className="border-l border-white/20 pl-3.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-gold-light">
              Laymen Agro Ventures
            </p>
          </div>

          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-gold-light">
            Internal Employee Portal · Staff Attendance System
          </p>

          <h1 className="font-display text-3xl font-medium leading-[1.12] tracking-tight text-white sm:text-5xl">
            VilFresh Attendance — Employee Kiosk &amp; Logbook
          </h1>

          <p className="text-sm leading-relaxed text-cream/85 sm:text-base">
            Official employee attendance portal for VilFresh staff, collection
            hub administrators, and VillagePreneurs. Built for fast on-device
            face verification, offline-resilient hub kiosks, and GPS-verified
            staff check-ins in IST.
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Link
              href="/login"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-gold px-6 py-2.5 text-sm font-semibold text-forest-deep transition hover:bg-gold-light"
            >
              Sign In to Portal
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/login?tab=request"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-white/25 bg-white/5 px-5 py-2.5 text-sm font-medium text-cream transition hover:bg-white/10"
            >
              <UserPlus className="h-4 w-4 text-gold-light" />
              Request Team Access
            </Link>
            <Link
              href="/login?tab=kiosk"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-white/25 bg-white/5 px-5 py-2.5 text-sm font-medium text-cream transition hover:bg-white/10"
            >
              <Monitor className="h-4 w-4 text-gold-light" />
              Pair Hub Kiosk
            </Link>
          </div>
        </div>
      </section>

      <section
        aria-label="Portal capabilities"
        className="grid gap-4 sm:grid-cols-3"
      >
        <article className="vf-card space-y-2.5 p-6">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-forest/10 text-forest">
            <ShieldCheck className="h-5 w-5" />
          </span>
          <h2 className="font-display text-lg font-medium text-ink">
            On-Device Face Kiosk
          </h2>
          <p className="text-sm leading-relaxed text-ink-muted">
            Collection hub tablets verify staff check-ins and check-outs
            locally with face matching and liveness checks.
          </p>
        </article>

        <article className="vf-card space-y-2.5 p-6">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-forest/10 text-forest">
            <MapPin className="h-5 w-5" />
          </span>
          <h2 className="font-display text-lg font-medium text-ink">
            GPS Field Check-In
          </h2>
          <p className="text-sm leading-relaxed text-ink-muted">
            VillagePreneurs and field staff record verified remote attendance
            with location context across delivery routes.
          </p>
        </article>

        <article className="vf-card space-y-2.5 p-6">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-forest/10 text-forest">
            <Clock className="h-5 w-5" />
          </span>
          <h2 className="font-display text-lg font-medium text-ink">
            IST Shift Logbook
          </h2>
          <p className="text-sm leading-relaxed text-ink-muted">
            Real-time attendance logbook for morning, evening, and overnight
            shifts with instant admin review.
          </p>
        </article>
      </section>
    </div>
  );
}
