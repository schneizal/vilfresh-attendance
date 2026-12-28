import type { Metadata } from "next";
import { SITE_DESCRIPTION } from "@/lib/siteConfig";

export const metadata: Metadata = {
  title: {
    absolute: "VilFresh Attendance — Sign In & Hub Kiosk Portal",
  },
  description: SITE_DESCRIPTION,
  alternates: {
    canonical: "/login",
  },
};

export default function LoginLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
