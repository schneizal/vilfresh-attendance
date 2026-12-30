import type { Metadata, Viewport } from "next";
import { Fraunces, Work_Sans } from "next/font/google";
import { Navbar } from "@/components/Navbar";
import { AuthProvider } from "@/context/AuthContext";
import { SITE_DESCRIPTION, SITE_NAME, SITE_URL } from "@/lib/siteConfig";
import "./globals.css";

const fraunces = Fraunces({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-fraunces",
  display: "swap",
});

const workSans = Work_Sans({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
  variable: "--font-work-sans",
  display: "swap",
});

function normalizeGoogleVerification(raw?: string): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "r3nxzxUKBmSzXDiQdqUzGav1dXxj-SE8rmA3Zi1haOM";
  const match = trimmed.match(/content=["']([^"']+)["']/i);
  return (match?.[1] ?? trimmed).trim();
}

const googleVerification = normalizeGoogleVerification(
  process.env.GOOGLE_SITE_VERIFICATION ||
    process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION
);

const jsonLd = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: SITE_NAME,
  alternateName: [
    "Attendance VilFresh",
    "VilFresh Employee Attendance",
    "VilFresh Staff Attendance Portal",
  ],
  url: SITE_URL,
  description: SITE_DESCRIPTION,
  applicationCategory: "BusinessApplication",
  operatingSystem: "Web, Android, iOS",
  audience: {
    "@type": "BusinessAudience",
    audienceType: "VilFresh Employees, Hub Administrators, and VillagePreneurs",
  },
  publisher: {
    "@type": "Organization",
    name: "Laymen Agro Ventures Pvt. Ltd.",
    url: "https://vilfresh.in",
  },
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "VilFresh Attendance | Employee Face Kiosk & Online Logbook",
    template: "%s | VilFresh Attendance",
  },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  keywords: [
    "VilFresh Attendance",
    "Attendance VilFresh",
    "VilFresh employee attendance",
    "VilFresh staff attendance",
    "VilFresh attendance login",
    "VilFresh attendance kiosk",
    "VillagePreneur attendance",
    "Laymen Agro Ventures attendance",
  ],
  alternates: {
    canonical: "/",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
    },
  },
  openGraph: {
    type: "website",
    url: SITE_URL,
    siteName: SITE_NAME,
    title: "VilFresh Attendance | Employee Face Kiosk & Online Logbook",
    description: SITE_DESCRIPTION,
    images: [{ url: "/vilfresh-logo.png", alt: "VilFresh Attendance" }],
  },
  twitter: {
    card: "summary",
    title: SITE_NAME,
    description: SITE_DESCRIPTION,
    images: ["/vilfresh-logo.png"],
  },
  ...(googleVerification ? { verification: { google: googleVerification } } : {}),
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon-48x48.png", type: "image/png", sizes: "48x48" },
      { url: "/icon-192.png", type: "image/png", sizes: "192x192" },
    ],
    shortcut: "/favicon.ico",
    apple: "/apple-icon.png",
  },
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "VilFresh",
  },
};

export const viewport: Viewport = {
  themeColor: "#1f3320",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${fraunces.variable} ${workSans.variable}`}>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){window.__vfDeferredInstallPrompt=null;window.__vfAppInstalled=false;window.addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.__vfDeferredInstallPrompt=e;window.__vfAppInstalled=false;try{localStorage.removeItem("vf-pwa-installed");}catch(err){}window.dispatchEvent(new CustomEvent("vf-install-prompt-ready"));});window.addEventListener("appinstalled",function(){window.__vfDeferredInstallPrompt=null;window.__vfAppInstalled=true;try{localStorage.setItem("vf-pwa-installed","1");}catch(err){}window.dispatchEvent(new CustomEvent("vf-app-installed"));});})();`,
          }}
        />
      </head>
      <body className="min-h-screen bg-cream text-ink antialiased">
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
        <AuthProvider>
          <Navbar />
          <main className="mx-auto max-w-6xl px-4 pb-24 pt-6 sm:px-6 sm:pb-12 sm:pt-8">
            {children}
          </main>
        </AuthProvider>
      </body>
    </html>
  );
}
