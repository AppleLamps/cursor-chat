import type { Metadata, Viewport } from "next";
import { Manrope, Newsreader } from "next/font/google";
import { connection } from "next/server";
import { APP_NAME, APP_URL } from "@/lib/defaults";
import "./globals.css";

// Self-hosted by next/font at build time: no request to Google at runtime, and
// the font files are served from this origin (the CSP allows font-src 'self').
const sans = Manrope({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap"
});
const display = Newsreader({
  subsets: ["latin"],
  axes: ["opsz"],
  variable: "--font-display",
  display: "swap"
});

export const metadata: Metadata = {
  metadataBase: new URL(APP_URL),
  title: APP_NAME,
  description:
    "Ask questions about any repository in plain language with your own Cursor API key.",
  openGraph: {
    title: APP_NAME,
    description:
      "Ask questions about any repository in plain language with your own Cursor API key.",
    url: APP_URL,
    siteName: APP_NAME
  },
  icons: {
    icon: "/favicon.svg",
    apple: "/apple-touch-icon.png"
  },
  appleWebApp: {
    capable: true,
    title: APP_NAME,
    statusBarStyle: "default"
  },
  formatDetection: {
    telephone: false
  }
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Draw under the notch / home indicator; the UI pads itself with env(safe-area-*).
  viewportFit: "cover",
  // Chromium: shrink the layout (not just the visual) viewport for the keyboard.
  interactiveWidget: "resizes-content",
  themeColor: "#ffffff"
};

export default async function RootLayout({
  children
}: Readonly<{ children: React.ReactNode }>) {
  // Render per request so Next can stamp the CSP nonce from proxy.ts on its scripts.
  await connection();

  return (
    <html lang="en" className={`${sans.variable} ${display.variable} font-sans`}>
      <body>{children}</body>
    </html>
  );
}
